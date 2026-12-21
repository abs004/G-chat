/**
 * Helpers for classifying silent-refresh failures.
 *
 * A temporary server/network problem (e.g. the fail-closed 503
 * SERVICE_UNAVAILABLE response or a network error) must never clear tokens,
 * log the user out, or redirect to /login. Only definitive auth failures
 * (401/403 refresh rejection, or no stored refresh token) end the session.
 */

/** Creates a refresh error carrying the HTTP status when available. */
export const refreshError = (message, status) => {
  const err = new Error(message);
  if (typeof status === "number") err.status = status;
  return err;
};

/**
 * True when a failed refresh is caused by a temporary server/network problem
 * and should be retried later instead of logging the user out.
 */
export const isTemporaryRefreshError = (err) => {
  if (!err) return false;
  if (err.message === "No refresh token stored") return false;
  if (typeof err.status === "number") {
    return err.status >= 500 || err.status === 429 || err.status === 408;
  }
  // fetch() network failures have no HTTP status.
  return true;
};
