import { Router } from "express";
import rateLimit from "express-rate-limit";
import authenticateToken from "../middleware/auth.js";
import maintenanceGuard from "../middleware/maintenanceGuard.js";
import { handleSearchGifs, handleTrendingGifs } from "../controllers/gifController.js";

const router = Router();

// GIF search is used while typing, so this is generous enough for a debounced
// picker but still caps abuse. Mirrors the express-rate-limit pattern used by
// the auth/friends routes.
const gifLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many GIF requests, please try again later",
  },
});

// Every GIF route requires authentication, the maintenance gate and is rate limited.
router.use(gifLimiter, authenticateToken, maintenanceGuard);

router.get("/search", handleSearchGifs);
router.get("/trending", handleTrendingGifs);

export default router;
