import mongoose from "mongoose";

/**
 * Singleton settings document for the public Campus Thread.
 *
 * A dedicated collection avoids changing any existing model and makes the
 * admin slow-mode and admin-only posting toggles durable, shared settings.
 * Reads default both flags to `false` when the document has not been created
 * yet.
 */
const threadSettingsSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "global",
    },
    slowMode: {
      type: Boolean,
      default: false,
    },
    // When true, only admins may create new thread messages (text, GIF, reply).
    // Reading, reacting, unsending, reporting and friend requests stay allowed.
    adminOnly: {
      type: Boolean,
      default: false,
    },
    // When true, a thread message is hidden pending review once enough
    // distinct accounts report it. Disabling this leaves already-hidden
    // messages hidden until a moderator acts on them.
    autoHideEnabled: {
      type: Boolean,
      default: true,
    },
    // Audit snapshot for the most recent settings change. `updatedAt` comes
    // from the schema timestamps below; the name is stored so the dashboard can
    // show who changed the setting without an extra lookup.
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    updatedByName: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);

const ThreadSettings = mongoose.model("ThreadSettings", threadSettingsSchema);

export default ThreadSettings;
