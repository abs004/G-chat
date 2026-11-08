/**
 * Shared push-pause logic.
 *
 * A subscription is paused when:
 *   - pausedForever is true, OR
 *   - pausedUntil is a Date in the future.
 *
 * Legacy documents that have neither field are treated as active. Timed pauses
 * expire on their own: every check compares against the current time, so no
 * background job is required.
 *
 * The clock is injectable so integration tests can move time forward without
 * sleeping.
 */

const DEFAULT_NOW = () => new Date();

let nowProvider = DEFAULT_NOW;

/** Returns the current time as a Date (server clock by default). */
export const now = () => {
  const value = nowProvider();
  return value instanceof Date ? value : new Date(value);
};

/**
 * Replaces the clock used by pause checks. Pass a function returning a Date.
 * Passing a non-function (or nothing) restores the real clock.
 */
export const setNowProvider = (provider) => {
  nowProvider = typeof provider === "function" ? provider : DEFAULT_NOW;
};

/** Restores the real system clock. */
export const resetNowProvider = () => {
  nowProvider = DEFAULT_NOW;
};

const toDate = (value) => {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Returns true when the document represents a live browser subscription.
 * `detached` is set by DELETE /push/subscribe and by cross-account endpoint
 * cleanup, so the pause fields survive a logout or device switch. Legacy
 * documents without the field are attached.
 */
export const isAttached = (subscription) =>
  Boolean(subscription) && subscription.detached !== true;

/**
 * Returns true when the given subscription document is paused at `at`.
 * Missing fields (legacy documents) mean "not paused".
 */
export const isPaused = (subscription, at = now()) => {
  if (!subscription) return false;

  if (subscription.pausedForever === true) return true;

  const until = toDate(subscription.pausedUntil);
  if (!until) return false;

  return until.getTime() > at.getTime();
};

/**
 * Single-document check: a subscription may receive a push only when it is
 * still attached to a browser and is not paused at `at`.
 */
export const isActiveSubscription = (subscription, at = now()) =>
  isAttached(subscription) && !isPaused(subscription, at);

/**
 * MongoDB filter matching only subscriptions that may receive a push at `at`.
 *
 * Uses $nor instead of $or so callers can still supply their own top-level
 * $or (sendMatchNotification already uses one for its cooldown filter).
 */
export const activeSubscriptionFilter = (at = now()) => ({
  detached: { $ne: true },
  pausedForever: { $ne: true },
  $nor: [{ pausedUntil: { $gt: at } }],
});

/** Duration allowlist for POST /push/pause. Milliseconds. */
export const TIMED_PAUSE_DURATIONS_MS = Object.freeze({
  "1d": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
});

/** Builds the GET /push/status response shape from a subscription document. */
export const buildPauseStatus = (subscription, at = now()) => {
  if (!subscription) {
    return {
      subscribed: false,
      paused: false,
      pausedUntil: null,
      pausedForever: false,
    };
  }

  const pausedUntil = toDate(subscription.pausedUntil);

  return {
    subscribed: subscription.detached !== true,
    paused: isPaused(subscription, at),
    pausedUntil: pausedUntil ? pausedUntil.toISOString() : null,
    pausedForever: subscription.pausedForever === true,
  };
};

export default {
  now,
  setNowProvider,
  resetNowProvider,
  isAttached,
  isPaused,
  isActiveSubscription,
  activeSubscriptionFilter,
  buildPauseStatus,
  TIMED_PAUSE_DURATIONS_MS,
};
