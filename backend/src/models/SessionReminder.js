import mongoose from "mongoose";

/**
 * Per-session bookkeeping for the 10-minute RSVP reminder.
 *
 * One document per sessionDate. The first process to set reminderSentAt claims
 * the send; every later tick, restart or parallel instance sees a non-null
 * value and does nothing. A unique index on sessionDate is what makes the
 * claim atomic even when two instances race on the upsert.
 */
const sessionReminderSchema = new mongoose.Schema(
  {
    // YYYY-MM-DD in Asia/Kolkata.
    sessionDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    // Null until the reminder is claimed. Set exactly once, atomically.
    reminderSentAt: {
      type: Date,
      default: null,
    },
    // Filled in after a send so operators can audit the run. Never identities.
    recipientCount: {
      type: Number,
      default: 0,
    },
    sentCount: {
      type: Number,
      default: 0,
    },
    failedCount: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

sessionReminderSchema.index(
  { sessionDate: 1 },
  { unique: true, name: "sessionReminder_sessionDate_unique" }
);

const SessionReminder = mongoose.model("SessionReminder", sessionReminderSchema);

export default SessionReminder;
