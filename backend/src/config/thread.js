/**
 * Campus Thread timing and protection constants.
 *
 * Kept in one place so the model's pending-expiry hook, the socket handlers
 * and the cleanup jobs cannot drift apart.
 */

// Throttle normal Campus Thread message pushes. Stored durably per recipient
// subscription as `lastThreadPushAt` so restarts cannot double-send.
export const THREAD_PUSH_COOLDOWN = 30 * 60 * 1000;

// Admin-only announcements bypass the normal cooldown but keep their own
// shorter one (stored as `lastThreadAnnouncementPushAt`).
export const THREAD_PUSH_ANNOUNCEMENT_COOLDOWN = 5 * 60 * 1000;

// Quiet hours in IST, formatted HH:MM. Equal start/end disables them. Messages
// sent during quiet hours are skipped, never deferred.
export const THREAD_PUSH_QUIET_START = "23:00";
export const THREAD_PUSH_QUIET_END = "07:00";

export const THREAD_RETENTION_MS = 72 * 60 * 60 * 1000;

// Thread-originated friend requests stay pending for the same 72-hour window
// as the public thread itself. 1v1 requests keep their 10-minute TTL.
export const THREAD_FRIEND_REQUEST_TTL_MS = 72 * 60 * 60 * 1000;

// Separate caps for the thread surface (1v1 friend-request caps are unchanged).
export const THREAD_REQUEST_DAILY_LIMIT = 5;
export const THREAD_PENDING_REQUEST_LIMIT = 5;

// A Campus Thread message is auto-hidden for review once this many DISTINCT
// accounts have reported it. The author is never counted, and repeat reports
// from the same account only count once.
export const THREAD_AUTO_HIDE_REPORTERS = 3;

// Thread friend-request decline strikes. A single decline is only a warning:
// the sender may ask again. A second decline inside the strike window blocks
// that sender from asking that recipient again for five days.
export const THREAD_DECLINE_STRIKES_BEFORE_BLOCK = 2;
export const THREAD_DECLINE_BLOCK_MS = 5 * 24 * 60 * 60 * 1000;
// How long a first decline still counts toward the second. After this window
// the strike count resets to 1.
export const THREAD_DECLINE_STRIKE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export default {
  THREAD_PUSH_COOLDOWN,
  THREAD_PUSH_ANNOUNCEMENT_COOLDOWN,
  THREAD_PUSH_QUIET_START,
  THREAD_PUSH_QUIET_END,
  THREAD_RETENTION_MS,
  THREAD_FRIEND_REQUEST_TTL_MS,
  THREAD_REQUEST_DAILY_LIMIT,
  THREAD_PENDING_REQUEST_LIMIT,
  THREAD_DECLINE_STRIKES_BEFORE_BLOCK,
  THREAD_DECLINE_BLOCK_MS,
  THREAD_DECLINE_STRIKE_WINDOW_MS,
};
