import mongoose from "mongoose";
import ThreadMessage from "../models/ThreadMessage.js";
import User from "../models/User.js";
import { encryptMessage } from "../utils/crypto.js";
import { maskProfanity } from "../utils/profanity.js";
import { validatePlaintextContent } from "../utils/messageValidation.js";
import { validateGifAttachment } from "../utils/gifValidation.js";
import { GIF_MESSAGE_PLACEHOLDER } from "../config/gifs.js";
import {
  isAllowedReaction,
  toClientReactionSummary,
} from "../config/reactions.js";
import { buildReactionPipeline } from "../utils/reactionPipeline.js";
import {
  THREAD_RETENTION_MS,
  THREAD_SLOW_MODE_INTERVAL_MS,
  getThreadHistory,
  getThreadSettings,
  getThreadState,
  isWithinThreadWindow,
  loadThreadIdentities,
  loadThreadRelationships,
  loadThreadRelationshipsByViewer,
  THREAD_RELATIONSHIP,
  toClientThreadMessage,
} from "../services/threadService.js";
import {
  SERVICE_UNAVAILABLE_CODE,
  SERVICE_UNAVAILABLE_MESSAGE,
  logServiceUnavailable,
} from "../utils/serviceUnavailable.js";
import { queueThreadMessagePush } from "../services/threadPushNotifier.js";
import {
  clearThreadUnreadNotified,
  getThreadUnread,
  markThreadRead,
  queueThreadUnreadEvent,
} from "../services/threadUnreadService.js";

export const THREAD_ROOM = "thread";
const threadRoomSockets = new WeakSet();

// Token bucket: ~1 message/second sustained, with a burst of 5.
export const THREAD_RATE_CAPACITY = 5;
export const THREAD_RATE_REFILL_PER_SECOND = 1;

const buckets = new Map();
const lastSentAt = new Map();

// Reactions have their own budget so they cannot consume the message quota.
const THREAD_REACTION_RATE_WINDOW_MS = 10 * 1000;
const THREAD_MAX_REACTIONS_PER_WINDOW = 20;
const reactionLog = new Map();

const consumeThreadQuota = (userId, now = Date.now()) => {
  const key = userId?.toString();
  if (!key) return false;

  const bucket = buckets.get(key) || {
    tokens: THREAD_RATE_CAPACITY,
    lastRefill: now,
  };

  const elapsedSeconds = Math.max(0, now - bucket.lastRefill) / 1000;
  bucket.tokens = Math.min(
    THREAD_RATE_CAPACITY,
    bucket.tokens + elapsedSeconds * THREAD_RATE_REFILL_PER_SECOND
  );
  bucket.lastRefill = now;

  if (bucket.tokens < 1) {
    buckets.set(key, bucket);
    return false;
  }

  bucket.tokens -= 1;
  buckets.set(key, bucket);
  return true;
};

const consumeReactionQuota = (userId, now = Date.now()) => {
  const key = userId?.toString();
  if (!key) return false;

  const recent = (reactionLog.get(key) || []).filter(
    (timestamp) => now - timestamp < THREAD_REACTION_RATE_WINDOW_MS
  );

  if (recent.length >= THREAD_MAX_REACTIONS_PER_WINDOW) {
    reactionLog.set(key, recent);
    return false;
  }

  recent.push(now);
  reactionLog.set(key, recent);
  return true;
};

/** Clears in-memory rate-limit state (used by tests). */
export const resetThreadRateLimits = () => {
  buckets.clear();
  lastSentAt.clear();
  reactionLog.clear();
};

const reject = (socket, ack, message, code = "THREAD_ERROR") => {
  socket.emit("thread-error", { message, code });
  ack?.({ ok: false, code, message });
};

const rejectBanned = (socket, ack) =>
  reject(socket, ack, "You can't access Campus Thread right now.", "THREAD_BANNED");

const rejectMuted = (socket, ack) =>
  reject(
    socket,
    ack,
    "You're muted in Campus Thread right now.",
    "THREAD_MUTED"
  );

const rejectAdminOnly = (socket, ack) =>
  reject(
    socket,
    ack,
    "Only admins can post right now.",
    "THREAD_ADMIN_ONLY"
  );

const rejectRateLimited = (socket, ack, message = "You're sending messages too fast") =>
  reject(socket, ack, message, "THREAD_RATE_LIMITED");

// Unexpected failures in thread handlers are database/eligibility lookup
// errors: fail closed with the retryable service code.
const rejectUnavailable = (socket, ack) =>
  reject(socket, ack, SERVICE_UNAVAILABLE_MESSAGE, SERVICE_UNAVAILABLE_CODE);

/**
 * Delivers an event to every socket currently in the thread room, shaping the
 * payload per recipient. This is what lets `mine` be correct without ever
 * sending `sender` to clients.
 */
const emitToThreadRoom = async (
  io,
  event,
  buildPayload,
  { prepare = null } = {}
) => {
  if (io && typeof io.in === "function") {
    try {
      const sockets = await io.in(THREAD_ROOM).fetchSockets();
      const context = prepare ? await prepare(sockets) : undefined;
      for (const recipient of sockets) {
        recipient.emit(event, buildPayload(recipient, context));
      }
      return;
    } catch {
      // Fall through to the simpler room broadcast below.
    }
  }

  if (io && typeof io.to === "function") {
    io.to(THREAD_ROOM).emit(event, buildPayload({ userId: null }, undefined));
  }
};

const joinThreadRoom = async (socket) => {
  if (!socket) return;
  const alreadyInRoom =
    socket.rooms &&
    typeof socket.rooms.has === "function" &&
    socket.rooms.has(THREAD_ROOM);
  if (!alreadyInRoom && typeof socket.join === "function") {
    await socket.join(THREAD_ROOM);
  }
  threadRoomSockets.add(socket);
};

const leaveThreadRoom = (socket) => {
  if (!socket) return false;
  const wasInRoom =
    threadRoomSockets.has(socket) ||
    (socket.rooms &&
      typeof socket.rooms.has === "function" &&
      socket.rooms.has(THREAD_ROOM));
  threadRoomSockets.delete(socket);
  try {
    socket.leave?.(THREAD_ROOM);
  } catch (err) {
    console.error(`[Thread] leave-thread error=${err?.name || "Error"}`);
  }
  return Boolean(wasInRoom);
};

const markThreadReadSafely = async (userId) => {
  try {
    await markThreadRead(userId);
  } catch (err) {
    console.error(
      `[Thread] read marker update failed error=${err?.name || "Error"}`
    );
  }
};

/**
 * Called from the central socket disconnect handler. Marks the thread read
 * only when this socket was actually in the room, and always clears the
 * volatile live unread marker for the disconnected account.
 */
export const handleThreadSocketDisconnect = async (socket) => {
  const wasInRoom =
    threadRoomSockets.has(socket) ||
    (socket?.rooms &&
      typeof socket.rooms.has === "function" &&
      socket.rooms.has(THREAD_ROOM));
  threadRoomSockets.delete(socket);
  clearThreadUnreadNotified(socket?.userId);
  if (!wasInRoom || !socket?.userId) return;
  await markThreadReadSafely(socket.userId);
};

/**
 * Broadcasts the current slow-mode/admin-only switches to everyone currently
 * in the thread room, plus every connected admin socket (admins on the Admin
 * Dashboard are not in the thread room). Each socket receives the event once,
 * even when it is both an admin and a thread-room member. The payload carries
 * no user ids.
 */
export const broadcastThreadSettings = (io, settings = {}) => {
  if (!io) return;

  const payload = {
    slowMode: settings.slowMode === true,
    adminOnly: settings.adminOnly === true,
    autoHideEnabled: settings.autoHideEnabled !== false,
    slowModeSeconds: Math.round(THREAD_SLOW_MODE_INTERVAL_MS / 1000),
  };

  // Enumerate connected sockets once so an admin who is also in the thread
  // room cannot be notified twice. `socket.isAdmin` is the same
  // database-verified flag used by the admin-user-count broadcasts.
  const sockets = io.sockets?.sockets;
  if (sockets && typeof sockets[Symbol.iterator] === "function") {
    for (const [, socket] of sockets) {
      if (!socket || typeof socket.emit !== "function") continue;
      const inThreadRoom = socket.rooms?.has?.(THREAD_ROOM) === true;
      if (inThreadRoom || socket.isAdmin === true) {
        socket.emit("thread-settings-updated", payload);
      }
    }
    return;
  }

  if (typeof io.to === "function") {
    io.to(THREAD_ROOM).emit("thread-settings-updated", payload);
  }
};

/**
 * Broadcasts a moderator removal to the thread room.
 *
 * Payloads are shaped per recipient: regular users receive a neutral
 * placeholder with no content/GIF/quote/reactions, while admin sockets receive
 * the original body plus removal metadata. This is the only place a removed
 * message is re-broadcast, so the original text never reaches a non-admin
 * client after removal.
 */
export const broadcastThreadMessageModerated = async (
  io,
  doc,
  moderatorNickname = null
) => {
  if (!doc) return;

  const identities = await loadThreadIdentities([
    doc.sender,
    doc.deletedByAdminId,
  ]);
  const authorIdentity = doc.sender
    ? identities.get(doc.sender.toString()) || null
    : null;

  await emitToThreadRoom(io, "thread-message-moderated", (recipient) =>
    toClientThreadMessage(doc, recipient.userId, authorIdentity, null, {
      viewerIsAdmin: recipient.isAdmin === true,
      moderatorNickname,
    })
  );
};

/**
 * Broadcasts an automatic review hold. Reuses the moderated event so existing
 * clients replace the row immediately; the extra `autoHidden` flag tells the UI
 * to show "Hidden pending review" instead of a moderator-removal placeholder.
 * Admins also receive the distinct reporter count for the evidence badge.
 */
export const broadcastThreadMessageAutoHidden = async (
  io,
  doc,
  reportCount = 0
) => {
  if (!doc) return;

  const identities = await loadThreadIdentities([doc.sender, doc.deletedByAdminId]);
  const authorIdentity = doc.sender
    ? identities.get(doc.sender.toString()) || null
    : null;

  await emitToThreadRoom(io, "thread-message-moderated", (recipient) =>
    toClientThreadMessage(doc, recipient.userId, authorIdentity, null, {
      viewerIsAdmin: recipient.isAdmin === true,
      autoHiddenReportCount: reportCount,
    })
  );
};

/**
 * One batched broadcast for an admin bulk removal. The payload is still shaped
 * per recipient, so regular users only ever receive placeholders while admin
 * sockets keep the original evidence. Only ONE event is emitted per recipient,
 * regardless of how many messages were removed.
 */
export const broadcastThreadMessagesModerated = async (
  io,
  docs = [],
  moderatorNickname = null
) => {
  const messages = (Array.isArray(docs) ? docs : []).filter(Boolean);
  if (messages.length === 0) return;

  const identityIds = [];
  for (const doc of messages) {
    if (doc.sender) identityIds.push(doc.sender);
    if (doc.deletedByAdminId && typeof doc.deletedByAdminId === "object") {
      identityIds.push(doc.deletedByAdminId);
    }
  }
  const identities = await loadThreadIdentities(identityIds);

  await emitToThreadRoom(io, "thread-messages-moderated", (recipient) => ({
    messages: messages.map((doc) => {
      const authorId = doc.sender?.toString();
      return toClientThreadMessage(
        doc,
        recipient.userId,
        authorId ? identities.get(authorId) || null : null,
        null,
        {
          viewerIsAdmin: recipient.isAdmin === true,
          moderatorNickname,
        }
      );
    }),
  }));
};

/**
 * Broadcasts a restored auto-hidden message with its original content. The
 * message is marked dismissed in the database, so a later report cannot hide
 * it again automatically.
 */
export const broadcastThreadMessageRestored = async (io, doc) => {
  if (!doc) return;

  const identities = await loadThreadIdentities([
    doc.sender,
    doc.replyTo?.sender,
  ]);
  const authorId = doc.sender?.toString();
  const replyAuthorId = doc.replyTo?.sender?.toString();

  await emitToThreadRoom(
    io,
    "thread-message-restored",
    (recipient, relationships) => {
      const entry = relationships?.get(String(recipient.userId));
      return toClientThreadMessage(
        doc,
        recipient.userId,
        authorId ? identities.get(authorId) || null : null,
        replyAuthorId ? identities.get(replyAuthorId) || null : null,
        {
          viewerIsAdmin: recipient.isAdmin === true,
          relationship: entry?.relationship,
          friendshipId: entry?.friendshipId,
          relationshipExpiresAt: entry?.expiresAt,
        }
      );
    },
    {
      // The restored message is visible again, so its per-viewer friend state
      // must be correct immediately, exactly like a fresh live message.
      prepare: (sockets) =>
        loadThreadRelationshipsByViewer(
          doc.sender,
          sockets.map((socket) => socket.userId).filter(Boolean)
        ),
    }
  );
};

/**
 * Validates the optional reply quote supplied by a client.
 *
 * Only the quoted message id is trusted: the content, author and nickname are
 * read from the stored row so a sender cannot put words in someone else's
 * mouth. `sender` is retained server-side for per-viewer "You" labelling and
 * stripped by threadService before any client payload is built.
 */
const buildReplyToField = async (replyTo) => {
  if (!replyTo || typeof replyTo !== "object" || Array.isArray(replyTo)) {
    return null;
  }
  if (
    typeof replyTo.messageId !== "string" ||
    !mongoose.isValidObjectId(replyTo.messageId)
  ) {
    return null;
  }

  const quoted = await ThreadMessage.findOne({
    _id: replyTo.messageId,
    deletedByUser: { $ne: true },
    deletedByAdmin: { $ne: true },
    autoHidden: { $ne: true },
  })
    .select("sender nickname handle content type createdAt")
    .lean();

  if (!quoted || !isWithinThreadWindow(quoted.createdAt)) return null;

  // Quote the author's CURRENT nickname (1v1 renders identities live); the
  // stored message nickname is only used if the account no longer exists.
  const quotedAuthor = quoted.sender
    ? await User.findById(quoted.sender).select("nickname").lean()
    : null;

  return {
    messageId: quoted._id,
    sender: quoted.sender,
    // Reuse the stored ciphertext; it is decrypted only when shaped for a
    // client, same as the main body.
    content: quoted.content || null,
    type: quoted.type === "gif" ? "gif" : "text",
    nickname:
      quotedAuthor?.nickname || quoted.nickname || quoted.handle || "Anonymous",
  };
};

/**
 * Registers the public Campus Thread socket handlers.
 *
 * The bot/Umesh handlers are intentionally NOT touched or called here: no bot
 * logic can read from or post to this room.
 */
const registerThreadHandlers = (socket, io) => {
  socket.on("join-thread", async (_payload, ack) => {
    try {
      const [state, settings] = await Promise.all([
        getThreadState(socket.userId),
        getThreadSettings(),
      ]);

      if (!state.canRead) return rejectBanned(socket, ack);

      await joinThreadRoom(socket);
      clearThreadUnreadNotified(socket.userId);
      await markThreadReadSafely(socket.userId);

      ack?.({
        ok: true,
        nickname: state.nickname,
        avatarSeed: state.avatarSeed,
        avatarOptions: state.avatarOptions,
        slowMode: settings.slowMode,
        slowModeSeconds: Math.round(THREAD_SLOW_MODE_INTERVAL_MS / 1000),
        adminOnly: settings.adminOnly,
        autoHideEnabled: settings.autoHideEnabled !== false,
        mutedUntil: state.mutedUntil,
        canPost: state.canPost,
        canRead: state.canRead,
        // Server-authoritative admin flag read with the access state. The
        // client uses it for admin-only posting and the moderator Remove
        // action; the REST route re-checks requireAdmin on every request.
        isAdmin: state.isAdmin === true,
      });
    } catch (err) {
      logServiceUnavailable("socket join-thread", err, {
        userId: socket.userId,
      });
      rejectUnavailable(socket, ack);
    }
  });

  socket.on("leave-thread", (payload, ack) => {
    const respond =
      typeof payload === "function"
        ? payload
        : typeof ack === "function"
          ? ack
          : null;
    const wasInRoom = leaveThreadRoom(socket);
    if (!wasInRoom || !socket.userId) {
      respond?.({ ok: true });
      return;
    }
    clearThreadUnreadNotified(socket.userId);
    // Register the pending write synchronously so an unread check triggered
    // immediately by the next screen cannot observe the previous timestamp.
    markThreadRead(socket.userId)
      .then(() => respond?.({ ok: true }))
      .catch((err) => {
        console.error(
          `[Thread] read marker update failed error=${err?.name || "Error"}`
        );
        respond?.({ ok: true });
      });
  });

  socket.on("get-thread-unread", async (payload, ack) => {
    const respond =
      typeof payload === "function"
        ? payload
        : typeof ack === "function"
          ? ack
          : () => {};
    try {
      const unread = await getThreadUnread(socket.userId);
      // Boolean only: never include user/message ids, counts or content.
      respond({ ok: true, unread });
    } catch (err) {
      logServiceUnavailable("socket get-thread-unread", err, {
        userId: socket.userId,
      });
      respond({
        ok: false,
        code: SERVICE_UNAVAILABLE_CODE,
        message: SERVICE_UNAVAILABLE_MESSAGE,
      });
    }
  });

  socket.on("get-thread-history", async ({ before } = {}, ack) => {
    try {
      const [state, settings] = await Promise.all([
        getThreadState(socket.userId),
        getThreadSettings(),
      ]);
      if (!state.canRead) return rejectBanned(socket, ack);

      const page = await getThreadHistory({
        before,
        viewerId: socket.userId,
        viewerIsAdmin: socket.isAdmin === true,
      });

      ack?.({
        ok: true,
        ...page,
        slowMode: settings.slowMode,
        slowModeSeconds: Math.round(THREAD_SLOW_MODE_INTERVAL_MS / 1000),
        adminOnly: settings.adminOnly,
        autoHideEnabled: settings.autoHideEnabled !== false,
      });
    } catch (err) {
      logServiceUnavailable("socket get-thread-history", err, {
        userId: socket.userId,
      });
      rejectUnavailable(socket, ack);
    }
  });

  // ── get-thread-relationships ───────────────────────────────────────────────
  // Refresh hook used after a friend request is sent/cancelled/accepted/
  // declined/expired. The client sends the ids of the rows it currently holds;
  // the server resolves the sender server-side and returns the viewer-relative
  // relationship for each. At most one ThreadMessage query and one batched
  // Friendship query per call, and no user id ever reaches the client.
  socket.on("get-thread-relationships", async ({ messageIds } = {}, ack) => {
    const respond = typeof ack === "function" ? ack : () => {};
    try {
      const state = await getThreadState(socket.userId);
      if (!state.canRead) {
        respond({ ok: false, code: "THREAD_BANNED" });
        return;
      }

      const ids = Array.isArray(messageIds)
        ? [
            ...new Set(
              messageIds
                .slice(0, 200)
                .filter(
                  (id) =>
                    typeof id === "string" && mongoose.isValidObjectId(id)
                )
            ),
          ]
        : [];

      if (ids.length === 0) {
        respond({ ok: true, relationships: {} });
        return;
      }

      const rows = await ThreadMessage.find({ _id: { $in: ids } })
        .select("sender deletedByUser deletedByAdmin autoHidden")
        .lean();

      const visible = rows.filter(
        (row) =>
          row.sender &&
          row.sender.toString() !== socket.userId?.toString() &&
          row.deletedByUser !== true &&
          row.deletedByAdmin !== true &&
          row.autoHidden !== true
      );

      const senderIds = [
        ...new Set(visible.map((row) => row.sender.toString())),
      ];
      const relationships = await loadThreadRelationships(
        socket.userId,
        senderIds
      );

      const result = {};
      for (const row of visible) {
        result[row._id.toString()] =
          relationships.get(row.sender.toString()) || {
            relationship: THREAD_RELATIONSHIP.NONE,
          };
      }

      respond({ ok: true, relationships: result });
    } catch (err) {
      logServiceUnavailable("socket get-thread-relationships", err, {
        userId: socket.userId,
      });
      respond({
        ok: false,
        code: SERVICE_UNAVAILABLE_CODE,
        message: SERVICE_UNAVAILABLE_MESSAGE,
      });
    }
  });

  socket.on(
    "send-thread-message",
    async ({ content, type, gif, replyTo } = {}, ack) => {
      try {
        const state = await getThreadState(socket.userId);
        if (!state.canRead) return rejectBanned(socket, ack);
        if (!state.canPost) return rejectMuted(socket, ack);

        // Read the switch and the sender's current admin flag from the
        // database on every send. `socket.isAdmin` is only a cached login-time
        // claim and must never authorize a post.
        const settings = await getThreadSettings();
        if (settings.adminOnly && !state.isAdmin) {
          return rejectAdminOnly(socket, ack);
        }

        if (!consumeThreadQuota(socket.userId)) {
          return rejectRateLimited(socket, ack);
        }

        const isGif = type === "gif";
        let trimmed;
        let gifField = null;

        if (isGif) {
          try {
            gifField = validateGifAttachment(gif);
          } catch (err) {
            return reject(socket, ack, err.message, "THREAD_VALIDATION");
          }
          trimmed = GIF_MESSAGE_PLACEHOLDER;
        } else {
          try {
            trimmed = validatePlaintextContent(content);
          } catch (err) {
            return reject(socket, ack, err.message, "THREAD_VALIDATION");
          }
        }

        const now = Date.now();

        // Admins are exempt from slow mode while admin-only posting is on;
        // only admins can post, and the burst limiter above still applies.
        const slowModeApplies =
          settings.slowMode && !(settings.adminOnly && state.isAdmin);

        if (slowModeApplies) {
          const previous = lastSentAt.get(socket.userId?.toString()) || 0;
          const remaining = THREAD_SLOW_MODE_INTERVAL_MS - (now - previous);
          if (previous && remaining > 0) {
            return rejectRateLimited(
              socket,
              ack,
              `Slow mode is on. Try again in ${Math.ceil(remaining / 1000)}s.`
            );
          }
        }

        const masked = maskProfanity(trimmed);
        const replyToField = await buildReplyToField(replyTo);

        const message = await ThreadMessage.create({
          sender: socket.userId,
          nickname: state.nickname || "Anonymous",
          avatarSeed: state.avatarSeed || "default",
          avatarOptions: state.avatarOptions || {},
          content: encryptMessage(masked),
          type: isGif ? "gif" : "text",
          postedInAdminOnly: settings.adminOnly === true,
          ...(gifField ? { gif: gifField } : {}),
          ...(replyToField ? { replyTo: replyToField } : {}),
        });

        lastSentAt.set(socket.userId?.toString(), now);
        await joinThreadRoom(socket);

        // `state` was read from the live User profile a moment ago. Use it so
        // every recipient sees the sender's current nickname/avatar, exactly
        // like the 1v1 chat does, rather than only the stored snapshot.
        const authorIdentity = {
          nickname: state.nickname,
          avatarSeed: state.avatarSeed,
          avatarOptions: state.avatarOptions,
        };

        await emitToThreadRoom(
          io,
          "thread-message",
          (recipient, relationships) => {
            const entry = relationships?.get(String(recipient.userId));
            return toClientThreadMessage(
              message.toObject(),
              recipient.userId,
              authorIdentity,
              null,
              {
                viewerIsAdmin: recipient.isAdmin === true,
                relationship: entry?.relationship,
                friendshipId: entry?.friendshipId,
                relationshipExpiresAt: entry?.expiresAt,
              }
            );
          },
          {
            // ONE Friendship query for the whole broadcast batch, no matter how
            // many viewers are in the room.
            prepare: (sockets) =>
              loadThreadRelationshipsByViewer(
                message.sender,
                sockets.map((socket) => socket.userId).filter(Boolean)
              ),
          }
        );

        // Best-effort push work runs off the socket path after creation and
        // broadcast. It is deliberately not awaited and never rejects into
        // this handler, so push failures cannot delay or roll back the message.
        queueThreadMessagePush(message._id, { io });
        // Live dot hint for connected users outside the room; transition-only
        // and detached from the send path just like pushes.
        queueThreadUnreadEvent(message._id, { io });

        ack?.({ ok: true, messageId: message._id, createdAt: message.createdAt });
      } catch (err) {
        logServiceUnavailable("socket send-thread-message", err, {
          userId: socket.userId,
        });
        rejectUnavailable(socket, ack);
      }
    }
  );

  // ── react-thread-message ──────────────────────────────────────────────────
  // Payload: { messageId, emoji }. emoji === null removes the reaction. The
  // stored reactor ids are never sent to clients; every recipient gets
  // [{ emoji, count, mine }] shaped for them.
  socket.on("react-thread-message", async ({ messageId, emoji } = {}, ack) => {
    const respond = typeof ack === "function" ? ack : () => {};
    const rejectReaction = (message, code = "THREAD_REACTION_FAILED") => {
      socket.emit("thread-error", { message, code });
      respond({ ok: false, code, message });
    };

    try {
      const state = await getThreadState(socket.userId);
      if (!state.canRead) {
        rejectReaction("You can't access Campus Thread right now.", "THREAD_BANNED");
        return;
      }
      if (!state.canPost) {
        rejectReaction("You're muted in Campus Thread right now.", "THREAD_MUTED");
        return;
      }

      if (
        typeof messageId !== "string" ||
        !mongoose.isValidObjectId(messageId)
      ) {
        rejectReaction("This message can't be reacted to");
        return;
      }

      if (emoji !== null && !isAllowedReaction(emoji)) {
        rejectReaction("This message can't be reacted to");
        return;
      }

      if (!consumeReactionQuota(socket.userId)) {
        rejectReaction("You're reacting too fast");
        return;
      }

      const message = await ThreadMessage.findOne({
        _id: messageId,
        deletedByUser: { $ne: true },
        deletedByAdmin: { $ne: true },
        autoHidden: { $ne: true },
      })
        .select("createdAt")
        .lean();

      if (!message || !isWithinThreadWindow(message.createdAt)) {
        rejectReaction("This message can't be reacted to");
        return;
      }

      const updated = await ThreadMessage.findOneAndUpdate(
        {
          _id: message._id,
          deletedByUser: { $ne: true },
          deletedByAdmin: { $ne: true },
          // Re-check the hold atomically: a concurrent auto-hide must win.
          autoHidden: { $ne: true },
        },
        buildReactionPipeline(
          new mongoose.Types.ObjectId(socket.userId),
          emoji
        ),
        // Mongoose 9 requires opting in to aggregation-pipeline updates.
        { returnDocument: "after", updatePipeline: true }
      );

      if (!updated) {
        rejectReaction("This message can't be reacted to");
        return;
      }

      await emitToThreadRoom(io, "thread-message-reaction", (recipient) => ({
        messageId: updated._id.toString(),
        reactions: toClientReactionSummary(updated.reactions, recipient.userId),
      }));

      respond({ ok: true });
    } catch (err) {
      logServiceUnavailable("socket react-thread-message", err, {
        userId: socket.userId,
      });
      rejectReaction(SERVICE_UNAVAILABLE_MESSAGE, SERVICE_UNAVAILABLE_CODE);
    }
  });

  socket.on("unsend-thread-message", async ({ messageId } = {}, ack) => {
    try {
      if (typeof messageId !== "string" || !mongoose.isValidObjectId(messageId)) {
        return reject(socket, ack, "Message not found.", "THREAD_NOT_FOUND");
      }

      const message = await ThreadMessage.findById(messageId).select(
        "sender deletedByUser deletedByAdmin"
      );
      if (!message || message.deletedByUser || message.deletedByAdmin) {
        return reject(socket, ack, "Message not found.", "THREAD_NOT_FOUND");
      }
      if (message.sender.toString() !== socket.userId?.toString()) {
        return reject(socket, ack, "You can only unsend your own messages.", "THREAD_FORBIDDEN");
      }

      await ThreadMessage.updateOne(
        {
          _id: messageId,
          sender: socket.userId,
          deletedByUser: { $ne: true },
          deletedByAdmin: { $ne: true },
        },
        {
          $set: {
            deletedByUser: true,
            deletedAt: new Date(),
            deletedBy: socket.userId,
          },
        }
      );

      await emitToThreadRoom(io, "thread-message-unsent", () => ({
        messageId,
      }));

      ack?.({ ok: true });
    } catch (err) {
      logServiceUnavailable("socket unsend-thread-message", err, {
        userId: socket.userId,
      });
      rejectUnavailable(socket, ack);
    }
  });
};

/** Exported for cleanup tests / future maintenance tooling. */
export const THREAD_WINDOW_MS = THREAD_RETENTION_MS;

export default registerThreadHandlers;
