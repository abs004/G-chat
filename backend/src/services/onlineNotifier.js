/**
 * "Friend is online" notifications.
 *
 * Kept in its own module so the socket connect handler stays small. The module
 * owns two pieces of volatile state:
 *
 *   - per-user offline tracking with a short grace period, so a quick page
 *     refresh or a socket reconnect does not count as "went offline";
 *   - a per-PAIR cooldown, so the same friend flapping online/offline cannot
 *     spam a recipient. The cooldown never blocks the first alert about a
 *     different friend.
 *
 * Both maps reset whenever the server restarts. These are best-effort alerts,
 * not an audit log.
 */

import mongoose from "mongoose";
import Friendship from "../models/Friendship.js";
import User from "../models/User.js";
import { isOnline } from "../sockets/presence.js";
import { sendFriendOnlinePush } from "../controllers/pushController.js";

/**
 * A user must stay offline this long before a reconnect counts as "back".
 * This is intentionally short: it absorbs reloads/network blips but does not
 * hold back a genuine "friend is online" alert once the grace has elapsed.
 */
export const OFFLINE_GRACE_MS = 10 * 1000;

/**
 * No minimum absence is required any more. Kept as an exported constant so
 * older callers/tests that imported it keep working.
 * @deprecated
 */
export const MIN_OFFLINE_MS = 0;

/** One notification per friend PAIR in this window. */
export const NOTIFY_COOLDOWN_MS = 30 * 60 * 1000;

/** userId -> timestamp (ms) when the last socket disconnected. */
const offlineSinceByUser = new Map();

/** userIds whose grace period elapsed while they stayed offline. */
const confirmedOfflineUsers = new Set();

/** userId -> grace timer handle. */
const graceTimers = new Map();

/** `${recipientId}_${subjectId}` -> timestamp (ms) of the last push. */
const lastNotifiedByPair = new Map();

let pushSender = sendFriendOnlinePush;

/**
 * Test seam: replaces the web-push sender used by this module. Passing a
 * non-function restores the real helper.
 */
export const setOnlinePushSender = (sender) => {
  pushSender = typeof sender === "function" ? sender : sendFriendOnlinePush;
};

/** Clears all in-memory state and restores the real push sender. */
export const resetOnlineNotifier = () => {
  for (const timer of graceTimers.values()) clearTimeout(timer);
  graceTimers.clear();
  offlineSinceByUser.clear();
  confirmedOfflineUsers.clear();
  lastNotifiedByPair.clear();
  pushSender = sendFriendOnlinePush;
};

const keyFor = (userId) => (userId == null ? null : userId.toString());

/**
 * Marks a user as offline when their last socket disconnects. The user is only
 * treated as truly offline after the grace period passes without a reconnect.
 */
export const registerUserOffline = (userId, atMs = Date.now()) => {
  const key = keyFor(userId);
  if (!key) return;

  if (!offlineSinceByUser.has(key)) offlineSinceByUser.set(key, atMs);
  if (confirmedOfflineUsers.has(key) || graceTimers.has(key)) return;

  const timer = setTimeout(() => {
    graceTimers.delete(key);
    confirmUserOffline(key);
  }, OFFLINE_GRACE_MS);

  // Do not keep the process alive just for a grace timer.
  if (typeof timer.unref === "function") timer.unref();
  graceTimers.set(key, timer);
};

/**
 * Finishes the grace period immediately. Exported for tests; production code
 * reaches it through the timer above.
 * @returns {boolean} true when the user is now considered confirmed offline
 */
export const confirmUserOffline = (userId) => {
  const key = keyFor(userId);
  if (!key) return false;

  const timer = graceTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    graceTimers.delete(key);
  }

  if (!isOnline(key) && offlineSinceByUser.has(key)) {
    confirmedOfflineUsers.add(key);
    return true;
  }

  // Reconnected before the grace period ended: forget the disconnect.
  offlineSinceByUser.delete(key);
  confirmedOfflineUsers.delete(key);
  return false;
};

/**
 * Marks the user's first socket as connected and clears offline tracking.
 *
 * A genuine return is announced immediately: once the short grace has elapsed
 * (or the caller explicitly confirms the absence in tests), there is no
 * minimum-offline threshold to wait for.
 *
 * @returns {{ shouldNotify: boolean, offlineMs: number }}
 */
export const registerUserOnline = (userId, atMs = Date.now()) => {
  const key = keyFor(userId);
  if (!key) return { shouldNotify: false, offlineMs: 0 };

  const timer = graceTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    graceTimers.delete(key);
  }

  const offlineSince = offlineSinceByUser.get(key);
  const wasConfirmed = confirmedOfflineUsers.has(key);

  offlineSinceByUser.delete(key);
  confirmedOfflineUsers.delete(key);

  // A missing record — fresh process after a restart/deploy, or a user this
  // process never saw disconnect — is deliberately NOT interpreted as a long
  // absence. Without recorded proof that this user was offline, stay silent.
  if (offlineSince == null) {
    return { shouldNotify: false, offlineMs: 0 };
  }

  const offlineMs = Math.max(0, atMs - offlineSince);

  // Ignore quick reloads/network blips. Once the grace has elapsed, notify
  // immediately instead of waiting for any additional minimum absence.
  if (!wasConfirmed && offlineMs < OFFLINE_GRACE_MS) {
    return { shouldNotify: false, offlineMs };
  }

  return { shouldNotify: true, offlineMs };
};

const activeBan = (user, atMs) =>
  Boolean(
    user?.isBanned &&
      (!user.banExpiresAt || new Date(user.banExpiresAt).getTime() > atMs)
  );

/**
 * Returns every friend who is eligible to receive an alert about `subjectId`
 * together with their live push subscription. This is one batched aggregation:
 * the accepted friendship, the recipient's per-friend opt-in, their master
 * switch, ban state and active subscription are all filtered server-side, so
 * the hot path never issues one query per friend.
 */
const findEligibleRecipients = async (subjectId, at) => {
  const subjectObjectId = new mongoose.Types.ObjectId(subjectId);

  return Friendship.aggregate([
    {
      $match: {
        status: "accepted",
        $or: [{ userA: subjectObjectId }, { userB: subjectObjectId }],
      },
    },
    {
      $addFields: {
        recipientId: {
          $cond: [{ $eq: ["$userA", subjectObjectId] }, "$userB", "$userA"],
        },
        // The recipient's own side of the opt-in controls this alert.
        optedIn: {
          $cond: [
            { $eq: ["$userA", subjectObjectId] },
            "$notifyOnlineB",
            "$notifyOnlineA",
          ],
        },
      },
    },
    { $match: { optedIn: true } },
    {
      $lookup: {
        from: "users",
        let: { recipientId: "$recipientId" },
        pipeline: [
          { $match: { $expr: { $eq: ["$_id", "$$recipientId"] } } },
          {
            $project: {
              friendOnlineNotifications: 1,
              isBanned: 1,
              banExpiresAt: 1,
            },
          },
        ],
        as: "recipient",
      },
    },
    { $unwind: "$recipient" },
    {
      $match: {
        "recipient.friendOnlineNotifications": { $ne: false },
        $or: [
          { "recipient.isBanned": { $ne: true } },
          { "recipient.banExpiresAt": { $ne: null, $lte: at } },
        ],
      },
    },
    {
      $lookup: {
        from: "pushsubscriptions",
        let: { recipientId: "$recipientId" },
        pipeline: [
          { $match: { $expr: { $eq: ["$userId", "$$recipientId"] } } },
          {
            $project: {
              userId: 1,
              subscription: 1,
              detached: 1,
              pausedUntil: 1,
              pausedForever: 1,
            },
          },
        ],
        as: "subscription",
      },
    },
    { $unwind: "$subscription" },
    {
      $match: {
        "subscription.detached": { $ne: true },
        "subscription.pausedForever": { $ne: true },
        $nor: [{ "subscription.pausedUntil": { $gt: at } }],
      },
    },
    {
      $project: {
        _id: 0,
        recipientId: 1,
        subscription: 1,
      },
    },
  ]);
};

/**
 * Finds friends who opted in to alerts about this user and sends each one push
 * in parallel.
 *
 * Rules:
 *   - the subject must exist, have a nickname, not be banned, and must not be
 *     in "appear offline" mode;
 *   - the relationship must still be accepted;
 *   - the friend must have their own notifyOnline side enabled;
 *   - the friend must have their own master switch enabled;
 *   - the friend must be offline;
 *   - the friend must have a live (attached, unpaused) push subscription;
 *   - the same friend pair must not have been notified within
 *     NOTIFY_COOLDOWN_MS.
 *
 * @returns {Promise<{ sent: number, reason?: string }>}
 */
export const notifyFriendsUserOnline = async (
  subjectUserId,
  { at = new Date(), sendPush = pushSender } = {}
) => {
  const subjectId = keyFor(subjectUserId);
  if (!subjectId || !mongoose.isValidObjectId(subjectId)) {
    return { sent: 0, reason: "NO_SUBJECT" };
  }

  const atDate = at instanceof Date ? at : new Date(at);
  const atMs = atDate.getTime();
  if (Number.isNaN(atMs)) return { sent: 0, reason: "BAD_TIME" };

  // The subject lookup and the batched friend/subscription query are
  // independent, so run them together.
  const [subject, rows] = await Promise.all([
    User.findById(subjectId)
      .select("nickname appearOffline isBanned banExpiresAt")
      .lean(),
    findEligibleRecipients(subjectId, atDate),
  ]);

  if (!subject?.nickname) return { sent: 0, reason: "NO_SUBJECT" };
  if (subject.appearOffline === true) {
    return { sent: 0, reason: "APPEAR_OFFLINE" };
  }
  if (activeBan(subject, atMs)) return { sent: 0, reason: "BANNED" };

  const candidates = [];
  const seen = new Set();

  for (const row of rows) {
    const friendId = row.recipientId?.toString();
    if (!friendId || friendId === subjectId || seen.has(friendId)) continue;
    seen.add(friendId);

    // Someone with the app open already sees the presence indicator.
    if (isOnline(friendId)) continue;

    candidates.push({ friendId, subscription: row.subscription });
  }

  if (candidates.length === 0) return { sent: 0 };

  // Reserve the cooldown synchronously, before awaiting any send. If the same
  // friend flaps offline/online at almost the same moment, only the first call
  // can claim the pair; the second sees the timestamp and skips.
  const reserved = [];
  for (const candidate of candidates) {
    const pairKey = `${candidate.friendId}_${subjectId}`;
    const lastSentAt = lastNotifiedByPair.get(pairKey) || 0;
    if (atMs - lastSentAt < NOTIFY_COOLDOWN_MS) continue;

    lastNotifiedByPair.set(pairKey, atMs);
    reserved.push({ ...candidate, pairKey });
  }

  if (reserved.length === 0) return { sent: 0 };

  // Send to every eligible friend at once. A failure only releases that
  // pair's cooldown reservation; it never blocks the other recipients.
  const results = await Promise.allSettled(
    reserved.map(async ({ friendId, subscription, pairKey }) => {
      try {
        // The recipient may have opened the app while the query was running.
        if (isOnline(friendId)) {
          lastNotifiedByPair.delete(pairKey);
          return false;
        }

        const sent = await sendPush(friendId, subscription);
        if (sent !== true) lastNotifiedByPair.delete(pairKey);
        return sent;
      } catch (err) {
        lastNotifiedByPair.delete(pairKey);
        console.error(
          `[OnlineNotify] push failed for user ${friendId}:`,
          err?.message || err
        );
        throw err;
      }
    })
  );

  return {
    sent: results.filter(
      (result) => result.status === "fulfilled" && result.value === true
    ).length,
  };
};

/**
 * Called by the socket connect handler for a user's FIRST active socket.
 * Returns the notification result; callers may ignore it.
 */
export const handleUserConnected = async (userId, atMs = Date.now()) => {
  const decision = registerUserOnline(userId, atMs);
  if (!decision.shouldNotify) {
    return { ...decision, sent: 0 };
  }

  try {
    const result = await notifyFriendsUserOnline(userId, {
      at: new Date(atMs),
    });
    return { ...decision, ...result };
  } catch (err) {
    console.error("[OnlineNotify] send failed:", err.message);
    return { ...decision, sent: 0, error: true };
  }
};

/** Called by the socket disconnect handler when the LAST socket drops. */
export const handleUserDisconnected = (userId, atMs = Date.now()) => {
  registerUserOffline(userId, atMs);
};

export default {
  OFFLINE_GRACE_MS,
  MIN_OFFLINE_MS,
  NOTIFY_COOLDOWN_MS,
  setOnlinePushSender,
  resetOnlineNotifier,
  registerUserOffline,
  confirmUserOffline,
  registerUserOnline,
  notifyFriendsUserOnline,
  handleUserConnected,
  handleUserDisconnected,
};
