import { Router } from "express";
import authenticateToken from "../middleware/auth.js";
import {
  handleSaveSubscription,
  handleDeleteSubscription,
} from "../controllers/pushController.js";

const router = Router();

// Both routes require a valid auth token
router.post("/subscribe", authenticateToken, handleSaveSubscription);
router.delete("/subscribe", authenticateToken, handleDeleteSubscription);

export default router;
