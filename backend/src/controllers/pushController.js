import webpush from "web-push";
import env from "../config/env.js";
import PushSubscription from "../models/PushSubscription.js";
import Conversation from "../models/Conversation.js";
import {
  releaseInvitePush,
  reserveInvitePush,
} from "../services/inviteThrottle.js";
import {
  activeSubscriptionFilter,
  buildPauseStatus,
  isAttached,
  isPaused,
  now,
  TIMED_PAUSE_DURATIONS_MS,
} from "../services/pushPause.js";
import {
  ensureStoredSubscriptionEndpointValid,
  INVALID_PUSH_SUBSCRIPTION_MESSAGE,
  normalizePushSubscription,
  PUSH_REQUEST_TIMEOUT_MS,
} from "../services/pushSubscriptionValidation.js";
import { sendPrimeTimeToUser } from "../jobs/primeTimeNotifier.js";

// ── VAPID configuration ───────────────────────────────────────────────────────
webpush.setVapidDetails(
  env.VAPID_EMAIL,
  env.VAPID_PUBLIC_KEY,
  env.VAPID_PRIVATE_KEY
);

// ── Subscription management ───────────────────────────────────────────────────

/**
 * POST /push/subscribe
 * Saves (or replaces) the browser push subscription for the authenticated user.
 */
export const handleSaveSubscription = async (req, res) => {
  try {
    const { subscription } = req.body ?? {};
    console.log(`[Push] POST /push/subscribe reached | userId=${req.user?.userId} | hasSubscription=${!!subscription}`);

    const normalized = normalizePushSubscription(subscription);
    if (!normalized) {
      return res
        .status(400)
        .json({ message: INVALID_PUSH_SUBSCRIPTION_MESSAGE });
    }

    const endpoint = normalized.endpoint;

    // A browser endpoint identifies one browser, not one account. Re-saving the
    // SAME subscription (identical endpoint AND keys) under another account on
    // a shared device or account switch detaches the stale document so the
    // other user's pause settings survive. A different account presenting the
    // same endpoint with different keys cannot prove it holds that browser
    // subscription, so it is rejected (generic error) and the existing owner is
    // never detached, overwritten, or exposed. The schema keeps one document
    // per user (unique userId), so re-subscribing replaces that user's own
    // single row rather than growing an unbounded list.
    const otherOwners = await PushSubscription.find({
      "subscription.endpoint": endpoint,
      userId: { $ne: req.user.userId },
    })
      .select("subscription.keys")
      .lean();

    const matchesEveryOtherOwner = otherOwners.every(
      (doc) =>
        doc.subscription?.keys?.p256dh === normalized.keys.p256dh &&
        doc.subscription?.keys?.auth === normalized.keys.auth
    );
    if (!matchesEveryOtherOwner) {
      return res
        .status(400)
        .json({ message: INVALID_PUSH_SUBSCRIPTION_MESSAGE });
    }

    if (otherOwners.length > 0) {
      await PushSubscription.updateMany(
        {
          "subscription.endpoint": endpoint,
          userId: { $ne: req.user.userId },
          "subscription.keys.p256dh": normalized.keys.p256dh,
          "subscription.keys.auth": normalized.keys.auth,
        },
        { $set: { detached: true } }
      );
    }

    // Use $set so Mongoose performs a field-level update rather than a full
    // document replacement. A replacement upsert on a unique-indexed field
    // throws E11000 when the document already exists (e.g. page reload),
    // because the replacement gets a new _id that conflicts with the stored one.
    const saved = await PushSubscription.findOneAndUpdate(
      { userId: req.user.userId },
      { $set: { subscription: normalized, detached: false } },
      { upsert: true, new: true }
    );

    console.log(`[Push] Subscription saved for userId=${saved.userId}`);
    return res.status(201).json({ message: "Subscription saved" });
  } catch (err) {
    console.error("[Push] handleSaveSubscription error:", err.code, err.message);
    return res.status(500).json({ message: "Failed to save subscription" });
  }
};

/**
 * DELETE /push/subscribe
 * Detaches the push subscription for the authenticated user.
 *
 * The document is kept (not deleted) so pause settings survive logout. It is
 * reattached by the next POST /push/subscribe.
 */
export const handleDeleteSubscription = async (req, res) => {
  try {
    await PushSubscription.findOneAndUpdate(
      { userId: req.user.userId },
      { $set: { detached: true } }
    );
    return res.status(200).json({ message: "Subscription removed" });
  } catch (err) {
    console.error("[Push] handleDeleteSubscription error:", err.message);
    return res.status(500).json({ message: "Failed to remove subscription" });
  }
};

/**
 * POST /push/detach
 * Body: { endpoint }
 *
 * Detaches the authenticated user's subscription only when the stored
 * endpoint matches the browser that is logging out. The response is the same
 * whether or not anything matched, so a caller cannot probe which endpoint the
 * server has stored.
 */
export const handleDetachSubscription = async (req, res) => {
  try {
    const { endpoint } = req.body ?? {};

    if (
      typeof endpoint !== "string" ||
      endpoint.length === 0 ||
      endpoint.length > 2048
    ) {
      return res.status(400).json({ message: "Invalid endpoint" });
    }

    await PushSubscription.updateOne(
      {
        userId: req.user.userId,
        "subscription.endpoint": endpoint,
      },
      { $set: { detached: true } }
    );

    return res.status(200).json({ message: "Subscription removed" });
  } catch (err) {
    console.error("[Push] handleDetachSubscription error:", err.message);
    return res.status(500).json({ message: "Failed to remove subscription" });
  }
};

// ── Pause / resume ────────────────────────────────────────────────────────────

/**
 * GET /push/status
 * Returns the current subscription + pause state for the authenticated user.
 */
export const handleGetPushStatus = async (req, res) => {
  try {
    const subscription = await PushSubscription.findOne({
      userId: req.user.userId,
    }).lean();

    return res.status(200).json(buildPauseStatus(subscription));
  } catch (err) {
    console.error("[Push] handleGetPushStatus error:", err.message);
    return res
      .status(500)
      .json({ message: "Failed to load notification settings" });
  }
};

/**
 * POST /push/pause
 * Body: { duration: "1d" | "7d" | "forever" }
 *
 * pausedUntil is always computed from the server clock; the client cannot
 * choose it. Timed pauses clear pausedForever and vice-versa.
 */
export const handlePausePush = async (req, res) => {
  try {
    const { duration } = req.body ?? {};
    const isTimed = Object.prototype.hasOwnProperty.call(
      TIMED_PAUSE_DURATIONS_MS,
      duration
    );

    if (!isTimed && duration !== "forever") {
      return res.status(400).json({ message: "Invalid pause duration" });
    }

    const subscription = await PushSubscription.findOne({
      userId: req.user.userId,
    });

    // A detached document is not attached to a browser. Treat it exactly like
    // a missing subscription so the frontend runs its repair-and-retry flow.
    if (!isAttached(subscription)) {
      return res.status(404).json({ message: "Notifications aren't enabled" });
    }

    const at = now();

    if (duration === "forever") {
      subscription.pausedForever = true;
      subscription.pausedUntil = null;
    } else {
      subscription.pausedForever = false;
      subscription.pausedUntil = new Date(
        at.getTime() + TIMED_PAUSE_DURATIONS_MS[duration]
      );
    }

    await subscription.save();

    return res.status(200).json(buildPauseStatus(subscription, at));
  } catch (err) {
    console.error("[Push] handlePausePush error:", err.message);
    return res
      .status(500)
      .json({ message: "Failed to pause notifications" });
  }
};

/**
 * POST /push/resume
 * Clears both pause fields. Idempotent: a user with no subscription simply
 * receives the same unsubscribed status shape as GET /push/status.
 *
 * A detached document is treated as not subscribed so the frontend repairs the
 * browser subscription and retries, exactly like pause.
 */
export const handleResumePush = async (req, res) => {
  try {
    const existing = await PushSubscription.findOne({
      userId: req.user.userId,
    });

    if (existing && existing.detached === true) {
      return res.status(404).json({ message: "Notifications aren't enabled" });
    }

    if (!existing) {
      return res.status(200).json(buildPauseStatus(null));
    }

    existing.pausedUntil = null;
    existing.pausedForever = false;
    await existing.save();

    return res.status(200).json(buildPauseStatus(existing));
  } catch (err) {
    console.error("[Push] handleResumePush error:", err.message);
    return res
      .status(500)
      .json({ message: "Failed to resume notifications" });
  }
};

// ── Match notification utility ────────────────────────────────────────────────

/**
 * Sends a "someone is waiting" push notification to all subscribed users,
 * excluding:
 *   - The user who is currently waiting (excludeUserId)
 *   - Users who were notified within the last hour
 *   - Users who are currently in an active conversation
 *
 * Expired subscriptions (410 / 404) are pruned automatically.
 * All notifications run in parallel and errors are logged but never thrown.
 *
 * @param {string} excludeUserId — the waiting user's ID (string or ObjectId)
 */
export const sendMatchNotification = async (excludeUserId) => {
  try {
    console.log(`[PUSH-DBG] sendMatchNotification started | excludeUserId=${excludeUserId}`);

    const at = now();
    const fifteenMinutesAgo = new Date(at.getTime() - 15 * 60 * 1000);

    // Exclude the waiting user, paused users, and anyone notified within the
    // last hour. activeSubscriptionFilter() keeps its own $nor so it can sit
    // next to the cooldown $or.
    const candidates = await PushSubscription.find({
      userId: { $ne: excludeUserId },
      ...activeSubscriptionFilter(at),
      $or: [
        { lastNotifiedAt: null },
        { lastNotifiedAt: { $lt: fifteenMinutesAgo } },
      ],
    });

    console.log(`[PUSH-DBG] Candidate subscriptions (post-cooldown filter): ${candidates.length}`);
    if (candidates.length === 0) return;

    // ── Exclude users currently in an active conversation ─────────────────────
    const activeConversations = await Conversation.find({ isActive: true }).select("participants");
    const activeUserIds = new Set(
      activeConversations.flatMap((c) => c.participants.map((p) => p.toString()))
    );
    console.log(`[PUSH-DBG] Active conversation user count: ${activeUserIds.size}`);

    const eligible = candidates.filter(
      (sub) => !activeUserIds.has(sub.userId.toString())
    );

    console.log(`[PUSH-DBG] Eligible after active-user exclusion: ${eligible.length}`);
    if (eligible.length === 0) return;

    // Re-check every stored endpoint before calling web-push so rows saved
    // before validation existed cannot turn the server into an SSRF probe.
    const validEligible = [];
    for (const sub of eligible) {
      if (await ensureStoredSubscriptionEndpointValid(sub)) {
        validEligible.push(sub);
      }
    }
    if (validEligible.length === 0) return;

    const payload = JSON.stringify({
      title: "Someone is looking to chat! 💬",
      body: "Open G-Chat and connect with them",
      icon: "/favicon-96x96.png",
      badge: "/favicon-96x96.png",
      url: "/chat",
    });

    // ── Send notifications in parallel ────────────────────────────────────────
    const successfulIds = [];

    const results = await Promise.allSettled(
      validEligible.map(async (sub) => {
        try {
          await webpush.sendNotification(sub.subscription, payload, {
            timeout: PUSH_REQUEST_TIMEOUT_MS,
          });
          successfulIds.push(sub._id);
          console.log(`[PUSH-DBG] Push sent OK to user ${sub.userId}`);
        } catch (err) {
          console.error(`[PUSH-DBG] Push FAILED for user ${sub.userId} | status=${err.statusCode} msg=${err.message}`);
          if (err.statusCode === 410 || err.statusCode === 404) {
            // Subscription has expired — remove it
            await PushSubscription.findByIdAndDelete(sub._id);
            console.log(`[PUSH-DBG] Removed expired subscription for user ${sub.userId}`);
          }
          throw err; // so Promise.allSettled records it as rejected
        }
      })
    );

    // ── Update lastNotifiedAt for successfully sent subscriptions ─────────────
    if (successfulIds.length > 0) {
      await PushSubscription.updateMany(
        { _id: { $in: successfulIds } },
        { lastNotifiedAt: at }
      );
    }

    const sent = results.filter((r) => r.status === "fulfilled").length;
    const failed = results.filter((r) => r.status === "rejected").length;
    console.log(`[Push] Match notification: ${sent} sent, ${failed} failed`);
  } catch (err) {
    console.error("[Push] sendMatchNotification error:", err.message);
  }
};

// ── Friend direct-chat invite notification ───────────────────────────────────

/**
 * Logs the internal reason for a FRIEND_UNREACHABLE invite rejection.
 * Only the tag, sender/recipient IDs and (when available) the web-push status
 * code/message are included — never subscription endpoints or keys.
 */
const warnUnreachable = (tag, senderId, recipientId, statusCode, message) => {
  const details = [
    `tag=${tag}`,
    `senderId=${senderId || "unknown"}`,
    `recipientId=${recipientId || "unknown"}`,
  ];
  if (statusCode !== undefined && statusCode !== null) {
    details.push(`statusCode=${statusCode}`);
  }
  if (message) details.push(`message=${message}`);
  console.warn(`[FriendInvite] FRIEND_UNREACHABLE ${details.join(" ")}`);
};

/**
 * Sends a targeted "wants to chat" push to ONE offline friend.
 *
 * This is deliberately separate from sendMatchNotification: it does not touch
 * lastNotifiedAt and uses its own hourly cap (3 pushes per recipient), which is
 * enforced once in services/inviteThrottle.js.
 *
 * @param {string|import("mongoose").Types.ObjectId} recipientUserId
 * @param {string} inviterNickname
 * @param {string|import("mongoose").Types.ObjectId} [senderUserId] - used only
 *   for server-side rejection logging.
 * @returns {Promise<boolean>} true when the push was accepted by the service.
 */
export const sendFriendInvitePush = async (
  recipientUserId,
  inviterNickname,
  senderUserId = null
) => {
  const recipientId = recipientUserId?.toString() || null;
  const senderId = senderUserId?.toString() || null;
  if (!recipientId) return false;

  try {
    const subscriptionDoc = await PushSubscription.findOne({
      userId: recipientId,
    });
    if (!isAttached(subscriptionDoc)) {
      warnUnreachable("NO_SUBSCRIPTION", senderId, recipientId);
      return false;
    }

    // A paused friend is unreachable, exactly like an unsubscribed one. Do
    // this before reserving a throttle slot so paused users do not consume the
    // recipient's hourly invite budget.
    if (isPaused(subscriptionDoc, now())) {
      warnUnreachable("PAUSED", senderId, recipientId);
      return false;
    }

    // Re-validate the stored endpoint before every send; invalid legacy rows
    // are detached and skipped before reserving an invite slot.
    if (!(await ensureStoredSubscriptionEndpointValid(subscriptionDoc))) {
      warnUnreachable("INVALID_ENDPOINT", senderId, recipientId);
      return false;
    }

    // Reserve before sending so concurrent invites cannot exceed the hourly
    // recipient cap. Release it if the push service rejects the send.
    const reservation = reserveInvitePush(recipientId);
    if (!reservation) {
      warnUnreachable("RECIPIENT_CAP_REACHED", senderId, recipientId);
      return false;
    }

    const payload = JSON.stringify({
      title: `${inviterNickname || "A friend"} wants to chat 💬`,
      body: "Open G-Chat to accept",
      tag: "gchat-friend-invite",
      url: "/chat-landing",
      icon: "/favicon-96x96.png",
      badge: "/favicon-96x96.png",
    });

    try {
      await webpush.sendNotification(subscriptionDoc.subscription, payload, {
        TTL: 120,
        urgency: "high",
        timeout: PUSH_REQUEST_TIMEOUT_MS,
      });
    } catch (err) {
      releaseInvitePush(recipientId, reservation);

      if (err.statusCode === 410 || err.statusCode === 404) {
        // Subscription is dead — remove it just like the match push does.
        await PushSubscription.findByIdAndDelete(subscriptionDoc._id);
        console.log(
          `[Push] Removed dead friend-invite subscription for user ${recipientId}`
        );
      }

      warnUnreachable(
        "PUSH_SEND_FAILED",
        senderId,
        recipientId,
        err.statusCode,
        err.message
      );
      return false;
    }

    return true;
  } catch (err) {
    console.error("[Push] sendFriendInvitePush error:", err.message);
    warnUnreachable(
      "PUSH_SEND_FAILED",
      senderId,
      recipientId,
      err.statusCode,
      err.message
    );
    return false;
  }
};

// ── Friend online notification ───────────────────────────────────────────────

/**
 * Sends a generic "friend is online" push to ONE subscribed friend.
 *
 * Shares the same safety rules as the invite push: detached or paused
 * subscriptions are skipped, dead endpoints (410/404) are pruned, and failures
 * never throw.
 *
 * The payload deliberately contains no nickname or other identifier: it only
 * says that *a* friend is online. A fixed tag makes a newer alert replace an
 * older one instead of stacking.
 *
 * @param {string|import("mongoose").Types.ObjectId} recipientUserId
 * @param {object|null} [preloadedSubscription] - subscription document already
 *   fetched by the notifier's batched query. When omitted (e.g. a standalone
 *   caller), it is loaded here.
 * @returns {Promise<boolean>} true when the push service accepted the send
 */
export const sendFriendOnlinePush = async (
  recipientUserId,
  preloadedSubscription = null
) => {
  const recipientId = recipientUserId?.toString() || null;
  if (!recipientId) return false;

  try {
    const subscriptionDoc =
      preloadedSubscription ??
      (await PushSubscription.findOne({ userId: recipientId }).lean());
    if (!isAttached(subscriptionDoc)) return false;
    if (isPaused(subscriptionDoc, now())) return false;
    if (!(await ensureStoredSubscriptionEndpointValid(subscriptionDoc))) {
      return false;
    }

    const payload = JSON.stringify({
      title: "G-Chat",
      body: "A friend is online. Say hi!",
      tag: "friend-online",
      url: "/friends",
      icon: "/favicon-96x96.png",
      badge: "/favicon-96x96.png",
    });

    try {
      await webpush.sendNotification(subscriptionDoc.subscription, payload, {
        // The alert is only useful while the friend is still likely around.
        // Keep it short so a stale "online" notification is not delivered late,
        // and mark it high priority so the push service delivers it promptly.
        TTL: 60,
        urgency: "high",
        timeout: PUSH_REQUEST_TIMEOUT_MS,
      });
    } catch (err) {
      if (err.statusCode === 410 || err.statusCode === 404) {
        await PushSubscription.findByIdAndDelete(subscriptionDoc._id);
        console.log(
          `[Push] Removed dead friend-online subscription for user ${recipientId}`
        );
      }

      console.error(
        `[Push] Friend online push failed for user ${recipientId} | status=${err.statusCode} msg=${err.message}`
      );
      return false;
    }

    return true;
  } catch (err) {
    console.error("[Push] sendFriendOnlinePush error:", err.message);
    return false;
  }
};

// ── Prime-time admin test ─────────────────────────────────────────────────────

/**
 * POST /admin/push/prime-time/test
 *
 * Sends the prime-time notification only to the calling admin's own
 * subscription, ignoring the daily claim and the run window. Still respects
 * the pause rule: a paused admin receives nothing.
 */
export const handlePrimeTimeTest = async (req, res) => {
  try {
    const result = await sendPrimeTimeToUser(req.user.userId);
    return res.status(200).json({ sent: result.sent });
  } catch (err) {
    console.error("[Push] handlePrimeTimeTest error:", err.message);
    return res
      .status(500)
      .json({ message: "Failed to send test notification" });
  }
};

