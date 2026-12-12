import mongoose from "mongoose";

/**
 * Singleton document for app-wide settings that must survive restarts.
 *
 * Maintenance mode lives here instead of a build-time Vite variable so an
 * admin can turn it on or off from the dashboard without a redeploy.
 *
 * Missing documents default to maintenance OFF. The public status endpoint
 * only exposes the message and ETA, never the audit fields below.
 */
const appSettingsSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "global",
    },
    maintenanceEnabled: {
      type: Boolean,
      default: false,
    },
    // Short public text shown on the maintenance page. Sanitized and capped
    // by the admin controller before it is stored.
    maintenanceMessage: {
      type: String,
      default: "",
      maxlength: 300,
    },
    maintenanceEta: {
      type: Date,
      default: null,
    },
    // Audit snapshot for the most recent maintenance change.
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

const AppSettings = mongoose.model("AppSettings", appSettingsSchema);

export default AppSettings;
