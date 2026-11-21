/**
 * "Friend is online" notifications.
 *
 * Kept in its own module so the socket connect handler stays small. The module
 * owns two pieces of volatile state:
 *
 *   - per-user offline tracking with a grace period, so a quick reconnect or a
 *     page refresh does not count as "went offline";
 *   - a per-pair cooldown, so reconnecting in a loop cannot spam friends.
 *
 * Both maps reset whenever the server restarts. These are best-effort alerts,
 * not an audit log.
 */

import Friendship from "../models/Friendship.js";
import User from "../models/User.js";
import PushSubscription from "../models/PushSubscription.js";
import { isOnline } from "../sockets/presence.js";
import { sendFriendOnlinePush } from "../controllers/pushController.js";
import { activeSubscriptionFilter } from "./pushPause.js";

/** A user must stay offline this long before a reconnect counts as "back". */
export const OFFLINE_GRACE_MS = 60 * 1000;

/** Minimum time offline before friends are notified of the return. */
export const MIN_OFFLINE_MS = 10 * 60 * 1000;

/** One notification per friend pair in this window. */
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
  // absence. Without recorded proof that this user was offline for at least
  // MIN_OFFLINE_MS, stay silent.
  if (!offlineSince || !wasConfirmed) {
    return { shouldNotify: false, offlineMs: 0 };
  }

  const offlineMs = Math.max(0, atMs - offlineSince);
  return { shouldNotify: offlineMs >= MIN_OFFLINE_MS, offlineMs };
};

const activeBan = (user, atMs) =>
  Boolean(
    user?.isBanned &&
      (!user.banExpiresAt || new Date(user.banExpiresAt).getTime() > atMs)
  );

/**
 * Finds friends who opted in to alerts about this user and sends each one push.
 *
 * Rules:
 *   - the subject must exist, have a nickname, not be banned, and must not be
 *     in "appear offline" mode;
 *   - the relationship must still be accepted;
 *   - the friend must have their own notifyOnline side enabled;
 *   - the friend must be offline;
 *   - the friend must have a live (attached, unpaused) push subscription;
 *   - the pair must not have been notified within NOTIFY_COOLDOWN_MS.
 *
 * @returns {Promise<{ sent: number, reason?: string }>}
 */
export const notifyFriendsUserOnline = async (
  subjectUserId,
  { at = new Date(), sendPush = pushSender } = {}
) => {
  const subjectId = keyFor(subjectUserId);
  if (!subjectId) return { sent: 0, reason: "NO_SUBJECT" };

  const atMs = at instanceof Date ? at.getTime() : new Date(at).getTime();

  const subject = await User.findById(subjectId)
    .select("nickname appearOffline isBanned banExpiresAt")
    .lean();

  if (!subject?.nickname) return { sent: 0, reason: "NO_SUBJECT" };
  if (subject.appearOffline === true) {
    return { sent: 0, reason: "APPEAR_OFFLINE" };
  }
  if (activeBan(subject, atMs)) return { sent: 0, reason: "BANNED" };

  const friendships = await Friendship.find({
    status: "accepted",
    $or: [{ userA: subjectId }, { userB: subjectId }],
  })
    .select("userA userB notifyOnlineA notifyOnlineB")
    .lean();

  if (friendships.length === 0) return { sent: 0 };

  const recipients = [];

  for (const friendship of friendships) {
    const subjectIsA = friendship.userA.toString() === subjectId;
    const friendId = subjectIsA
      ? friendship.userB.toString()
      : friendship.userA.toString();

    // The recipient's own side of the opt-in controls this alert.
    const optedIn = subjectIsA
      ? friendship.notifyOnlineB === true
      : friendship.notifyOnlineA === true;
    if (!optedIn) continue;
    if (isOnline(friendId)) continue;

    const pairKey = `${friendId}_${subjectId}`;
    const lastSentAt = lastNotifiedByPair.get(pairKey) || 0;
    if (atMs - lastSentAt < NOTIFY_COOLDOWN_MS) continue;

    recipients.push(friendId);
  }

  if (recipients.length === 0) return { sent: 0 };

  // Drop friends who cannot receive anything: missing/banned accounts and
  // subscriptions that are detached, paused, or gone.
  const friendDocs = await User.find({ _id: { $in: recipients } })
    .select("isBanned banExpiresAt")
    .lean();
  const existingIds = new Set(
    friendDocs.map((friend) => friend._id.toString())
  );
  const blockedIds = new Set(
    friendDocs
      .filter((friend) => activeBan(friend, atMs))
      .map((friend) => friend._id.toString())
  );

  const subscriptions = await PushSubscription.find({
    userId: { $in: recipients },
    ...activeSubscriptionFilter(new Date(atMs)),
  })
    .select("userId")
    .lean();
  const subscribedIds = new Set(
    subscriptions.map((sub) => sub.userId.toString())
  );

  const deliverable = recipients.filter(
    (friendId) =>
      existingIds.has(friendId) &&
      !blockedIds.has(friendId) &&
      subscribedIds.has(friendId)
  );

  if (deliverable.length === 0) return { sent: 0 };

  const results = await Promise.allSettled(
    deliverable.map(async (friendId) => {
      const sent = await sendPush(friendId, subject.nickname);
      if (sent) lastNotifiedByPair.set(`${friendId}_${subjectId}`, atMs);
      return sent;
    })
  );

  const sent = results.filter(
    (result) => result.status === "fulfilled" && result.value === true
  ).length;

  return { sent };
};

/**
 * Called by the socket connect handler for a user's FIRST active socket.
 * Returns the notification result; callers may ignore it.
 */
export const handleUserConnected = async (userId, atMs = Date.now()) => {
  const decision = registerUserOnline(userId, atMs);
  if (!decision.shouldNotify) return { ...decision, sent: 0 };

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
