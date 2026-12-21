import mongoose from "mongoose";
import Message from "../models/Message.js";
import { encryptMessage } from "../utils/crypto.js";
import { maskProfanity } from "../utils/profanity.js";
import { validatePlaintextContent } from "../utils/messageValidation.js";
import { validateGifAttachment } from "../utils/gifValidation.js";
import { GIF_MESSAGE_PLACEHOLDER } from "../config/gifs.js";
import {
  isAllowedReaction,
  toClientReactions,
} from "../config/reactions.js";
import { buildReactionPipeline } from "../utils/reactionPipeline.js";
import { emitToUser } from "./presence.js";
import {
  assertConversationParticipant,
  ConversationAccessError,
  CONVERSATION_NOT_FOUND_MESSAGE,
} from "../services/conversationAccessService.js";
import {
  logServiceUnavailable,
  socketServiceUnavailablePayload,
} from "../utils/serviceUnavailable.js";

// Access denials are logged with only the user id and event name (never
// conversation ids, message ids, or contents) so logs never leak data.
const warnAccessDenied = (socket, event) => {
  console.warn(`[Socket] ${event} denied for user ${socket.userId}`);
};

// Shared send-message rate limit (applies to text and gif messages alike).
// In-memory and best-effort: it resets on restart, which is fine for a spam
// guard. Map<userId, timestamps[]>.
const MESSAGE_RATE_WINDOW_MS = 10 * 1000;
const MAX_MESSAGES_PER_WINDOW = 30;
const messageLog = new Map();

const consumeMessageQuota = (userId) => {
  const now = Date.now();
  const recent = (messageLog.get(userId) || []).filter(
    (timestamp) => now - timestamp < MESSAGE_RATE_WINDOW_MS
  );

  if (recent.length >= MAX_MESSAGES_PER_WINDOW) {
    messageLog.set(userId, recent);
    return false;
  }

  recent.push(now);
  messageLog.set(userId, recent);
  return true;
};

// ── Reaction rate limit ──────────────────────────────────────────────────────
// Separate from the message quota: reacting should not consume the budget for
// sending messages, and vice versa.
const REACTION_RATE_WINDOW_MS = 10 * 1000;
const MAX_REACTIONS_PER_WINDOW = 20;
const reactionLog = new Map();

const consumeReactionQuota = (userId) => {
  const now = Date.now();
  const recent = (reactionLog.get(userId) || []).filter(
    (timestamp) => now - timestamp < REACTION_RATE_WINDOW_MS
  );

  if (recent.length >= MAX_REACTIONS_PER_WINDOW) {
    reactionLog.set(userId, recent);
    return false;
  }

  recent.push(now);
  reactionLog.set(userId, recent);
  return true;
};

const REACTION_ERROR_MESSAGE = "This message can't be reacted to";

const rejectReaction = (socket, message = REACTION_ERROR_MESSAGE) => {
  socket.emit("message-error", { message });
};

/**
 * Registers the send-message socket event handler for a connected socket.
 *
 * @param {import('socket.io').Socket} socket
 * @param {import('socket.io').Server} io
 */
const registerMessageHandlers = (socket, io) => {
  const emitTypingToOtherParticipants = async (conversation, eventName) => {
    const senderId = socket.userId?.toString();
    for (const participant of conversation.participants) {
      const participantId = participant.toString();
      if (participantId === senderId) continue;
      emitToUser(participantId, eventName);
    }
  };

  socket.on("typing", async ({ conversationId } = {}) => {
    if (!conversationId) return;
    try {
      const conversation = await assertConversationParticipant(
        socket.userId,
        conversationId,
        { requireActive: true }
      );
      await emitTypingToOtherParticipants(conversation, "typing");
    } catch (err) {
      if (err instanceof ConversationAccessError) {
        warnAccessDenied(socket, "typing");
        return;
      }
      logServiceUnavailable("socket typing", err, { userId: socket.userId });
    }
  });

  socket.on("stop-typing", async ({ conversationId } = {}) => {
    if (!conversationId) return;
    try {
      const conversation = await assertConversationParticipant(
        socket.userId,
        conversationId,
        { requireActive: true }
      );
      await emitTypingToOtherParticipants(conversation, "stop-typing");
    } catch (err) {
      if (err instanceof ConversationAccessError) {
        warnAccessDenied(socket, "stop-typing");
        return;
      }
      logServiceUnavailable("socket stop-typing", err, {
        userId: socket.userId,
      });
    }
  });

  socket.on("send-message", async ({ conversationId, content, replyTo, type, gif } = {}) => {
    if (!conversationId) return;

    // Shared limit for text and gif messages. Checked before any parsing or
    // database work so GIF spam cannot bypass it.
    if (!consumeMessageQuota(socket.userId)) {
      socket.emit("message-error", { message: "You're sending messages too fast" });
      return;
    }

    // Only a participant of an active conversation may send. Missing,
    // inactive, and unauthorized conversations produce the same generic error.
    try {
      await assertConversationParticipant(socket.userId, conversationId, {
        requireActive: true,
      });
    } catch (err) {
      if (err instanceof ConversationAccessError) {
        warnAccessDenied(socket, "send-message");
        socket.emit("message-error", {
          message: CONVERSATION_NOT_FOUND_MESSAGE,
        });
        return;
      }
      // Participant lookup itself failed (database outage): fail closed with
      // a retryable service error instead of a generic validation failure.
      logServiceUnavailable("socket send-message participant check", err, {
        userId: socket.userId,
      });
      socket.emit("message-error", socketServiceUnavailablePayload());
      return;
    }

    const isGif = type === "gif";

    // 1-3. Strip MongoDB operator keys, trim, and reject empty/oversized
    //      content. The 1000-character limit applies to the plaintext *before*
    //      encryption, so encryption overhead can never reject a valid message.
    //      GIF messages take the attachment path instead, since they carry no
    //      user-typed text.
    let trimmed;
    let gifField = null;
    if (isGif) {
      try {
        gifField = validateGifAttachment(gif);
      } catch (err) {
        socket.emit("message-error", { message: err.message });
        return;
      }
      trimmed = GIF_MESSAGE_PLACEHOLDER;
    } else {
      try {
        trimmed = validatePlaintextContent(content);
      } catch (err) {
        socket.emit("message-error", { message: err.message });
        return;
      }
    }

    // 4. Mask profanity. The masked text is what gets encrypted, persisted and
    //    broadcast, so history/report reads can never reveal the original.
    const maskedContent = maskProfanity(trimmed);

    // 5. Validate and sanitize optional replyTo.
    let replyToField = null;
    if (replyTo && typeof replyTo === "object" && replyTo.messageId) {
      const replyContent = typeof replyTo.content === "string"
        ? replyTo.content.slice(0, 200)
        : null;
      replyToField = {
        messageId:   replyTo.messageId,
        content:     replyContent ? maskProfanity(replyContent) : null,
        senderIsYou: typeof replyTo.senderIsYou === "boolean" ? replyTo.senderIsYou : null,
      };
    }

    try {
      const message = new Message({
        sender:       socket.userId,
        conversation: conversationId,
        content:      encryptMessage(maskedContent),
        type:         isGif ? "gif" : "text",
        ...(gifField ? { gif: gifField } : {}),
        ...(replyToField ? { replyTo: { ...replyToField, content: replyToField.content ? encryptMessage(replyToField.content) : null } } : {}),
      });

      await message.save();

      const broadcastMsg = message.toObject();
      broadcastMsg.content = maskedContent;
      // Reactions are per-viewer ({ emoji, mine }); a new message starts with
      // none and must never expose the stored user ids.
      broadcastMsg.reactions = [];
      if (broadcastMsg.replyTo && broadcastMsg.replyTo.content) {
        broadcastMsg.replyTo.content = replyToField.content;
      }

      // Broadcast the saved message (with _id, createdAt, and replyTo) to the entire room
      io.to(conversationId).emit("receive-message", broadcastMsg);
    } catch (err) {
      logServiceUnavailable("socket send-message save", err, {
        userId: socket.userId,
      });
      // Notify sender of the failure so the UI can display a retryable state.
      socket.emit("message-error", socketServiceUnavailablePayload());
    }
  });

  // ── react-message ─────────────────────────────────────────────────────────
  // Payload: { messageId, emoji }. emoji === null removes the user's reaction.
  // Each user has at most one reaction per message; sending the same emoji
  // again toggles it off, a different emoji replaces it.
  socket.on("react-message", async ({ messageId, emoji } = {}) => {
    try {
      if (
        typeof messageId !== "string" ||
        !mongoose.isValidObjectId(messageId)
      ) {
        return rejectReaction(socket);
      }

      // null is the explicit "remove" signal; everything else must be an exact
      // member of the allowlist.
      if (emoji !== null && !isAllowedReaction(emoji)) {
        return rejectReaction(socket);
      }

      if (!consumeReactionQuota(socket.userId)) {
        return rejectReaction(socket, "You're reacting too fast");
      }

      const message = await Message.findOne({
        _id: messageId,
        deletedByUser: { $ne: true },
      })
        .select("conversation type")
        .lean();

      // A deleted (unsent) message, a game card or any other non-message id
      // simply doesn't resolve here.
      if (!message) return rejectReaction(socket);

      // System messages and anything else that isn't a real chat message are
      // not reactable.
      if (message.type !== "text" && message.type !== "gif") {
        return rejectReaction(socket);
      }

      let conversation;
      try {
        conversation = await assertConversationParticipant(
          socket.userId,
          message.conversation,
          { requireActive: true }
        );
      } catch (err) {
        if (err instanceof ConversationAccessError) {
          warnAccessDenied(socket, "react-message");
          return rejectReaction(socket);
        }
        throw err;
      }

      const senderId = socket.userId?.toString();
      const participantIds = conversation.participants.map((id) =>
        id.toString()
      );

      // The message must belong to the conversation this socket is currently
      // in, not just any conversation the sender happens to be part of.
      if (
        socket.rooms &&
        typeof socket.rooms.has === "function" &&
        !socket.rooms.has(message.conversation.toString())
      ) {
        return rejectReaction(socket);
      }

      const updated = await Message.findOneAndUpdate(
        { _id: message._id },
        buildReactionPipeline(
          new mongoose.Types.ObjectId(senderId),
          emoji
        ),
        // Mongoose 9 requires opting in to aggregation-pipeline updates.
        { returnDocument: "after", updatePipeline: true }
      );

      if (!updated) return rejectReaction(socket);

      // Send each participant their own view. This is equivalent to a room
      // broadcast, but lets `mine` differ per recipient without exposing the
      // reaction's user id.
      for (const participantId of participantIds) {
        emitToUser(participantId, "message-reaction", {
          messageId: updated._id.toString(),
          reactions: toClientReactions(updated.reactions, participantId),
        });
      }
    } catch (err) {
      logServiceUnavailable("socket react-message", err, {
        userId: socket.userId,
      });
      socket.emit("message-error", socketServiceUnavailablePayload());
    }
  });

  socket.on("unsend-message", async ({ messageId, conversationId } = {}) => {
    if (!messageId || !conversationId) return;

    try {
      // A participant may unsend after the conversation ends, but a
      // non-participant or unknown conversation is always rejected.
      await assertConversationParticipant(socket.userId, conversationId, {
        requireActive: false,
      });

      const message = await Message.findById(messageId);
      if (!message) return;

      if (message.sender.toString() !== socket.userId) return;
      if (message.conversation.toString() !== conversationId.toString()) return;

      // Soft delete: keep the row for admin moderation, but hide it from users.
      // Repeating the sender/conversation checks in the filter keeps this safe
      // even if the document changed between the read above and this write.
      await Message.updateOne(
        {
          _id: messageId,
          sender: socket.userId,
          conversation: conversationId,
          deletedByUser: { $ne: true },
        },
        {
          $set: {
            deletedByUser: true,
            deletedAt: new Date(),
            deletedBy: socket.userId,
          },
        }
      );
      io.to(conversationId).emit("message-unsent", { messageId });
    } catch (err) {
      if (err instanceof ConversationAccessError) {
        warnAccessDenied(socket, "unsend-message");
        return;
      }
      logServiceUnavailable("socket unsend-message", err, {
        userId: socket.userId,
      });
      socket.emit("message-error", socketServiceUnavailablePayload());
    }
  });
};

export default registerMessageHandlers;
