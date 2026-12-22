import mongoose from "mongoose";
import User from "../models/User.js";
import ThreadMessage from "../models/ThreadMessage.js";
import { THREAD_RETENTION_MS } from "../config/thread.js";
import { getIo } from "../sockets/socketRegistry.js";

/**
 * Campus Thread unread state and live dot notifications.
 *
 * The database is the source of truth: `User.threadLastReadAt` is advanced
 * only on thread-room lifecycle transitions (join, leave, room disconnect),
 * never per message. Unread checks use one indexed `createdAt` query over
 * visible messages and return only a boolean.
 *
 * The in-memory set below only suppresses duplicate live `thread-unread`
 * events for users already known to have an unread dot during their current
 * connection; it is cleared when they join the room or disconnect.
 */

export const THREAD_UNREAD_EVENT = "thread-unread";
export const THREAD_UNREAD_LOOKUP_CONCURRENCY = 20;

const THREAD_ROOM = "thread";
const notifiedUnreadUsers = new Set();
// Tracks in-flight read-marker writes so a request arriving right after
// leaving the thread cannot read a stale timestamp and flash a false dot.
const pendingReadWrites = new Map();

const keyFor = (userId) => userId?.toString?.() || null;

const normalizeInstant = (value, fallback = new Date()) => {
  if (value == null) return fallback;
  const instant = value instanceof Date ? value : new Date(value);
  return Number.isNaN(instant.getTime()) ? fallback : instant;
};

/** Clears the live dedupe marker for a user (join, leave or disconnect). */
export const clearThreadUnreadNotified = (userId) => {
  const key = keyFor(userId);
  if (key) notifiedUnreadUsers.delete(key);
};

/** Test-only reset for the volatile live dedupe set. */
export const resetThreadUnreadLiveState = () => {
  notifiedUnreadUsers.clear();
};

const claimThreadUnreadNotified = (userId) => {
  const key = keyFor(userId);
  if (!key) return false;
  if (notifiedUnreadUsers.has(key)) return false;
  notifiedUnreadUsers.add(key);
  return true;
};

const waitForPendingRead = async (key) => {
  const pending = pendingReadWrites.get(key);
  if (!pending) return;
  try {
    await pending;
  } catch {
    // The caller re-reads the durable marker below; a failed write simply
    // leaves the previous value in place.
  }
};

/**
 * Returns whether the user has at least one visible, unread thread message
 * from someone else inside the 72-hour window. Missing `threadLastReadAt` is
 * initialized to `now` and treated as caught up on this first check.
 */
export const getThreadUnread = async (userId, { now = new Date() } = {}) => {
  const key = keyFor(userId);
  if (!key || !mongoose.isValidObjectId(key)) return false;

  const instant = normalizeInstant(now, new Date());
  await waitForPendingRead(key);

  let user = await User.findById(key)
    .select("threadLastReadAt threadBanned")
    .lean();

  if (!user || user.threadBanned === true) return false;

  if (!user.threadLastReadAt) {
    const initialized = await User.findOneAndUpdate(
      { _id: user._id, threadLastReadAt: null },
      { $set: { threadLastReadAt: instant } },
      { returnDocument: "after" }
    )
      .select("threadLastReadAt")
      .lean();
    if (initialized) return false;

    // Another check initialized the field concurrently; re-read and evaluate.
    user = await User.findById(key)
      .select("threadLastReadAt threadBanned")
      .lean();
    if (!user || user.threadBanned === true || !user.threadLastReadAt) {
      return false;
    }
  }

  const lastRead = new Date(user.threadLastReadAt);
  if (Number.isNaN(lastRead.getTime())) {
    await User.updateOne(
      { _id: user._id },
      { $set: { threadLastReadAt: instant } }
    );
    return false;
  }

  const windowStart = new Date(instant.getTime() - THREAD_RETENTION_MS);
  const unread = await ThreadMessage.exists({
    createdAt: { $gt: lastRead, $gte: windowStart },
    sender: { $ne: user._id },
    deletedByUser: { $ne: true },
    deletedByAdmin: { $ne: true },
    autoHidden: { $ne: true },
  });

  return Boolean(unread);
};

/** Advances the user's read marker to `at` (one small update, no fetch). */
export const markThreadRead = (userId, { at = new Date() } = {}) => {
  const key = keyFor(userId);
  if (!key || !mongoose.isValidObjectId(key)) return Promise.resolve(false);

  const instant = normalizeInstant(at, new Date());
  const tracked = User.updateOne(
    { _id: key },
    { $set: { threadLastReadAt: instant } }
  )
    .then(() => true)
    .finally(() => {
      if (pendingReadWrites.get(key) === tracked) {
        pendingReadWrites.delete(key);
      }
    });

  // Avoid an unhandled rejection from this cleanup chain; callers still
  // receive the tracked rejection and decide whether to log it.
  tracked.catch(() => {});
  pendingReadWrites.set(key, tracked);
  return tracked;
};

const loadConnectedSockets = async (io) => {
  let target = io;
  if (!target) {
    try {
      target = getIo();
    } catch {
      return [];
    }
  }
  if (!target) return [];

  try {
    const sockets = target.sockets?.sockets;
    if (sockets && typeof sockets.values === "function") {
      return Array.from(sockets.values());
    }
    if (typeof target.fetchSockets === "function") {
      return await target.fetchSockets();
    }
    return [];
  } catch (err) {
    console.error(
      `[ThreadUnread] socket lookup failed error=${err?.name || "Error"}`
    );
    return [];
  }
};

const isInThreadRoom = (socket) =>
  socket?.rooms?.has?.(THREAD_ROOM) === true;

/**
 * Groups connected sockets by user, dropping users who have any socket in the
 * thread room (they are seeing messages live already).
 */
const groupSocketsByUser = (sockets) => {
  const byUser = new Map();
  const inRoom = new Set();

  for (const socket of sockets) {
    if (!socket || socket.connected === false) continue;
    const key = keyFor(socket.userId);
    if (!key) continue;
    if (isInThreadRoom(socket)) {
      inRoom.add(key);
      continue;
    }
    const list = byUser.get(key);
    if (list) list.push(socket);
    else byUser.set(key, [socket]);
  }

  for (const key of inRoom) byUser.delete(key);
  return byUser;
};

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

const findMessage = async (messageOrId) => {
  // ObjectIds expose an `_id` self-reference, so identify a preloaded row by
  // its selected message fields rather than `_id` alone.
  if (
    messageOrId &&
    typeof messageOrId === "object" &&
    messageOrId._id &&
    (messageOrId.sender !== undefined || messageOrId.createdAt !== undefined)
  ) {
    return messageOrId;
  }
  const rawId = messageOrId?._id ?? messageOrId?.id ?? messageOrId;
  const messageId = rawId?.toString?.();
  if (!messageId || !mongoose.isValidObjectId(messageId)) return null;
  return ThreadMessage.findById(messageId)
    .select("_id sender createdAt deletedByUser deletedByAdmin autoHidden")
    .lean();
};

/**
 * Emits `thread-unread` only to connected users who are not the sender, not
 * in the thread room, can still read the thread, and are transitioning from
 * no unread messages to unread. The payload is a bare boolean hint; clients
 * still re-fetch from the database to recover state.
 */
export const notifyThreadUnread = async (
  messageOrId,
  { io = null, now = null } = {}
) => {
  const message = await findMessage(messageOrId);
  if (
    !message ||
    message.deletedByUser === true ||
    message.deletedByAdmin === true ||
    message.autoHidden === true
  ) {
    return { notified: 0 };
  }

  const senderId = keyFor(message.sender);
  if (!senderId || !mongoose.isValidObjectId(senderId)) {
    return { notified: 0 };
  }

  const instant = normalizeInstant(now, new Date());
  const createdAt = message.createdAt
    ? new Date(message.createdAt)
    : instant;
  if (Number.isNaN(createdAt.getTime())) return { notified: 0 };

  const windowStart = new Date(instant.getTime() - THREAD_RETENTION_MS);
  if (createdAt < windowStart) return { notified: 0 };

  const socketsByUser = groupSocketsByUser(await loadConnectedSockets(io));
  socketsByUser.delete(senderId);

  const candidateIds = [...socketsByUser.keys()].filter(
    (userId) => !notifiedUnreadUsers.has(userId)
  );
  if (candidateIds.length === 0) return { notified: 0 };

  // Missing/null read markers are "caught up" until the first unread check.
  const users = await User.find({
    _id: { $in: candidateIds },
    threadBanned: { $ne: true },
    threadLastReadAt: { $ne: null },
  })
    .select("_id threadLastReadAt")
    .lean();

  const ready = await mapWithConcurrency(
    users,
    THREAD_UNREAD_LOOKUP_CONCURRENCY,
    async (user) => {
      const userId = keyFor(user._id);
      if (!userId || notifiedUnreadUsers.has(userId)) return null;

      const lastRead = new Date(user.threadLastReadAt);
      if (Number.isNaN(lastRead.getTime())) return null;
      if (!(createdAt > lastRead)) return null;

      // A user who already had unread messages was not in the "no unread"
      // state before this message, so this is not a transition. The tie-break
      // makes equal-millisecond messages notify only for the earliest row.
      const hadUnread = await ThreadMessage.exists({
        $or: [
          {
            createdAt: { $gt: lastRead, $gte: windowStart, $lt: createdAt },
          },
          { createdAt, _id: { $lt: message._id } },
        ],
        sender: { $ne: user._id },
        deletedByUser: { $ne: true },
        deletedByAdmin: { $ne: true },
        autoHidden: { $ne: true },
      });
      if (hadUnread) return null;

      return user;
    }
  );

  let notified = 0;
  for (const user of ready) {
    if (!user) continue;
    const userId = keyFor(user._id);
    const sockets = (socketsByUser.get(userId) || []).filter(
      (socket) => socket.connected !== false && !isInThreadRoom(socket)
    );
    if (sockets.length === 0) continue;
    if (!claimThreadUnreadNotified(userId)) continue;

    for (const socket of sockets) {
      socket.emit(THREAD_UNREAD_EVENT, { unread: true });
    }
    notified += 1;
  }

  return { notified };
};

/**
 * Fire-and-forget entry point used after a thread message is created. Never
 * rejects into the message path and only logs the error name.
 */
export const queueThreadUnreadEvent = (messageOrId, options = {}) => {
  return Promise.resolve()
    .then(() => notifyThreadUnread(messageOrId, options))
    .catch((err) => {
      console.error(
        `[ThreadUnread] live notification failed error=${err?.name || "Error"}`
      );
      return { notified: 0 };
    });
};

export default {
  THREAD_UNREAD_EVENT,
  THREAD_UNREAD_LOOKUP_CONCURRENCY,
  getThreadUnread,
  markThreadRead,
  clearThreadUnreadNotified,
  resetThreadUnreadLiveState,
  notifyThreadUnread,
  queueThreadUnreadEvent,
};
