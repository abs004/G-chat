import sanitize from "mongo-sanitize";
import Message from "../models/Message.js";
import { encryptMessage } from "../utils/crypto.js";
import { maskProfanity } from "../utils/nicknameProfanity.js";

const MAX_CONTENT_LENGTH = 500;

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

  socket.on("send-message", async ({ conversationId, content, replyTo } = {}) => {
    if (!conversationId) return;

    // 1. Strip any MongoDB operator keys (e.g. $where, $gt) from the payload.
    const sanitized = sanitize(content);

    // 2. Trim surrounding whitespace.
    const trimmed = typeof sanitized === "string" ? sanitized.trim() : "";

    // 3. Reject empty content after sanitization + trim.
    if (!trimmed) {
      socket.emit("message-error", { message: "Message cannot be empty" });
      return;
    }

    // 4. Enforce maximum message length (on the original text, as before).
    if (trimmed.length > MAX_CONTENT_LENGTH) {
      socket.emit("message-error", { message: "Message too long" });
      return;
    }

    // 5. Mask profanity. The masked text is what gets encrypted, persisted and
    //    broadcast, so history/report reads can never reveal the original.
    const maskedContent = maskProfanity(trimmed);

    // 6. Validate and sanitize optional replyTo.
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
