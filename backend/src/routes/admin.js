import { Router } from "express";
import authenticateToken from "../middleware/auth.js";
import requireAdmin from "../middleware/requireAdmin.js";
import {
  handleGetStats,
  handleGetReports,
  handleGetReportMessages,
  handleUpdateReportStatus,
  handleGetThreadReportContext,
  handleAdminDeleteThreadMessage,
  handleRestoreAutoHiddenThreadMessage,
  handleRemoveRecentThreadMessages,
  handleGetThreadSettings,
  handleUpdateThreadSettings,
  handleSetThreadBan,
  handleSetThreadMute,
  handleGetUsers,
  handleBanUser,
  handleUnbanUser,
  handleGetUserReports,
  handleGetFeedback,
} from "../controllers/adminController.js";
import { handlePrimeTimeTest } from "../controllers/pushController.js";
import {
  handleGetMaintenanceSettings,
  handleUpdateMaintenanceSettings,
} from "../controllers/maintenanceController.js";

const router = Router();

// All admin routes are protected by both authentication and admin check
router.use(authenticateToken, requireAdmin);

// ── Stats ─────────────────────────────────────────────────────────────────────
router.get("/stats", handleGetStats);

// ── Reports ───────────────────────────────────────────────────────────────────
router.get("/reports", handleGetReports);
router.get("/reports/:conversationId/messages", handleGetReportMessages);
router.get("/reports/thread/:messageId", handleGetThreadReportContext);
router.patch("/reports/:reportId", handleUpdateReportStatus);

// ── App-wide maintenance mode ────────────────────────────────────────────────
router.get("/maintenance", handleGetMaintenanceSettings);
router.patch("/maintenance", handleUpdateMaintenanceSettings);

// ── Campus Thread moderation ─────────────────────────────────────────────────
router.get("/thread/settings", handleGetThreadSettings);
router.patch("/thread/settings", handleUpdateThreadSettings);
router.patch("/thread/messages/:messageId/delete", handleAdminDeleteThreadMessage);
router.patch("/thread/messages/:messageId/restore", handleRestoreAutoHiddenThreadMessage);
router.post("/users/:userId/thread-messages/remove", handleRemoveRecentThreadMessages);
router.patch("/users/:userId/thread-ban", handleSetThreadBan);
router.patch("/users/:userId/thread-mute", handleSetThreadMute);

// ── Users ─────────────────────────────────────────────────────────────────────
router.get("/users", handleGetUsers);
router.patch("/users/:userId/ban", handleBanUser);
router.patch("/users/:userId/unban", handleUnbanUser);
router.get("/users/:userId/reports", handleGetUserReports);

// ── Feedback ─────────────────────────────────────────────────────────────────
router.get("/feedback", handleGetFeedback);

// ── Push notifications ───────────────────────────────────────────────────────
// Sends only to the calling admin's own subscription. `router.use` above
// already applies both guards; they are repeated here to make the requirement
// explicit for this endpoint.
router.post(
  "/push/prime-time/test",
  authenticateToken,
  requireAdmin,
  handlePrimeTimeTest
);

export default router;
