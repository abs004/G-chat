import { Router } from "express";
import rateLimit from "express-rate-limit";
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

// All routes require a valid auth token, then the maintenance gate.
router.post("/subscribe", authenticateToken, maintenanceGuard, handleSaveSubscription);
router.delete("/subscribe", authenticateToken, maintenanceGuard, handleDeleteSubscription);
router.post("/detach", authenticateToken, maintenanceGuard, actionLimiter, handleDetachSubscription);

router.get("/status", authenticateToken, maintenanceGuard, statusLimiter, handleGetPushStatus);
router.post("/pause", authenticateToken, maintenanceGuard, actionLimiter, handlePausePush);
router.post("/resume", authenticateToken, maintenanceGuard, actionLimiter, handleResumePush);

export default router;
