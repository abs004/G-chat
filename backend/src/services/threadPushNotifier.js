import mongoose from "mongoose";
import webpush from "web-push";
import ThreadMessage from "../models/ThreadMessage.js";
import PushSubscription from "../models/PushSubscription.js";
import {
  THREAD_PUSH_ANNOUNCEMENT_COOLDOWN,
  THREAD_PUSH_COOLDOWN,
  THREAD_PUSH_QUIET_END,
  THREAD_PUSH_QUIET_START,
} from "../config/thread.js";
import { getIstDateTime } from "../jobs/primeTimeNotifier.js";
import {
  activeSubscriptionFilter,
  now as sharedNow,
} from "./pushPause.js";
import {
  ensureStoredSubscriptionEndpointValid,
  PUSH_REQUEST_TIMEOUT_MS,
} from "./pushSubscriptionValidation.js";
import { getIo } from "../sockets/socketRegistry.js";
import { isOnline } from "../sockets/presence.js";

/**
 * Campus Thread push notifications.
 *
 * A new thread message queues this work after creation and broadcast, completely
 * off the socket handler's path. Notifications are best-effort: failures are
 * logged with only the user id and error name and never affect the message.
 *
 * Cooldowns are claimed durably per recipient row with an atomic conditional
 * update, so concurrent sends and restarts cannot double-send. Quiet hours are
 * evaluated in IST using the shared prime-time formatter and are never deferred.
 */

// Kept in sync with THREAD_ROOM in sockets/threadHandler.js without importing
// the handler (which imports this module for the async queue).
const THREAD_ROOM = "thread";

export const THREAD_PUSH_SEND_BATCH_SIZE = 20;
export const THREAD_PUSH_SEND_OPTIONS = Object.freeze({
  // A thread message notification is only useful while the thread is active.
  TTL: 3600,
  urgency: "normal",
  timeout: PUSH_REQUEST_TIMEOUT_MS,
});

/** Fixed copy. No message text, nickname, avatar, ids or sender data. */
export const THREAD_PUSH_MESSAGE = Object.freeze({
  title: "Campus Thread",
  body: "New messages in Campus Thread",
  tag: "campus-thread",
  url: "/campus-thread",
  icon: "/favicon-96x96.png",
  badge: "/favicon-96x96.png",
});

export const THREAD_PUSH_ANNOUNCEMENT = Object.freeze({
  title: "Campus Thread",
  body: "New announcement in Campus Thread",
  tag: "campus-thread",
  url: "/campus-thread",
  icon: "/favicon-96x96.png",
  badge: "/favicon-96x96.png",
});

const parseQuietMinutes = (value, fallback) => {
  if (typeof value !== "string") return fallback;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return fallback;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return fallback;
  return hour * 60 + minute;
};

const DEFAULT_QUIET_START_MINUTES = parseQuietMinutes(
  THREAD_PUSH_QUIET_START,
  23 * 60
);
const DEFAULT_QUIET_END_MINUTES = parseQuietMinutes(THREAD_PUSH_QUIET_END, 7 * 60);

/**
 * Whether `at` falls inside the IST quiet window [start, end). Windows that
 * cross midnight (the default 23:00-07:00) are supported. Equal start and end
 * values disable quiet hours entirely.
 */
export const isThreadPushQuietHours = (
  at = sharedNow(),
  start = THREAD_PUSH_QUIET_START,
  end = THREAD_PUSH_QUIET_END
) => {
  const value = at instanceof Date ? at : new Date(at);
  const instant = Number.isNaN(value.getTime()) ? sharedNow() : value;
  const startMinute = parseQuietMinutes(start, DEFAULT_QUIET_START_MINUTES);
  const endMinute = parseQuietMinutes(end, DEFAULT_QUIET_END_MINUTES);
  if (startMinute === endMinute) return false;

  const { hour, minute } = getIstDateTime(instant);
  const current = hour * 60 + minute;

  if (startMinute < endMinute) {
    return current >= startMinute && current < endMinute;
  }
  return current >= startMinute || current < endMinute;
};

const isDeliverableMessage = (message) =>
  Boolean(message) &&
  message.deletedByUser !== true &&
  message.deletedByAdmin !== true &&
  message.autoHidden !== true;

const loadRoomUserIds = async (io) => {
  let target = io;
  if (!target) {
    try {
      target = getIo();
    } catch {
      return new Set();
    }
  }
  if (!target) return new Set();

  try {
    let sockets = [];
    if (typeof target.in === "function") {
      const room = target.in(THREAD_ROOM);
      if (room && typeof room.fetchSockets === "function") {
        sockets = await room.fetchSockets();
      }
    } else if (typeof target.fetchSockets === "function") {
      sockets = await target.fetchSockets();
    }

    const ids = new Set();
    for (const socket of sockets || []) {
      const userId = socket?.userId?.toString();
      if (userId) ids.add(userId);
    }
    return ids;
  } catch (err) {
    console.error(
      `[ThreadPush] room lookup failed error=${err?.name || "Error"}`
    );
    return new Set();
  }
};

const loadOnlineUserIds = (userIds, onlineCheck = isOnline) => {
  const online = new Set();
  try {
    for (const userId of userIds) {
      if (onlineCheck(userId)) online.add(userId);
    }
  } catch (err) {
    // Fail toward sending, matching the thread-room lookup fallback.
    console.error(
      `[ThreadPush] presence lookup failed error=${err?.name || "Error"}`
    );
    return new Set();
  }
  return online;
};

/**
 * One batched aggregation selects every recipient that may receive a thread
 * push: active subscription, not the sender, thread notifications not opted
 * out (missing field = ON), not thread-banned/muted, not app-banned. Live room
 * membership and app-wide online presence are filtered in memory after this
 * query.
 */
const findEligibleRecipients = async (senderId, at) => {
  const senderObjectId = new mongoose.Types.ObjectId(senderId);

  return PushSubscription.aggregate([
    {
      $match: {
        ...activeSubscriptionFilter(at),
        userId: { $ne: senderObjectId },
      },
    },
    {
      $lookup: {
        from: "users",
        let: { recipientId: "$userId" },
        pipeline: [
          { $match: { $expr: { $eq: ["$_id", "$$recipientId"] } } },
          {
            $project: {
              threadNotifications: 1,
              threadBanned: 1,
              threadMutedUntil: 1,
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
        "recipient.threadNotifications": { $ne: false },
        "recipient.threadBanned": { $ne: true },
        $nor: [{ "recipient.threadMutedUntil": { $gt: at } }],
        $or: [
          { "recipient.isBanned": { $ne: true } },
          { "recipient.banExpiresAt": { $ne: null, $lte: at } },
        ],
      },
    },
    {
      $project: {
        _id: 1,
        userId: 1,
        subscription: 1,
      },
    },
  ]);
};

/** Atomically claims this recipient's cooldown slot, or returns null. */
const claimRecipient = async (recipient, { at, announcement }) => {
  const field = announcement ? "lastThreadAnnouncementPushAt" : "lastThreadPushAt";
  const cooldown = announcement
    ? THREAD_PUSH_ANNOUNCEMENT_COOLDOWN
    : THREAD_PUSH_COOLDOWN;
  const cutoff = new Date(at.getTime() - cooldown);

  try {
    return await PushSubscription.findOneAndUpdate(
      {
        _id: recipient._id,
        ...activeSubscriptionFilter(at),
        $or: [{ [field]: null }, { [field]: { $lte: cutoff } }],
      },
      { $set: { [field]: at } },
      { returnDocument: "after" }
    )
      .select("_id userId subscription")
      .lean();
  } catch (err) {
    console.error(
      `[ThreadPush] claim failed userId=${recipient.userId} error=${err?.name || "Error"}`
    );
    return null;
  }
};

/** Runs async work with a fixed upper bound on in-flight operations. */
const mapWithConcurrency = async (items, limit, mapper) => {
  const results = new Array(items.length);
  let nextIndex = 0;

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await mapper(items[index], index);
      }
    }
  );

  await Promise.all(workers);
  return results;
};

const sendOne = async (subscriptionDoc, payload) => {
  if (!(await ensureStoredSubscriptionEndpointValid(subscriptionDoc))) {
    return false;
  }

  try {
    await webpush.sendNotification(
      subscriptionDoc.subscription,
      payload,
      THREAD_PUSH_SEND_OPTIONS
    );
    return true;
  } catch (err) {
    if (err?.statusCode === 410 || err?.statusCode === 404) {
      try {
        await PushSubscription.findByIdAndDelete(subscriptionDoc._id);
      } catch {
        // Cleanup failure must never surface as an unhandled push error.
      }
    }
    console.error(
      `[ThreadPush] push failed userId=${subscriptionDoc.userId} error=${err?.name || "Error"}`
    );
    throw err;
  }
};

/**
 * Delivers one thread message notification to eligible recipients.
 * Never throws on send failures; callers decide whether to await it.
 */
export const notifyThreadMessagePush = async (
  messageOrId,
  {
    io = null,
    at = null,
    quietStart = THREAD_PUSH_QUIET_START,
    quietEnd = THREAD_PUSH_QUIET_END,
    onlineCheck = isOnline,
  } = {}
) => {
  const rawId =
    messageOrId && typeof messageOrId === "object"
      ? messageOrId._id ?? messageOrId.id
      : messageOrId;
  const messageId = rawId?.toString?.();
  if (!messageId || !mongoose.isValidObjectId(messageId)) {
    return { sent: 0, failed: 0, claimed: 0, reason: "invalid-message" };
  }

  const instant =
    at == null
      ? sharedNow()
      : at instanceof Date
        ? at
        : new Date(at);
  if (Number.isNaN(instant.getTime())) {
    return { sent: 0, failed: 0, claimed: 0, reason: "invalid-time" };
  }

  // Quiet hours suppress without deferring; nothing is stored or retried later.
  if (isThreadPushQuietHours(instant, quietStart, quietEnd)) {
    return { sent: 0, failed: 0, claimed: 0, reason: "quiet-hours" };
  }

  const message = await ThreadMessage.findById(messageId)
    .select("_id sender postedInAdminOnly deletedByUser deletedByAdmin autoHidden")
    .lean();
  if (!isDeliverableMessage(message)) {
    return { sent: 0, failed: 0, claimed: 0, reason: "not-deliverable" };
  }

  const senderId = message.sender?.toString();
  if (!senderId || !mongoose.isValidObjectId(senderId)) {
    return { sent: 0, failed: 0, claimed: 0, reason: "not-deliverable" };
  }

  const announcement = message.postedInAdminOnly === true;
  const [roomUserIds, candidates] = await Promise.all([
    loadRoomUserIds(io),
    findEligibleRecipients(senderId, instant),
  ]);

  const recipients = [];
  const seen = new Set();
  for (const row of candidates) {
    const userId = row.userId?.toString();
    if (!userId || userId === senderId) continue;
    if (seen.has(userId) || roomUserIds.has(userId)) continue;
    seen.add(userId);
    recipients.push(row);
  }

  // Regular messages also skip users online anywhere in the app. Admin-only
  // announcements keep the narrower in-room exception so online users who are
  // elsewhere in the app still receive them.
  if (!announcement && recipients.length > 0) {
    const onlineUserIds = loadOnlineUserIds(
      recipients.map((row) => row.userId.toString()),
      onlineCheck
    );
    if (onlineUserIds.size > 0) {
      const offlineRecipients = recipients.filter(
        (row) => !onlineUserIds.has(row.userId.toString())
      );
      recipients.length = 0;
      recipients.push(...offlineRecipients);
    }
  }

  if (recipients.length === 0) {
    return { sent: 0, failed: 0, claimed: 0, reason: "no-recipients" };
  }

  const claims = await mapWithConcurrency(
    recipients,
    THREAD_PUSH_SEND_BATCH_SIZE,
    (recipient) => claimRecipient(recipient, { at: instant, announcement })
  );
  const claimed = claims.filter(Boolean);
  if (claimed.length === 0) {
    return { sent: 0, failed: 0, claimed: 0, reason: "cooldown" };
  }

  // Re-check moderation state immediately before any send. A message removed
  // or auto-hidden after the first lookup must never produce a push.
  const freshMessage = await ThreadMessage.findById(messageId)
    .select("_id deletedByUser deletedByAdmin autoHidden")
    .lean();
  if (!isDeliverableMessage(freshMessage)) {
    return {
      sent: 0,
      failed: 0,
      claimed: claimed.length,
      reason: "not-deliverable",
    };
  }

  const payload = JSON.stringify(
    announcement ? THREAD_PUSH_ANNOUNCEMENT : THREAD_PUSH_MESSAGE
  );

  let sent = 0;
  let failed = 0;
  for (
    let index = 0;
    index < claimed.length;
    index += THREAD_PUSH_SEND_BATCH_SIZE
  ) {
    const batch = claimed.slice(index, index + THREAD_PUSH_SEND_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map((subscriptionDoc) => sendOne(subscriptionDoc, payload))
    );
    for (const result of results) {
      if (result.status === "fulfilled") {
        if (result.value === true) sent += 1;
      } else {
        failed += 1;
      }
    }
  }

  return {
    sent,
    failed,
    claimed: claimed.length,
    reason: sent > 0 || failed > 0 ? "sent" : "no-send"
  };
};

/**
 * Fire-and-forget entry point used by the thread socket handler. Resolves after
 * the work settles, but never rejects, so push failures cannot affect the
 * message path.
 */
export const queueThreadMessagePush = (messageOrId, options = {}) => {
  return Promise.resolve()
    .then(() => notifyThreadMessagePush(messageOrId, options))
    .catch((err) => {
      // Only the error name: never message content, endpoints or keys.
      console.error(`[ThreadPush] queue failed error=${err?.name || "Error"}`);
      return { sent: 0, failed: 0, claimed: 0, reason: "error" };
    });
};

export default {
  THREAD_PUSH_MESSAGE,
  THREAD_PUSH_ANNOUNCEMENT,
  THREAD_PUSH_SEND_BATCH_SIZE,
  THREAD_PUSH_SEND_OPTIONS,
  isThreadPushQuietHours,
  notifyThreadMessagePush,
  queueThreadMessagePush,
};
