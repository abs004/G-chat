import { Router } from "express";
import { handleGetMaintenanceStatus } from "../controllers/maintenanceController.js";

const router = Router();

// Public, unauthenticated and deliberately tiny: no user data, no audit data.
// Mounted at /api so the final path is GET /api/maintenance-status.
router.get("/maintenance-status", handleGetMaintenanceStatus);

export default router;
