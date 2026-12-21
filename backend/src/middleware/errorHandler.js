import {
  SERVICE_UNAVAILABLE_CODE,
  SERVICE_UNAVAILABLE_MESSAGE,
  logServiceUnavailable,
} from "../utils/serviceUnavailable.js";

/**
 * Global Express error-handling middleware.
 * Must be registered LAST (after all routes) in app.js.
 *
 * Any route can call next(err) or throw an error and it will end up here,
 * producing a consistent error response without repeating try/catch in every handler.
 *
 * Intentional HTTP errors (err.statusCode 4xx) keep their existing responses.
 * Unexpected errors — including database lookup failures in authorization and
 * eligibility checks — fail closed as a generic, retryable 503. The raw error
 * message is never exposed and never reported as 401, so clients can retry
 * instead of logging users out.
 */
const errorHandler = (err, req, res, _next) => {
  const statusCode = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
  const route = `${req.method} ${req.path}`;
  const userId = req.user?.userId;

  if (statusCode >= 500) {
    // Shared helper: logs error name/message, route and user id only.
    logServiceUnavailable(route, err, { userId });
    res.set("Retry-After", "60");
    return res.status(503).json({
      success: false,
      code: SERVICE_UNAVAILABLE_CODE,
      message: SERVICE_UNAVAILABLE_MESSAGE,
    });
  }

  console.error(
    `[Error] ${route}${userId ? ` user=${userId}` : ""} ${
      err?.name || "Error"
    }: ${err?.message || "Unknown error"}`
  );
  res.status(statusCode).json({
    success: false,
    message: err?.message || "Internal server error",
  });
};

export default errorHandler;
