import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Report schema — records a user's report against another user
 * for content from a specific conversation.
 *
 * status lifecycle: pending → reviewed | dismissed
 */
const reportSchema = new Schema({
  reporter: {
    type: Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  reported: {
    type: Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  // Exactly one of conversationId / threadMessageId is present:
  //   - 1v1 reports reference the conversation;
  //   - Campus Thread reports reference the reported message and derive the
  //     reported account server-side (never trusted from the client).
  conversationId: {
    type: Schema.Types.ObjectId,
    ref: "Conversation",
    required: function () {
      return !this.threadMessageId;
    },
  },
  threadMessageId: {
    type: Schema.Types.ObjectId,
    ref: "ThreadMessage",
    default: null,
  },
  reason: {
    type: String,
    enum: ["harassment", "impersonation", "spam", "inappropriate", "other"],
    required: true,
  },
  description: {
    type: String,
    maxlength: 500,
  },
  // Snapshot of GIF URLs from the reported conversation, captured when the
  // report is filed so the evidence survives even if messages are later
  // cleaned up. Includes the static poster and animated renditions as well as
  // the original GIF URL.
  gifUrls: {
    type: [String],
    default: [],
  },
  // Structured copy of the same evidence. Kept alongside `gifUrls` so admin
  // previews can render the exact animated rendition (and reserve the stored
  // aspect ratio) without re-reading a message that may have been purged.
  gifSnapshots: {
    type: [
      new Schema(
        {
          url: { type: String, required: true },
          previewUrl: { type: String, default: null },
          animatedUrl: { type: String, default: null },
          animatedPreviewUrl: { type: String, default: null },
          width: { type: Number, default: null },
          height: { type: Number, default: null },
          provider: { type: String, default: null },
        },
        { _id: false }
      ),
    ],
    default: [],
  },
  status: {
    type: String,
    enum: ["pending", "reviewed", "dismissed"],
    default: "pending",
  },
  // Records a moderation action taken directly from a report, so the dashboard
  // can show the report was acted on even before its status is updated. Thread
  // reports currently use this when the reported message is removed.
  actionTaken: {
    type: String,
    enum: ["thread_message_removed", "thread_auto_hide_dismissed"],
    default: null,
  },
  actionTakenAt: {
    type: Date,
    default: null,
  },
  actionTakenBy: {
    type: Schema.Types.ObjectId,
    ref: "User",
    default: null,
  },
  actionTakenReason: {
    type: String,
    trim: true,
    maxlength: 200,
    default: null,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

// Efficient lookups for the admin dashboard
reportSchema.index({ reported: 1, status: 1 });
reportSchema.index({ conversationId: 1 });
// Used by the thread purge to protect messages with pending reports.
reportSchema.index({ threadMessageId: 1, status: 1 });
// One batched lookup per history page: does THIS viewer already have a report
// on each message? The compound order matches that query exactly.
reportSchema.index({ reporter: 1, threadMessageId: 1 });

const Report = mongoose.model("Report", reportSchema);

export default Report;
