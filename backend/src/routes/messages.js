import { Router } from "express";
import authenticateToken from "../middleware/auth.js";
import maintenanceGuard from "../middleware/maintenanceGuard.js";
import { handleGetMessages } from "../controllers/messageController.js";

const router = Router();

// All message routes require authentication, then the maintenance gate.
router.use(authenticateToken, maintenanceGuard);

router.get("/:conversationId", handleGetMessages);

export default router;
