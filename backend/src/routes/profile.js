import { Router } from "express";
import rateLimit from "express-rate-limit";
import authenticateToken from "../middleware/auth.js";
import { sendError, sendSuccess } from "../utils/response.js";
import User from "../models/User.js";

const router = Router();

// Settings toggles are user-driven and infrequent; keep a generous but finite
// cap so a script cannot hammer the endpoint.
const settingsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many settings updates, please try again later" },
});

/**
 * GET /profile
 * Returns the authenticated user's ID and privacy settings.
 */
router.get("/", authenticateToken, async (req, res, next) => {
  try {
    const user = await User.findById(req.user.userId)
      .select("appearOffline")
      .lean();

    return sendSuccess(res, {
      userId: req.user.userId,
      appearOffline: user?.appearOffline === true,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /profile
 * Body: { appearOffline: boolean }
 *
 * "Appear offline" hides the user from friends' online indicators and
 * suppresses "friend is online" pushes about them.
 */
router.patch("/", authenticateToken, settingsLimiter, async (req, res, next) => {
  try {
    const { appearOffline } = req.body ?? {};

    if (typeof appearOffline !== "boolean") {
      return sendError(res, "appearOffline must be true or false", 400);
    }

    const user = await User.findByIdAndUpdate(
      req.user.userId,
      { $set: { appearOffline } },
      { returnDocument: "after" }
    ).select("appearOffline");

    if (!user) {
      return sendError(res, "User not found", 404);
    }

    return sendSuccess(res, { appearOffline: user.appearOffline === true });
  } catch (err) {
    next(err);
  }
});

export default router;
