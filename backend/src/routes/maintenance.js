import { Router } from "express";
import rateLimit from "express-rate-limit";
import { handleGetMaintenanceStatus } from "../controllers/maintenanceController.js";

const router = Router();

// Public status polling is cheap but unauthenticated, so cap per IP. The
// frontend polls every ~45s while open. 100 students behind one campus NAT
// produce ~2,000 requests per 15 minutes (100 × 20 polls), so 3,000 leaves
// ~50% headroom. The limit is intentionally loose: this endpoint must stay
// usable during incidents.
const statusLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3000,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many maintenance status checks, please try again later",
  },
});

// Public, unauthenticated and deliberately tiny: no user data, no audit data.
// Mounted at /api so the final path is GET /api/maintenance-status.
router.get("/maintenance-status", statusLimiter, handleGetMaintenanceStatus);

export default router;
