import Message from "../models/Message.js";
import { encryptMessage } from "../utils/crypto.js";
import { maskProfanity } from "../utils/nicknameProfanity.js";
import { validatePlaintextContent } from "../utils/messageValidation.js";
import { validateGifAttachment } from "../utils/gifValidation.js";
import { GIF_MESSAGE_PLACEHOLDER } from "../config/gifs.js";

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

/**
 * Registers the send-message socket event handler for a connected socket.
 *
 * @param {import('socket.io').Socket} socket
 * @param {import('socket.io').Server} io
 */
const registerMessageHandlers = (socket, io) => {
  socket.on("typing", ({ conversationId } = {}) => {
    if (!conversationId) return;
    socket.to(conversationId).emit("typing");
  });

  socket.on("stop-typing", ({ conversationId } = {}) => {
    if (!conversationId) return;
    socket.to(conversationId).emit("stop-typing");
  });

  socket.on("send-message", async ({ conversationId, content, replyTo, type, gif } = {}) => {
    if (!conversationId) return;

    // Shared limit for text and gif messages. Checked before any parsing or
    // database work so GIF spam cannot bypass it.
    if (!consumeMessageQuota(socket.userId)) {
      socket.emit("message-error", { message: "You're sending messages too fast" });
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
      if (broadcastMsg.replyTo && broadcastMsg.replyTo.content) {
        broadcastMsg.replyTo.content = replyToField.content;
      }

      // Broadcast the saved message (with _id, createdAt, and replyTo) to the entire room
      io.to(conversationId).emit("receive-message", broadcastMsg);
    } catch (err) {
      console.error("[Socket] send-message error:", err.message);
      // Notify sender of the failure so the UI can display an error state
      socket.emit("message-error", { message: "Failed to send message" });
    }
  });

  socket.on("unsend-message", async ({ messageId, conversationId } = {}) => {
    if (!messageId || !conversationId) return;

    try {
      const message = await Message.findById(messageId);
      if (!message) return;

      if (message.sender.toString() !== socket.userId) return;
      if (message.conversation.toString() !== conversationId) return;

      await Message.findByIdAndDelete(messageId);
      io.to(conversationId).emit("message-unsent", { messageId });
    } catch (err) {
      console.error("[Socket] unsend-message error:", err.message);
    }
  });
};

export default registerMessageHandlers;
