import { Router } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import authenticateToken from "../middleware/auth.js";
import maintenanceGuard from "../middleware/maintenanceGuard.js";
import {
  handleSaveSubscription,
  handleDeleteSubscription,
  handleDetachSubscription,
  handleGetPushStatus,
  handlePausePush,
  handleResumePush,
} from "../controllers/pushController.js";

const router = Router();

const rateLimitMessage = {
  message: "Too many notification setting requests, please try again later",
};

// Status can be refreshed whenever the bell modal opens, so it gets a
// generous cap. Pause/resume mutate state and get a tighter one.
const statusLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: rateLimitMessage,
});

const actionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: rateLimitMessage,
});

const subscribeRateLimitMessage = {
  message: "Too many subscription requests, please try again later",
};

// POST /push/subscribe is called by legitimate users only when enabling or
// refreshing browser notifications. Cap it per account and (more generously)
// per IP so one account cannot spam subscriptions while a shared college WiFi
// NAT with many users still works.
const subscribeAccountLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    req.user?.userId
      ? `user:${req.user.userId}`
      : `ip:${ipKeyGenerator(req.ip)}`,
  message: subscribeRateLimitMessage,
});

const subscribeIpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `ip:${ipKeyGenerator(req.ip)}`,
  message: subscribeRateLimitMessage,
});

// All routes require a valid auth token, then the maintenance gate.
router.post(
  "/subscribe",
  authenticateToken,
  maintenanceGuard,
  subscribeAccountLimiter,
  subscribeIpLimiter,
  handleSaveSubscription
);
router.delete("/subscribe", authenticateToken, maintenanceGuard, handleDeleteSubscription);
router.post("/detach", authenticateToken, maintenanceGuard, actionLimiter, handleDetachSubscription);

router.get("/status", authenticateToken, maintenanceGuard, statusLimiter, handleGetPushStatus);
router.post("/pause", authenticateToken, maintenanceGuard, actionLimiter, handlePausePush);
router.post("/resume", authenticateToken, maintenanceGuard, actionLimiter, handleResumePush);

export default router;
