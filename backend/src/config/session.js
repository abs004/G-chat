/**
 * Nightly "I'll be there" RSVP session constants.
 *
 * The session always runs on the Asia/Kolkata wall clock, independent of the
 * server's own timezone. Keeping the numbers here means the API, the reminder
 * job and the frontend copy cannot drift apart.
 */

/** Session start hour (24h) in TIMEZONE. */
export const SESSION_HOUR = 20; // 8 PM IST

/** Session end hour (24h) in TIMEZONE. RSVPs after this belong to tomorrow. */
export const SESSION_END_HOUR = 22;

/** How long before SESSION_HOUR the RSVP reminder is due. */
export const REMINDER_MINUTES_BEFORE = 10;

/** IANA timezone used for every session date/time calculation. */
export const TIMEZONE = "Asia/Kolkata";

/** RSVP rows older than this many days are purged by the cleanup sweep. */
export const RSVP_RETENTION_DAYS = 7;

/**
 * Smallest RSVP count that unlocks the count-aware prime-time copy.
 * Below this the broadcast keeps the generic invitation text.
 */
export const RSVP_PUSH_MIN_COUNT = 3;

export default {
  SESSION_HOUR,
  SESSION_END_HOUR,
  REMINDER_MINUTES_BEFORE,
  TIMEZONE,
  RSVP_RETENTION_DAYS,
  RSVP_PUSH_MIN_COUNT,
};
