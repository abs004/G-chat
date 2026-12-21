import jwt from "jsonwebtoken";
import { signup, login, loginWithGoogle, verifyEmail, resendVerification, forgotPassword, resetPassword } from "../services/authService.js";
import { sendSuccess } from "../utils/response.js";
import env from "../config/env.js";
import Report from "../models/Report.js";
import Conversation from "../models/Conversation.js";
import Message from "../models/Message.js";
import ThreadMessage from "../models/ThreadMessage.js";
import { cancelMessageDeletion } from "../utils/messageCleanup.js";
import { sendEmail } from "../services/emailService.js";
import User from "../models/User.js";
import { markConversationReported } from "../utils/messageCleanup.js";
import Feedback from "../models/Feedback.js";
import { checkBanStatus } from "../utils/banCheck.js";
import { validateNickname } from "../utils/nicknameValidation.js";
import { buildAvatarUpdate } from "../utils/avatarOptions.js";
import { isCollegeEmail } from "../utils/email.js";
import { maybeAutoHideThreadMessage } from "../services/threadAutoHideService.js";
import {
  assertConversationParticipant,
  ConversationAccessError,
  CONVERSATION_NOT_FOUND_MESSAGE,
} from "../services/conversationAccessService.js";

/**
 * Copies the exact GIF renditions a user saw into a report. Only the fields
 * the client already rendered are kept; anything missing stays null so old
 * messages (which only have `url`) remain valid.
 */
const toGifSnapshot = (gif) => {
  if (!gif?.url) return null;
  return {
    url: gif.url,
    previewUrl: gif.previewUrl || null,
    animatedUrl: gif.animatedUrl || null,
    animatedPreviewUrl: gif.animatedPreviewUrl || null,
    width: Number(gif.width) > 0 ? Number(gif.width) : null,
    height: Number(gif.height) > 0 ? Number(gif.height) : null,
    provider: gif.provider || null,
  };
};

/** Flat evidence list kept for existing admin clients and simple links. */
const collectGifUrls = (snapshots = []) => [
  ...new Set(
    snapshots
      .flatMap((gif) => [
        gif?.url,
        gif?.previewUrl,
        gif?.animatedUrl,
        gif?.animatedPreviewUrl,
      ])
      .filter(Boolean)
  ),
];



/**
 * POST /signup
 * Validates input, enforces college domain, delegates to authService.signup.
 */
export const handleSignup = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res
        .status(400)
        .json({ success: false, message: "Email and password are required" });
    }

    if (!isCollegeEmail(email)) {
      return res
        .status(403)
        .json({ success: false, message: "Registration is only open to @gecskp.ac.in email addresses" });
    }

    const result = await signup(email, password);
    return sendSuccess(res, result, 201);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /login
 * Validates input, delegates to authService.login, then returns:
 *   - A short-lived access token (15 min) in the response body.
 *   - A long-lived refresh token (7 days) in the response body (stored by client).
 */
export const handleLogin = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res
        .status(400)
        .json({ success: false, message: "Email and password are required" });
    }

    // Non-college addresses get the same generic 401 as a wrong password.
    if (!isCollegeEmail(email)) {
      return res
        .status(401)
        .json({ success: false, message: "Invalid credentials" });
    }

    // authService.login validates credentials, checks verification/bans and
    // returns the complete session payload (same builder as Google login).
    const result = await login(email, password);

    return sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /google
 * Verifies a Google Identity Services ID token server-side and returns the
 * exact same session payload as POST /login.
 */
export const handleGoogleLogin = async (req, res, next) => {
  try {
    if (!env.GOOGLE_CLIENT_ID) {
      return res
        .status(503)
        .json({ success: false, message: "Google sign-in is not configured" });
    }

    if (!req.is("application/json")) {
      return res
        .status(400)
        .json({ success: false, message: "Request body must be JSON" });
    }

    const { idToken } = req.body || {};
    if (typeof idToken !== "string" || idToken.length === 0) {
      return res
        .status(400)
        .json({ success: false, message: "A Google ID token is required" });
    }

    const result = await loginWithGoogle(idToken);
    return sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /auth/refresh
 * Reads the refresh token from the request body, verifies it with
 * REFRESH_TOKEN_SECRET, then issues a brand-new access token.
 * Stateless — no DB lookup required.
 */
export const handleRefresh = async (req, res, next) => {
  try {
    const { refreshToken: token } = req.body;

    if (!token) {
      return res
        .status(401)
        .json({ success: false, message: "No refresh token provided" });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, env.REFRESH_TOKEN_SECRET);
    } catch {
      return res
        .status(401)
        .json({ success: false, message: "Refresh token is invalid or expired" });
    }

    if (!decoded?.userId) {
      return res
        .status(401)
        .json({ success: false, message: "Malformed refresh token" });
    }

    // Block banned users from silently re-authenticating via refresh token
    const { banned, message: banMessage } = await checkBanStatus(decoded.userId);
    if (banned) {
      return res
        .status(403)
        .json({ success: false, message: banMessage });
    }

    const user = await User.findById(decoded.userId);
    if (!user) {
      return res.status(401).json({ success: false, message: "User not found" });
    }

    const { signToken } = await import("../utils/token.js");
    const newAccessToken = signToken({ userId: user._id, email: user.email });

    return sendSuccess(res, { 
      token: newAccessToken,
      isAdmin: user.isAdmin,
      avatarSeed: user.avatarSeed,
      avatarOptions: user.avatarOptions || {},
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /auth/logout
 * Client-side logout — the client removes the refresh token from localStorage.
 * This endpoint exists for symmetry and can be extended to maintain a token
 * revocation list in the future.
 */
export const handleLogout = (_req, res) => {
  return res.status(200).json({ success: true, message: "Logged out successfully" });
};

/**
 * GET /verify-email?token=<token>
 * Accepts a verification token, validates it, and marks the user as verified.
 */
export const handleVerifyEmail = async (req, res, next) => {
  try {
    const { token } = req.query;

    if (!token) {
      return res
        .status(400)
        .json({ success: false, message: "Verification token is required" });
    }

    const result = await verifyEmail(token);
    return sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /resend-verification
 * Issues a new verification token and resends the email.
 * Always returns the same generic message to prevent account enumeration.
 */
export const handleResendVerification = async (req, res, next) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res
        .status(400)
        .json({ success: false, message: "Email is required" });
    }

    const result = await resendVerification(email);
    return sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /report
 * Submits a report against a user from a specific conversation.
 * Cancels message deletion to preserve evidence, and notifies the admin.
 */
export const handleReport = async (req, res, next) => {
  try {
    const {
      reportedUserId,
      conversationId,
      threadMessageId,
      reason,
      description,
    } = req.body;
    const reporterId = req.user.userId;

    const allowedReasons = ["harassment", "impersonation", "spam", "inappropriate", "other"];
    if (!reason) {
      return res.status(400).json({ message: "reason is required" });
    }
    if (!allowedReasons.includes(reason)) {
      return res.status(400).json({ message: "Invalid reason provided" });
    }

    // ── Campus Thread report ─────────────────────────────────────────────────
    // Clients send only the thread message id. The reported account is derived
    // server-side, so a reporter can never attach a report to an arbitrary
    // user and no account id needs to reach the thread UI.
    if (threadMessageId) {
      let threadMessage;
      try {
        threadMessage = await ThreadMessage.findById(threadMessageId)
          .select(
            "sender nickname avatarSeed handle content type gif"
          )
          .lean();
      } catch {
        threadMessage = null;
      }

      if (!threadMessage) {
        return res.status(404).json({ message: "Message not found" });
      }

      const reportedThreadUserId = threadMessage.sender?.toString();
      if (!reportedThreadUserId) {
        return res.status(404).json({ message: "Message not found" });
      }
      if (reporterId === reportedThreadUserId) {
        return res.status(400).json({ message: "You cannot report yourself" });
      }

      const existing = await Report.findOne({
        reporter: reporterId,
        threadMessageId: threadMessage._id,
        status: "pending",
      }).select("_id");
      if (existing) {
        // A repeat report is a no-op, not an error: the viewer already has the
        // message covered, so tell the client the same success state it would
        // get from a fresh report. No second row is created, so the distinct
        // reporter count used by auto-hide cannot change.
        return res.status(200).json({
          message: "You have already reported this message",
          reportedByMe: true,
          alreadyReported: true,
        });
      }

      // Snapshot the reported GIF so moderators can inspect/remove it after
      // the 72-hour thread purge deletes the original row. Both the flat URL
      // list and the structured copy carry the animated renditions users saw.
      const threadGifSnapshot =
        threadMessage.type === "gif" ? toGifSnapshot(threadMessage.gif) : null;
      const report = new Report({
        reporter: reporterId,
        reported: reportedThreadUserId,
        threadMessageId: threadMessage._id,
        reason,
        description,
        gifUrls: collectGifUrls(threadGifSnapshot ? [threadGifSnapshot] : []),
        gifSnapshots: threadGifSnapshot ? [threadGifSnapshot] : [],
      });
      await report.save();

      // The report is already durable. Auto-hide is a best-effort follow-up:
      // if the threshold handling or its live broadcast fails, the report must
      // still be accepted and remain visible to moderators.
      try {
        await maybeAutoHideThreadMessage(threadMessage._id);
      } catch (autoHideError) {
        console.error(
          "[Report] Auto-hide check failed:",
          autoHideError?.message || autoHideError
        );
      }

      const reportedNickname =
        threadMessage.nickname || threadMessage.handle || "Unknown";
      const emailBody = `
        <h2 style="color:#f9fafb;margin-top:0;">New Campus Thread Report</h2>
        <p style="color:#9ca3af;font-size:15px;line-height:1.6;">
          <strong>Reporter ID:</strong> ${reporterId}<br/>
          <strong>Reported User ID:</strong> ${reportedThreadUserId}<br/>
          <strong>Thread Message ID:</strong> ${threadMessage._id}<br/>
          <strong>Thread Nickname:</strong> ${reportedNickname}<br/>
          <strong>Message Type:</strong> ${threadMessage.type || "text"}<br/>
          ${threadMessage.gif?.url ? `<strong>GIF URL:</strong> ${threadMessage.gif.url}<br/>` : ""}
          <strong>Reason:</strong> ${reason}<br/>
          <strong>Description:</strong> ${description || "<em>No description provided</em>"}<br/>
          <strong>Timestamp:</strong> ${new Date().toUTCString()}
        </p>
      `;

      sendEmail({
        to: env.ADMIN_EMAIL,
        subject: "New Campus Thread Report — G-Chat",
        bodyHtml: emailBody,
      }).catch((err) =>
        console.error("[Report] Failed to send admin email:", err.message)
      );

      return res.status(201).json({
        message: "Report submitted. We will review it shortly.",
        reportedByMe: true,
      });
    }

    if (!reportedUserId || !conversationId) {
      return res.status(400).json({ message: "reportedUserId, conversationId, and reason are required" });
    }

    if (reporterId === reportedUserId) {
      return res.status(400).json({ message: "You cannot report yourself" });
    }

    try {
      await assertConversationParticipant(reporterId, conversationId, {
        requireActive: false,
      });
    } catch (err) {
      if (err instanceof ConversationAccessError) {
        // Missing and non-participant conversations get the same 404 body so
        // conversation ids cannot be probed through this endpoint.
        return res
          .status(404)
          .json({ message: CONVERSATION_NOT_FOUND_MESSAGE });
      }
      throw err;
    }

    if (await Conversation.exists({ _id: conversationId, reported: true })) {
      return res.status(400).json({ message: "This conversation has already been reported" });
    }

    // Create report. Capture the GIF renditions first: the report must keep
    // the evidence even if the conversation is later purged.
    let gifSnapshots = [];
    try {
      const gifMessages = await Message.find({ conversation: conversationId, type: "gif" })
        .select(
          "gif.url gif.previewUrl gif.animatedUrl gif.animatedPreviewUrl gif.width gif.height gif.provider"
        )
        .sort({ createdAt: -1 })
        .limit(100)
        .lean();
      const seen = new Set();
      gifSnapshots = gifMessages
        .map((msg) => toGifSnapshot(msg.gif))
        .filter((gif) => {
          if (!gif || seen.has(gif.url)) return false;
          seen.add(gif.url);
          return true;
        });
    } catch (err) {
      console.error("[Report] Failed to snapshot GIF evidence:", err.message);
    }

    const report = new Report({
      reporter: reporterId,
      reported: reportedUserId,
      conversationId,
      reason,
      description,
      gifUrls: collectGifUrls(gifSnapshots),
      gifSnapshots,
    });
    await report.save();

    // Mark conversation as reported
    await Conversation.findByIdAndUpdate(conversationId, {
      reported: true,
      reportedAt: new Date(),
    });

    // Preserve messages for admin review
    markConversationReported(conversationId);

    // Notify admin
    const emailBody = `
      <h2 style="color:#f9fafb;margin-top:0;">New Report Submitted</h2>
      <p style="color:#9ca3af;font-size:15px;line-height:1.6;">
        <strong>Reporter ID:</strong> ${reporterId}<br/>
        <strong>Reported User ID:</strong> ${reportedUserId}<br/>
        <strong>Conversation ID:</strong> ${conversationId}<br/>
        <strong>Reason:</strong> ${reason}<br/>
        <strong>Description:</strong> ${description || "<em>No description provided</em>"}<br/>
        <strong>Timestamp:</strong> ${new Date().toUTCString()}
      </p>
    `;

    sendEmail({
      to: env.ADMIN_EMAIL,
      subject: "New Report Submitted — G-Chat",
      bodyHtml: emailBody,
    })
      .catch(err => console.error("[Report] Failed to send admin email:", err.message));

    return res.status(201).json({ message: "Report submitted. We will review it shortly." });
  } catch (error) {
    console.error("[Report] Error handling report:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /accept-terms
 * Marks the user as having accepted the terms of use.
 */
export const handleAcceptTerms = async (req, res, next) => {
  try {
    const userId = req.user.userId;
    await User.findByIdAndUpdate(userId, { hasAcceptedTerms: true });
    return res.status(200).json({ message: "Terms accepted" });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /avatar
 * Updates the user's avatarSeed and/or avatarOptions.
 *
 * Backward compatible: clients that only send avatarSeed keep working and
 * leave avatarOptions untouched. Sending `avatarOptions: {}` clears all
 * customization.
 */
export const handleUpdateAvatar = async (req, res, next) => {
  try {
    const userId = req.user.userId;

    const result = buildAvatarUpdate(req.body);
    if (!result.ok) {
      return res.status(400).json({ message: result.error });
    }

    const user = await User.findByIdAndUpdate(userId, result.update, {
      returnDocument: "after",
    });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.status(200).json({
      message: "Avatar updated",
      avatarSeed: user.avatarSeed,
      avatarOptions: user.avatarOptions || {},
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /forgot-password
 * Sends a reset link to the given email. Always returns a generic
 * message regardless of whether the email exists.
 */
export const handleForgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ success: false, message: "Email is required" });
    }
    const result = await forgotPassword(email);
    return sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /reset-password
 * Validates the reset token and updates the user's password.
 */
export const handleResetPassword = async (req, res, next) => {
  try {
    const { token, password } = req.body;
    if (!token || !password) {
      return res.status(400).json({ success: false, message: "Token and password are required" });
    }
    const result = await resetPassword(token, password);
    return sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
};
/**
 * POST /feedback
 * Saves anonymous feedback from an authenticated user.
 */
export const handleSubmitFeedback = async (req, res, next) => {
  try {
    const { comment } = req.body;
    if (!comment || typeof comment !== "string" || comment.trim().length === 0) {
      return res.status(400).json({ success: false, message: "Comment is required" });
    }
    if (comment.trim().length > 1000) {
      return res.status(400).json({ success: false, message: "Comment must be 1000 characters or fewer" });
    }
    await Feedback.create({ userId: req.user.userId, comment: comment.trim() });
    return res.status(201).json({ success: true, message: "Thank you for your feedback!" });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /nickname
 * Sets or updates the authenticated user's nickname.
 * Validates format/content, checks global uniqueness (case-insensitive),
 * and persists both the display form and the normalized form.
 */
export const handleUpdateNickname = async (req, res, next) => {
  try {
    const nickname = (req.body.nickname ?? "").trim();

    // ── Validation ──────────────────────────────────────────────────────────
    // `validateNickname` is async because the profanity check may call an
    // external service. Await it so validation always completes BEFORE the
    // uniqueness check and BEFORE anything is persisted.
    const { valid, message } = await validateNickname(nickname);
    if (!valid) {
      return res.status(400).json({ message });
    }

    // ── Uniqueness check (case-insensitive, exclude current user) ────────────
    const existing = await User.findOne({
      nicknameNormalized: nickname.toLowerCase(),
      _id: { $ne: req.user.userId },
    });
    if (existing) {
      return res.status(400).json({ message: "Nickname already taken" });
    }

    // ── Persist ─────────────────────────────────────────────────────────────
    try {
      await User.findByIdAndUpdate(req.user.userId, {
        nickname,
        nicknameNormalized: nickname.toLowerCase(),
      });
    } catch (dbErr) {
      // E11000 = duplicate key — another request beat us in the race window
      if (dbErr.code === 11000) {
        return res.status(400).json({ message: "Nickname already taken" });
      }
      throw dbErr;
    }

    return res.status(200).json({ message: "Nickname updated", nickname });
  } catch (err) {
    next(err);
  }
};
