import mongoose from "mongoose";
import { prepareMessageContent } from "../utils/messageValidation.js";

const messageSchema = new mongoose.Schema(
  {
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    conversation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Conversation",
      required: true,
    },
    content: {
      type: String,
      required: true,
      trim: true,
    },
    type: {
      type: String,
      enum: ["text", "gif"],
      default: "text",
    },
    // Present only when type === "gif". URLs are validated against the Klipy
    // media host allowlist in the socket send-message handler.
    gif: {
      url: { type: String },
      previewUrl: { type: String },
      width: { type: Number },
      height: { type: Number },
      provider: { type: String },
    },
    replyTo: {
      messageId: { type: mongoose.Schema.Types.ObjectId, ref: "Message", default: null },
      content:   { type: String, default: null },
      senderIsYou: { type: Boolean, default: null },
      _id: false,
    },
    // One entry per user who reacted. The socket handler enforces at most one
    // reaction per user, so this array is at most two entries long.
    reactions: {
      type: [
        {
          user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
          },
          emoji: {
            type: String,
            required: true,
          },
          _id: false,
        },
      ],
      default: [],
    },
  },
  { timestamps: true }
);

// Index for efficient history retrieval ordered by time
messageSchema.index({ conversation: 1, createdAt: 1 });

/**
 * Pre-save hook — second layer of defense.
 * Sanitizes MongoDB operator keys and enforces the plaintext length limit even
 * if the socket handler is bypassed (e.g. direct service calls, future REST
 * routes). Encrypted payloads were already size-checked before encryption, so
 * they are not re-measured here (ciphertext is longer than its plaintext).
 */
messageSchema.pre("save", async function () {
  this.content = prepareMessageContent(this.content);
});

const Message = mongoose.model("Message", messageSchema);

export default Message;
