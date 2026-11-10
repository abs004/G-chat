import mongoose from "mongoose";

/**
 * One nightly "I'll be there" RSVP per user per session.
 *
 * sessionDate is a YYYY-MM-DD calendar key in Asia/Kolkata (never the server's
 * local timezone). Records are purged by a cleanup sweep once they are older
 * than RSVP_RETENTION_DAYS, so no unbounded growth is possible.
 */
const sessionRsvpSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  // YYYY-MM-DD in Asia/Kolkata.
  sessionDate: {
    type: String,
    required: true,
    match: /^\d{4}-\d{2}-\d{2}$/,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

// The unique pair is what makes POST /api/rsvp idempotent: a duplicate tap can
// at worst hit a duplicate-key error, which the controller treats as success.
sessionRsvpSchema.index(
  { user: 1, sessionDate: 1 },
  { unique: true, name: "sessionRsvp_user_session_unique" }
);

// Counting an upcoming session's RSVPs, and the retention sweep, both scan by
// sessionDate alone.
sessionRsvpSchema.index({ sessionDate: 1 }, { name: "sessionRsvp_sessionDate" });

const SessionRsvp = mongoose.model("SessionRsvp", sessionRsvpSchema);

export default SessionRsvp;
