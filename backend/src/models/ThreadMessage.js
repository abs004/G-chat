import mongoose from "mongoose";
import { prepareMessageContent } from "../utils/messageValidation.js";

/**
 * ThreadMessage — one message in the public "Campus Thread".
 *
 * This is deliberately a separate collection from Message so that:
 *   - thread history/purge queries can never touch 1v1 conversation history;
 *   - the 1v1 Message schema's required `conversation` field stays unchanged;
 *   - moderation/cleanup rules for the two surfaces remain independent.
 *
 * `sender` is stored server-side so moderation can resolve the real account,
 * but it is NEVER included in any client-facing payload. Clients receive the
 * nickname/avatar snapshot stored with the message instead.
 */
const threadMessageSchema = new mongoose.Schema(
  {
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // Public identity snapshots taken when the message was posted. Keeping them
    // on the row means old messages keep their original display name/avatar
    // even after the sender later changes their profile.
    nickname: {
      type: String,
      trim: true,
      maxlength: 20,
      default: "Anonymous",
    },
    avatarSeed: {
      type: String,
      default: "default",
    },
    avatarOptions: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    // AES-256-GCM payload produced by utils/crypto.js, exactly like 1v1
    // messages. GIF rows store the placeholder text plus the validated
    // attachment below.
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
    // True when this message was created while the thread was in admin-only
    // posting mode. Clients use it to render the "Admin" badge for everyone.
    postedInAdminOnly: {
      type: Boolean,
      default: false,
    },
    // Present only when type === "gif". URLs are validated against the Klipy
    // media host allowlist in the thread send handler.
    gif: {
      url: { type: String },
      previewUrl: { type: String },
      // Optional additive renditions. Old rows predate these fields and keep
      // rendering from `url` / `previewUrl`.
      animatedUrl: { type: String },
      animatedPreviewUrl: { type: String },
      width: { type: Number },
      height: { type: Number },
      provider: { type: String },
    },
    // Optional reply quote. `content` is encrypted like the main body. The
    // nickname snapshot lets a public thread show who wrote the quoted message
    // without ever exposing an account id. `sender` is server-only and used to
    // compute the viewer-relative "You" label at delivery time.
    replyTo: {
      messageId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "ThreadMessage",
        default: null,
      },
      sender: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
      content: { type: String, default: null },
      type: { type: String, default: "text" },
      senderIsYou: { type: Boolean, default: null },
      nickname: { type: String, default: null },
      _id: false,
    },
    // One entry per user who reacted. Stored server-side with the reactor id,
    // but every client payload is reduced to [{ emoji, mine }].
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
    // ── User soft delete (unsend) ───────────────────────────────────────────
    // Hidden from every user-facing query, retained for admin moderation.
    deletedByUser: {
      type: Boolean,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    // ── Automatic review hold ───────────────────────────────────────────────
    // Set when enough distinct accounts report this message. Non-admin viewers
    // receive a neutral "Hidden pending review" placeholder; admins keep the
    // original body plus the reporter count for moderation.
    autoHidden: {
      type: Boolean,
      default: false,
    },
    autoHiddenAt: {
      type: Date,
      default: null,
    },
    // A moderator can restore an auto-hidden message. Dismissed messages must
    // not be hidden again automatically, even if more reports arrive.
    autoHideDismissed: {
      type: Boolean,
      default: false,
    },
    // ── Moderator removal ───────────────────────────────────────────────────
    // Kept separate from user unsend so the admin dashboard can tell who
    // removed the message. Users see a neutral placeholder; admins keep the
    // original body plus removal metadata.
    deletedByAdmin: {
      type: Boolean,
      default: false,
    },
    deletedByAdminAt: {
      type: Date,
      default: null,
    },
    deletedByAdminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    // Optional moderator-supplied reason. Admins can see it in the thread and
    // in report context; it is never sent to regular users.
    deletedByAdminReason: {
      type: String,
      trim: true,
      maxlength: 200,
      default: null,
    },
  },
  { timestamps: true }
);

// Primary history window query (last 72h, newest first) and the purge scan.
threadMessageSchema.index({ createdAt: 1 });

// Supports the 72h purge scan for soft-deleted evidence if ever needed.
threadMessageSchema.index({ deletedByUser: 1, deletedAt: 1 });

// Second layer of defence: sanitize operator keys and enforce the plaintext
// length limit even if a future REST route bypasses the socket handler.
threadMessageSchema.pre("save", async function () {
  this.content = prepareMessageContent(this.content);
});

const ThreadMessage = mongoose.model("ThreadMessage", threadMessageSchema);

export default ThreadMessage;
