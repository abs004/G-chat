/**
 * "Friend is online" notifications.
 *
 * Kept in its own module so the socket connect handler stays small. The module
 * owns two pieces of volatile state:
 *
 *   - per-user offline tracking with a grace period, so a quick reconnect or a
 *     page refresh does not count as "went offline";
 *   - a per-RECIPIENT cooldown, so one person gets at most one friend-online
 *     push in the window, no matter how many friends reconnect.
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

/** At most one friend-online push PER RECIPIENT in this window. */
export const NOTIFY_COOLDOWN_MS = 30 * 60 * 1000;

/** userId -> timestamp (ms) when the last socket disconnected. */
const offlineSinceByUser = new Map();

/** userIds whose grace period elapsed while they stayed offline. */
const confirmedOfflineUsers = new Set();

/** userId -> grace timer handle. */
const graceTimers = new Map();

/** recipientId -> timestamp (ms) when a friend-online push was last sent. */
const lastNotifiedByRecipient = new Map();

let pushSender = sendFriendOnlinePush;

// ── TEMPORARY DEBUG (remove before committing) ───────────────────────────────
// Every path that can stop a friend-online notification prints exactly one
// reason. These helpers only log; they never change state or return values.
const debugInfo = (message, details = "") => {
  console.log(
    `[OnlineNotify][DEBUG] ${message}${details ? ` | ${details}` : ""}`
  );
};

const debugSkip = (reason, details = "") => {
  console.log(
    `[OnlineNotify][DEBUG] SKIP: ${reason}${details ? ` | ${details}` : ""}`
  );
};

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
  lastNotifiedByRecipient.clear();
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
  debugInfo(
    "offline recorded",
    `user=${key} since=${new Date(
      offlineSinceByUser.get(key)
    ).toISOString()} grace=${OFFLINE_GRACE_MS}ms`
  );
  if (confirmedOfflineUsers.has(key) || graceTimers.has(key)) {
    debugInfo("offline already recorded; keeping existing grace timer", `user=${key}`);
    return;
  }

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
    debugInfo("offline confirmed after grace period", `user=${key}`);
    return true;
  }

  // Reconnected before the grace period ended: forget the disconnect.
  debugInfo(
    "grace elapsed but user is online or had no offline record; discarding",
    `user=${key} isOnline=${isOnline(key)} hadOfflineRecord=${offlineSinceByUser.has(
      key
    )}`
  );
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
    if (!offlineSince) {
      debugSkip(
        "no offline record",
        `user=${key} (fresh server process, or this process never saw the disconnect)`
      );
    } else {
      debugSkip(
        "offline record not confirmed (grace period did not complete)",
        `user=${key} offlineSince=${new Date(offlineSince).toISOString()}`
      );
    }
    return { shouldNotify: false, offlineMs: 0 };
  }

  const offlineMs = Math.max(0, atMs - offlineSince);
  if (offlineMs < MIN_OFFLINE_MS) {
    debugSkip(
      "offline under 10 minutes",
      `user=${key} offlineMs=${offlineMs} required=${MIN_OFFLINE_MS}`
    );
    return { shouldNotify: false, offlineMs };
  }

  debugInfo(
    "offline long enough; checking which friends should be notified",
    `user=${key} offlineMs=${offlineMs}`
  );
  return { shouldNotify: true, offlineMs };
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
 *   - the friend must have their own master switch enabled;
 *   - the friend must be offline;
 *   - the friend must have a live (attached, unpaused) push subscription;
 *   - the RECIPIENT must not have received a friend-online push within
 *     NOTIFY_COOLDOWN_MS, regardless of which friend triggered it.
 *
 * @returns {Promise<{ sent: number, reason?: string }>}
 */
export const notifyFriendsUserOnline = async (
  subjectUserId,
  { at = new Date(), sendPush = pushSender } = {}
) => {
  const subjectId = keyFor(subjectUserId);
  if (!subjectId) {
    debugSkip("no subject id");
    return { sent: 0, reason: "NO_SUBJECT" };
  }

  const atMs = at instanceof Date ? at.getTime() : new Date(at).getTime();

  const subject = await User.findById(subjectId)
    .select("nickname appearOffline isBanned banExpiresAt")
    .lean();

  if (!subject?.nickname) {
    debugSkip("subject missing or has no nickname", `subject=${subjectId}`);
    return { sent: 0, reason: "NO_SUBJECT" };
  }
  if (subject.appearOffline === true) {
    debugSkip("appearOffline", `subject=${subjectId}`);
    return { sent: 0, reason: "APPEAR_OFFLINE" };
  }
  if (activeBan(subject, atMs)) {
    debugSkip("subject is banned", `subject=${subjectId}`);
    return { sent: 0, reason: "BANNED" };
  }

  const friendships = await Friendship.find({
    status: "accepted",
    $or: [{ userA: subjectId }, { userB: subjectId }],
  })
    .select("userA userB notifyOnlineA notifyOnlineB")
    .lean();

  if (friendships.length === 0) {
    debugSkip("no accepted friendships", `subject=${subjectId}`);
    return { sent: 0 };
  }

  const recipients = new Set();

  for (const friendship of friendships) {
    const subjectIsA = friendship.userA.toString() === subjectId;
    const friendId = subjectIsA
      ? friendship.userB.toString()
      : friendship.userA.toString();

    // The recipient's own side of the opt-in controls this alert.
    const optedIn = subjectIsA
      ? friendship.notifyOnlineB === true
      : friendship.notifyOnlineA === true;
    if (!optedIn) {
      debugSkip(
        "bell off",
        `recipient=${friendId} subject=${subjectId} checked=${subjectIsA ? "notifyOnlineB" : "notifyOnlineA"}`
      );
      continue;
    }
    if (isOnline(friendId)) {
      debugSkip("friend already online", `recipient=${friendId}`);
      continue;
    }

    recipients.add(friendId);
  }

  if (recipients.size === 0) {
    debugSkip("no eligible recipients after bell/online checks", `subject=${subjectId}`);
    return { sent: 0 };
  }

  const recipientIds = [...recipients];

  // Drop friends who cannot receive anything: missing/banned accounts, the
  // recipient's master switch, and subscriptions that are detached, paused,
  // or gone. None of these skips may start the cooldown.
  const friendDocs = await User.find({ _id: { $in: recipientIds } })
    .select("isBanned banExpiresAt friendOnlineNotifications")
    .lean();
  const existingIds = new Set(
    friendDocs.map((friend) => friend._id.toString())
  );
  const blockedIds = new Set(
    friendDocs
      .filter((friend) => activeBan(friend, atMs))
      .map((friend) => friend._id.toString())
  );
  const masterOffIds = new Set(
    friendDocs
      .filter((friend) => friend.friendOnlineNotifications === false)
      .map((friend) => friend._id.toString())
  );

  const subscriptions = await PushSubscription.find({
    userId: { $in: recipientIds },
    ...activeSubscriptionFilter(new Date(atMs)),
  })
    .select("userId")
    .lean();
  const subscribedIds = new Set(
    subscriptions.map((sub) => sub.userId.toString())
  );

  const deliverable = recipientIds.filter(
    (friendId) =>
      existingIds.has(friendId) &&
      !blockedIds.has(friendId) &&
      !masterOffIds.has(friendId) &&
      subscribedIds.has(friendId)
  );

  for (const friendId of recipientIds) {
    if (!existingIds.has(friendId)) {
      debugSkip("recipient account missing", `recipient=${friendId}`);
    } else if (blockedIds.has(friendId)) {
      debugSkip("recipient is banned", `recipient=${friendId}`);
    } else if (masterOffIds.has(friendId)) {
      debugSkip("master switch off", `recipient=${friendId}`);
    } else if (!subscribedIds.has(friendId)) {
      debugSkip(
        "no subscription",
        `recipient=${friendId} (no live attached/unpaused push subscription)`
      );
    }
  }

  if (deliverable.length === 0) {
    debugSkip("no deliverable recipients", `subject=${subjectId}`);
    return { sent: 0 };
  }

  // Reserve the cooldown synchronously, before awaiting any send. If two
  // friends come online at almost the same moment, only the first call can
  // claim a recipient; the second sees the timestamp and skips them.
  const reserved = [];
  for (const friendId of deliverable) {
    const lastSentAt = lastNotifiedByRecipient.get(friendId) || 0;
    if (atMs - lastSentAt < NOTIFY_COOLDOWN_MS) {
      debugSkip(
        "cooldown",
        `recipient=${friendId} remainingMs=${
          NOTIFY_COOLDOWN_MS - (atMs - lastSentAt)
        }`
      );
      continue;
    }
    reserved.push(friendId);
    lastNotifiedByRecipient.set(friendId, atMs);
    debugInfo("cooldown slot reserved; sending push", `recipient=${friendId}`);
  }

  if (reserved.length === 0) {
    debugSkip("every deliverable recipient is in cooldown", `subject=${subjectId}`);
    return { sent: 0 };
  }

  const results = await Promise.allSettled(
    reserved.map(async (friendId) => {
      try {
        const sent = await sendPush(friendId);
        // A failed/skipped delivery must not block the next alert.
        if (sent !== true) lastNotifiedByRecipient.delete(friendId);
        return sent;
      } catch (err) {
        lastNotifiedByRecipient.delete(friendId);
        throw err;
      }
    })
  );

  results.forEach((result, index) => {
    const friendId = reserved[index];
    if (result.status === "rejected") {
      debugSkip(
        "push sender threw",
        `recipient=${friendId} error=${result.reason?.message}`
      );
    } else if (result.value !== true) {
      debugSkip("push send failed", `recipient=${friendId}`);
    } else {
      debugInfo("push sent", `recipient=${friendId}`);
    }
  });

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
  debugInfo("first socket connected; evaluating friend-online notification", `user=${userId}`);
  const decision = registerUserOnline(userId, atMs);
  if (!decision.shouldNotify) {
    debugInfo(
      "notifier not called for this connection",
      `user=${userId} reason=offline decision returned shouldNotify=false`
    );
    return { ...decision, sent: 0 };
  }

  try {
    const result = await notifyFriendsUserOnline(userId, {
      at: new Date(atMs),
    });
    debugInfo(
      "notifier finished",
      `subject=${userId} sent=${result.sent} reason=${result.reason || "none"}`
    );
    return { ...decision, ...result };
  } catch (err) {
    console.error("[OnlineNotify] send failed:", err.message);
    return { ...decision, sent: 0, error: true };
  }
};

/** Called by the socket disconnect handler when the LAST socket drops. */
export const handleUserDisconnected = (userId, atMs = Date.now()) => {
  debugInfo("last socket disconnected; starting offline tracking", `user=${userId}`);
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
