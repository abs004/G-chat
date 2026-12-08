import mongoose from "mongoose";

/**
 * Singleton settings document for the public Campus Thread.
 *
 * A dedicated collection avoids changing any existing model and makes the
 * admin slow-mode toggle a durable, shared setting. Reads default to
 * `slowMode: false` when the document has not been created yet.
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
  },
  { timestamps: true }
);

const ThreadSettings = mongoose.model("ThreadSettings", threadSettingsSchema);

export default ThreadSettings;
