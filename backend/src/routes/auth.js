import { Router } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import {
  handleSignup,
  handleLogin,
  handleGoogleLogin,
  handleVerifyEmail,
  handleResendVerification,
  handleRefresh,
  handleLogout,
  handleReport,
  handleAcceptTerms,
  handleUpdateAvatar,
  handleForgotPassword,
  handleResetPassword,
  handleSubmitFeedback,
  handleUpdateNickname,
} from "../controllers/authController.js";
import authenticateToken from "../middleware/auth.js";
import maintenanceGuard from "../middleware/maintenanceGuard.js";

const router = Router();

// Rate limiter for login: max 10 attempts per IP per 15 minutes
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  standardHeaders: true,  // Return rate limit info in RateLimit-* headers
  legacyHeaders: false,
  message: { message: "Too many login attempts, please try again later" },
});

// Rate limiter for signup: max 5 attempts per IP per hour
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many accounts created from this IP, please try again later" },
});

// Rate limiter for Google sign-in: max 20 attempts per IP per 15 minutes
const googleLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many Google sign-in attempts, please try again later" },
});

// Reports are authenticated and infrequent. Cap them per ACCOUNT (not just per
// IP) so one signed-in user cannot mass-file reports or spam the moderation
// queue. The handler is mounted after authenticateToken, so `req.user` exists.
const reportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    req.user?.userId
      ? `user:${req.user.userId}`
      : `ip:${ipKeyGenerator(req.ip)}`,
  message: { message: "Too many reports, please try again later" },
});

router.post("/signup", signupLimiter, handleSignup);
router.post("/login", loginLimiter, handleLogin);
router.post("/google", googleLimiter, handleGoogleLogin);
router.post("/refresh", handleRefresh);
router.post("/logout", handleLogout);
router.get("/verify-email", handleVerifyEmail);
router.post("/resend-verification", handleResendVerification);
router.post("/report", authenticateToken, maintenanceGuard, reportLimiter, handleReport);
router.post("/accept-terms", authenticateToken, maintenanceGuard, handleAcceptTerms);
router.patch("/avatar", authenticateToken, maintenanceGuard, handleUpdateAvatar);
router.post("/forgot-password", handleForgotPassword);
router.post("/reset-password", handleResetPassword);
router.post("/feedback", authenticateToken, maintenanceGuard, handleSubmitFeedback);
router.patch("/nickname", authenticateToken, maintenanceGuard, handleUpdateNickname);

export default router;
