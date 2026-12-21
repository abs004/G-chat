
import { verifyToken } from "../utils/token.js";
import { sendError } from "../utils/response.js";
import { checkBanStatus } from "../utils/banCheck.js";
import { sendServiceUnavailable } from "../utils/serviceUnavailable.js";

/**
 * HTTP authentication middleware.
 * Reads the Bearer token from the Authorization header, verifies it,
 * checks the live ban status, and attaches the decoded payload to req.user.
 */
const authenticateToken = async (req, res, next) => {
  const authHeader = req.headers["authorization"];
  const token = authHeader?.split(" ")[1];

  if (!token) {
    return sendError(res, "Access denied: no token provided", 401);
  }

  let decoded;
  try {
    decoded = verifyToken(token);
  } catch {
    // Expired or invalid tokens should trigger the frontend refresh flow.
    return sendError(res, "Invalid or expired token", 401);
  }

  // Re-check ban status on every request. A failed lookup must fail CLOSED:
  // an unavailable database must not let requests through unverified.
  try {
    const { banned, message } = await checkBanStatus(decoded.userId);
    if (banned) return sendError(res, message, 403);
  } catch (err) {
    return sendServiceUnavailable(res, "auth ban check", err, {
      userId: decoded.userId,
    });
  }

  req.user = decoded;
  next();
};

export default authenticateToken;
