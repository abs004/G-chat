import User from "../models/User.js";
import { sendServiceUnavailable } from "../utils/serviceUnavailable.js";

/**
 * Middleware that enforces a set nickname before accessing chat features.
 * Must run AFTER authenticateToken so that req.user.userId is available.
 *
 * Returns 403 if the authenticated user has not yet chosen a nickname.
 */
const requireNickname = async (req, res, next) => {
  try {
    const user = await User.findById(req.user.userId).select("nickname");

    if (!user?.nickname) {
      return res
        .status(403)
        .json({ message: "Please set a nickname before chatting" });
    }

    next();
  } catch (err) {
    // Nickname eligibility is fail-closed on database errors.
    return sendServiceUnavailable(res, "requireNickname", err, {
      userId: req.user?.userId,
    });
  }
};

export default requireNickname;
