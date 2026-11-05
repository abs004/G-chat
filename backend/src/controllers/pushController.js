import webpush from "web-push";
import env from "../config/env.js";
import PushSubscription from "../models/PushSubscription.js";
import Conversation from "../models/Conversation.js";
import {
  releaseInvitePush,
  reserveInvitePush,
} from "../services/inviteThrottle.js";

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
    const { subscription } = req.body;
    console.log(`[Push] POST /push/subscribe reached | userId=${req.user?.userId} | hasSubscription=${!!subscription}`);

    if (!subscription) {
      return res.status(400).json({ message: "subscription is required" });
    }

    // Use $set so Mongoose performs a field-level update rather than a full
    // document replacement. A replacement upsert on a unique-indexed field
    // throws E11000 when the document already exists (e.g. page reload),
    // because the replacement gets a new _id that conflicts with the stored one.
    const saved = await PushSubscription.findOneAndUpdate(
      { userId: req.user.userId },
      { $set: { subscription } },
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
 * Removes the push subscription for the authenticated user.
 */
export const handleDeleteSubscription = async (req, res) => {
  try {
    await PushSubscription.findOneAndDelete({ userId: req.user.userId });
    return res.status(200).json({ message: "Subscription removed" });
  } catch (err) {
    console.error("[Push] handleDeleteSubscription error:", err.message);
    return res.status(500).json({ message: "Failed to remove subscription" });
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

    const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);

    // Exclude the waiting user and anyone notified within the last hour
    const candidates = await PushSubscription.find({
      userId: { $ne: excludeUserId },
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
      eligible.map(async (sub) => {
        try {
          await webpush.sendNotification(sub.subscription, payload);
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
        { lastNotifiedAt: new Date() }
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
    if (!subscriptionDoc) {
      warnUnreachable("NO_SUBSCRIPTION", senderId, recipientId);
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

