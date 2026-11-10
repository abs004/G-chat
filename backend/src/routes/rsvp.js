import { Router } from "express";
import authenticateToken from "../middleware/auth.js";
import {
  handleGetRsvpStatus,
  handleCreateRsvp,
  handleDeleteRsvp,
} from "../controllers/rsvpController.js";

const router = Router();

// Every RSVP route requires a valid auth token. The user id always comes from
// the verified token, never from the request body or query string.
router.get("/status", authenticateToken, handleGetRsvpStatus);
router.post("/", authenticateToken, handleCreateRsvp);
router.delete("/", authenticateToken, handleDeleteRsvp);

export default router;
