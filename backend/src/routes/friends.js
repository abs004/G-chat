import { Router } from "express";
import rateLimit from "express-rate-limit";
import authenticateToken from "../middleware/auth.js";
import maintenanceGuard from "../middleware/maintenanceGuard.js";
import requireNickname from "../middleware/requireNickname.js";
import {
  handleGetFriends,
  handleGetThreadFriendRequests,
  handleRemoveFriend,
  handleUpdateNotifyOnline,
} from "../controllers/friendController.js";

const router = Router();

// Generous limiter: normal friends-list polling must never be throttled, but
// bursts/abuse are still capped. Mirrors the express-rate-limit pattern used
// by the auth routes.
const friendsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests, please try again later",
  },
});

// All friends routes require auth, the maintenance gate and a chosen nickname.
router.use(friendsLimiter, authenticateToken, maintenanceGuard, requireNickname);

router.get("/", handleGetFriends);
// Must be registered before the parameterised routes below.
router.get("/thread-requests", handleGetThreadFriendRequests);
router.patch("/:friendshipId/notify", handleUpdateNotifyOnline);
router.delete("/:friendshipId", handleRemoveFriend);

export default router;
