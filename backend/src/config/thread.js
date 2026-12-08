/**
 * Campus Thread timing and protection constants.
 *
 * Kept in one place so the model's pending-expiry hook, the socket handlers
 * and the cleanup jobs cannot drift apart.
 */
export const THREAD_RETENTION_MS = 72 * 60 * 60 * 1000;

// Thread-originated friend requests stay pending for the same 72-hour window
// as the public thread itself. 1v1 requests keep their 10-minute TTL.
export const THREAD_FRIEND_REQUEST_TTL_MS = 72 * 60 * 60 * 1000;

// Separate caps for the thread surface (1v1 friend-request caps are unchanged).
export const THREAD_REQUEST_DAILY_LIMIT = 5;
export const THREAD_PENDING_REQUEST_LIMIT = 5;

// After a thread request is declined, the same sender cannot ask the same
// recipient again for about a month.
export const THREAD_DECLINE_MEMORY_MS = 30 * 24 * 60 * 60 * 1000;

export default {
  THREAD_RETENTION_MS,
  THREAD_FRIEND_REQUEST_TTL_MS,
  THREAD_REQUEST_DAILY_LIMIT,
  THREAD_PENDING_REQUEST_LIMIT,
  THREAD_DECLINE_MEMORY_MS,
};
