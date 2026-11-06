import { Router } from "express";
import rateLimit from "express-rate-limit";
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
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many Google sign-in attempts, please try again later" },
});

router.post("/signup", signupLimiter, handleSignup);
router.post("/login", loginLimiter, handleLogin);
router.post("/google", googleLimiter, handleGoogleLogin);
router.post("/refresh", handleRefresh);
router.post("/logout", handleLogout);
router.get("/verify-email", handleVerifyEmail);
router.post("/resend-verification", handleResendVerification);
router.post("/report", authenticateToken, handleReport);
router.post("/accept-terms", authenticateToken, handleAcceptTerms);
router.patch("/avatar", authenticateToken, handleUpdateAvatar);
router.post("/forgot-password", handleForgotPassword);
router.post("/reset-password", handleResetPassword);
router.post("/feedback", authenticateToken, handleSubmitFeedback);
router.patch("/nickname", authenticateToken, handleUpdateNickname);

export default router;
