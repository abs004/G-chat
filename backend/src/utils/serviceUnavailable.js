/**
 * Shared helpers for security-related lookups that must FAIL CLOSED.
 *
 * Ban, account-status, admin/role, nickname/onboarding and thread-access checks
 * must never fail open when the database lookup itself fails:
 *   - REST answers a generic 503 with `code: "SERVICE_UNAVAILABLE"` and a
 *     `Retry-After` header (never a raw 500 or database message);
 *   - sockets use the same retryable code, distinct from `MAINTENANCE` and
 *     from authentication/expired-token errors.
 *
 * Invalid or expired tokens keep their existing 401 handling; a database error
 * must never be reported as 401, otherwise the frontend would log users out.
 *
 * The single intentional exception is the maintenance-mode settings read
 * (`getMaintenanceStatus` in maintenanceService.js), which stays fail-open.
 * When maintenance is on and a user's admin-status lookup fails, that check
 * still fails CLOSED by treating the user as a non-admin (see callers).
 */

export const SERVICE_UNAVAILABLE_CODE = "SERVICE_UNAVAILABLE";
export const SERVICE_UNAVAILABLE_MESSAGE =
  "The service is temporarily unavailable. Please try again shortly.";

export class ServiceUnavailableError extends Error {
  constructor(message = SERVICE_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = "ServiceUnavailableError";
    this.statusCode = 503;
    this.code = SERVICE_UNAVAILABLE_CODE;
  }
}

/**
 * Brief server-side log: error name/message, route or socket event, and user
 * id only. Never logs tokens, emails or message content.
 */
export const logServiceUnavailable = (scope, err, { userId } = {}) => {
  const name = err?.name || "Error";
  const message = err?.message || String(err || "Unknown error");
  const userPart = userId ? ` user=${userId}` : "";
  console.error(`[FailClosed] ${scope}${userPart} ${name}: ${message}`);
};

/** Logs a fail-closed lookup failure and returns the generic error. */
export const failClosed = (scope, err, meta) => {
  logServiceUnavailable(scope, err, meta);
  return new ServiceUnavailableError();
};

/** Sends the generic, retryable REST outage response. */
export const sendServiceUnavailable = (
  res,
  scope,
  err,
  { userId, retryAfterSeconds = 60 } = {}
) => {
  logServiceUnavailable(scope, err, { userId });
  res.set("Retry-After", String(retryAfterSeconds));
  return res.status(503).json({
    success: false,
    code: SERVICE_UNAVAILABLE_CODE,
    message: SERVICE_UNAVAILABLE_MESSAGE,
  });
};

/** Generic socket error payload; safe to broadcast to a client. */
export const socketServiceUnavailablePayload = (
  message = SERVICE_UNAVAILABLE_MESSAGE
) => ({
  success: false,
  code: SERVICE_UNAVAILABLE_CODE,
  message,
});
