import SessionRsvp from "../models/SessionRsvp.js";
import { now } from "../services/pushPause.js";
import { getUpcomingSession } from "../utils/sessionTime.js";
import { sendError } from "../utils/response.js";

/**
 * Nightly RSVP API.
 *
 * Responses only ever contain aggregate data: a date key, timestamps, a count
 * and the caller's own boolean. No user id, email or nickname is ever returned.
 */

const isDuplicateKey = (err) =>
  err?.code === 11000 || err?.codeName === "DuplicateKey";

/**
 * Builds the status payload for one caller.
 * `at` is the same instant used to pick the session, so sessionDate and the
 * timestamps can never disagree within one response.
 */
const buildStatus = async (userId, at) => {
  const upcoming = getUpcomingSession(at);

  const [rsvpCount, mine] = await Promise.all([
    SessionRsvp.countDocuments({ sessionDate: upcoming.sessionDate }),
    SessionRsvp.exists({ user: userId, sessionDate: upcoming.sessionDate }),
  ]);

  return {
    sessionDate: upcoming.sessionDate,
    // IST date of `serverNow`. Lets the client tell "tonight, later" apart from
    // "tonight's session already happened" without trusting the device zone.
    serverDate: upcoming.serverDate,
    sessionStartsAt: upcoming.sessionStartsAt,
    sessionEndsAt: upcoming.sessionEndsAt,
    serverNow: upcoming.serverNow,
    rsvpCount,
    iRsvped: Boolean(mine),
  };
};

/**
 * GET /api/rsvp/status
 * Returns the upcoming session plus the aggregate RSVP count and the caller's
 * own RSVP flag.
 */
export const handleGetRsvpStatus = async (req, res) => {
  try {
    const payload = await buildStatus(req.user.userId, now());
    res.set("Cache-Control", "no-store");
    return res.status(200).json(payload);
  } catch (err) {
    console.error("[RSVP] status failed:", err?.message || "unknown error");
    return sendError(res, "Failed to load RSVP status", 500);
  }
};

/**
 * POST /api/rsvp
 * Creates the caller's RSVP for the upcoming session. Idempotent: a repeated
 * tap, a concurrent request or a retry after a timeout all yield the same
 * state. Returns the refreshed status so the UI updates in one round trip.
 */
export const handleCreateRsvp = async (req, res) => {
  try {
    const at = now();
    const { sessionDate } = getUpcomingSession(at);

    try {
      await SessionRsvp.updateOne(
        { user: req.user.userId, sessionDate },
        { $setOnInsert: { createdAt: at } },
        { upsert: true }
      );
    } catch (err) {
      // Two concurrent taps: one insert wins, the loser already has its RSVP.
      if (!isDuplicateKey(err)) throw err;
    }

    const payload = await buildStatus(req.user.userId, at);
    res.set("Cache-Control", "no-store");
    return res.status(200).json(payload);
  } catch (err) {
    console.error("[RSVP] create failed:", err?.message || "unknown error");
    return sendError(res, "Failed to save RSVP", 500);
  }
};

/**
 * DELETE /api/rsvp
 * Removes the caller's RSVP for the upcoming session. Idempotent.
 */
export const handleDeleteRsvp = async (req, res) => {
  try {
    const at = now();
    const { sessionDate } = getUpcomingSession(at);

    await SessionRsvp.deleteOne({ user: req.user.userId, sessionDate });

    const payload = await buildStatus(req.user.userId, at);
    res.set("Cache-Control", "no-store");
    return res.status(200).json(payload);
  } catch (err) {
    console.error("[RSVP] delete failed:", err?.message || "unknown error");
    return sendError(res, "Failed to cancel RSVP", 500);
  }
};

export default {
  handleGetRsvpStatus,
  handleCreateRsvp,
  handleDeleteRsvp,
};
