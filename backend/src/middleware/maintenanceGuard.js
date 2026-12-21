import User from "../models/User.js";
import { getMaintenanceStatus } from "../services/maintenanceService.js";
import { logServiceUnavailable } from "../utils/serviceUnavailable.js";

/**
 * HTTP maintenance gate. Must run AFTER authenticateToken, so `req.user`
 * is the verified account. Admins are re-checked from the database on every
 * request instead of trusting a JWT claim (the token carries no role).
 *
 * Mounted only on authenticated, non-admin-facing routes. Login, refresh,
 * Google sign-in, the public status endpoint, health checks and admin routes
 * are intentionally outside this gate.
 *
 * Exception — maintenance settings read: `getMaintenanceStatus` fails OPEN
 * (maintenance off) and logs, so a database hiccup cannot lock everyone out.
 * That is the only fail-open check here.
 *
 * Admin-status lookup while maintenance is ON: fail CLOSED. If the lookup
 * errors we cannot prove the caller is an admin, so treat the user as a
 * non-admin and still deny/block with the normal MAINTENANCE response.
 */
const sendMaintenanceResponse = (res, status) => {
  const message =
    status.message ||
    "The app is temporarily unavailable for scheduled maintenance.";
  res.set("Retry-After", "60");
  return res.status(503).json({
    success: false,
    code: "MAINTENANCE",
    message,
    eta: status.eta || null,
  });
};

const maintenanceGuard = async (req, res, next) => {
  let status;
  try {
    status = await getMaintenanceStatus();
  } catch (err) {
    // Maintenance settings-read exception: stay fail-open.
    console.error(
      "[Maintenance] Guard status read failed; failing open:",
      err?.message || err
    );
    return next();
  }

  if (!status.enabled) return next();

  if (!req.user?.userId) return next();

  let user;
  try {
    user = await User.findById(req.user.userId).select("isAdmin").lean();
  } catch (err) {
    // Documented exception: while maintenance is on, a failed admin lookup
    // must not let non-admins through. Treat the caller as a non-admin.
    logServiceUnavailable("maintenanceGuard admin lookup", err, {
      userId: req.user.userId,
    });
    return sendMaintenanceResponse(res, status);
  }

  if (user?.isAdmin) return next();

  return sendMaintenanceResponse(res, status);
};

export default maintenanceGuard;
