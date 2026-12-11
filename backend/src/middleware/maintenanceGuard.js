import User from "../models/User.js";
import { getMaintenanceStatus } from "../services/maintenanceService.js";

/**
 * HTTP maintenance gate. Must run AFTER authenticateToken, so `req.user`
 * is the verified account. Admins are re-checked from the database on every
 * request instead of trusting a JWT claim (the token carries no role).
 *
 * Mounted only on authenticated, non-admin-facing routes. Login, refresh,
 * Google sign-in, the public status endpoint, health checks and admin routes
 * are intentionally outside this gate.
 *
 * A failed settings or admin lookup fails open and logs, so a database outage
 * cannot lock the whole site out.
 */
const maintenanceGuard = async (req, res, next) => {
  try {
    const status = await getMaintenanceStatus();
    if (!status.enabled) return next();

    if (!req.user?.userId) return next();

    let user;
    try {
      user = await User.findById(req.user.userId).select("isAdmin").lean();
    } catch (err) {
      console.error(
        "[Maintenance] Admin lookup failed; failing open:",
        err?.message || err
      );
      return next();
    }

    if (user?.isAdmin) return next();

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
  } catch (err) {
    // getMaintenanceStatus itself fails open, but keep this defensive.
    console.error(
      "[Maintenance] Guard failed; failing open:",
      err?.message || err
    );
    return next();
  }
};

export default maintenanceGuard;
