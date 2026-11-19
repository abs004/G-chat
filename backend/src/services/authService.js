import crypto from "crypto";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import { signToken } from "../utils/token.js";
import { sendVerificationEmail, sendPasswordResetEmail } from "./emailService.js";
import env from "../config/env.js";
import {
  COLLEGE_HD,
  emailEqualsInsensitive,
  isCollegeEmail,
  normalizeEmail,
} from "../utils/email.js";
import { assertLoginNotBanned } from "../utils/banCheck.js";
import { containsProfanity } from "../utils/profanity.js";
import googleAuth from "./googleAuth.js";

const SALT_ROUNDS = 10;
const TOKEN_EXPIRY_MINUTES = 5;
const CLEANUP_DELAY_MS = 5 * 60 * 1000;

const GENERIC_GOOGLE_FAILURE = "Google sign-in failed";
const GOOGLE_DOMAIN_MESSAGE =
  "Please sign in with your @gecskp.ac.in Google account";
const GOOGLE_CONFLICT_MESSAGE =
  "This Google account is already linked to another account";

/** Creates an Error carrying an HTTP status code for the global handler. */
const httpError = (message, statusCode) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

/**
 * Finds a user by email. The fast path uses the unique lowercase index; the
 * fallback is a case-insensitive exact match for legacy documents whose stored
 * email still contains uppercase characters. Stored emails are never rewritten.
 */
const findUserByEmail = async (email) => {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;

  const exact = await User.findOne({ email: normalized });
  if (exact) return exact;

  return User.findOne({ email: emailEqualsInsensitive(normalized) });
};

/**
 * Tracks pending cleanup timers keyed by userId.toString().
 * When a user verifies their email the timer is cancelled.
 * When the server restarts a startup query handles the leftovers.
 */
const verificationTimers = new Map();

/**
 * Cancels the pending 5-minute auto-delete timer for an account.
 * Exported so the Google flow can trust an unverified account it has just
 * neutralised without letting the old timer delete it afterwards.
 */
export const cancelVerificationTimer = (userId) => {
  const key = userId?.toString();
  if (!key) return false;
  const timer = verificationTimers.get(key);
  if (!timer) return false;
  clearTimeout(timer);
  verificationTimers.delete(key);
  return true;
};

/** Test/diagnostic helper: is a deletion timer currently pending for this user? */
export const hasPendingVerificationTimer = (userId) => {
  const key = userId?.toString();
  return Boolean(key && verificationTimers.has(key));
};

/**
 * Generates a cryptographically secure hex token and its expiry timestamp.
 */
const generateVerificationToken = () => ({
  token: crypto.randomBytes(32).toString("hex"),
  expires: new Date(Date.now() + TOKEN_EXPIRY_MINUTES * 60 * 1000),
});

/**
 * Registers a new user. Creates the account in an unverified state and
 * fires a verification email.
 * @param {string} email
 * @param {string} password
 * @returns {{ message: string }}
 */
export const signup = async (email, password) => {
  const normalizedEmail = normalizeEmail(email);
  const existingUser = await findUserByEmail(normalizedEmail);
  if (existingUser) {
    const err = new Error("An account with this email already exists");
    err.statusCode = 409;
    throw err;
  }

  const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
  const { token, expires } = generateVerificationToken();
  const avatarSeed = crypto.randomBytes(8).toString("hex");

  const user = new User({
    email: normalizedEmail,
    password: hashedPassword,
    avatarSeed,
    isVerified: false,
    verificationToken: token,
    verificationTokenExpires: expires,
  });
  await user.save();

  // Fire-and-forget — don't block the response on email delivery
  sendVerificationEmail(normalizedEmail, token).catch((err) => {
    console.error("[emailService] Failed to send verification email:", err.message);
  });

  // Schedule automatic deletion if the user doesn't verify within 5 minutes
  const userId = user._id.toString();
  const timer = setTimeout(async () => {
    verificationTimers.delete(userId);
    const stale = await User.findById(userId);
    if (stale && !stale.isVerified) {
      await User.findByIdAndDelete(userId);
      console.log(`[Auth] Deleted unverified account: ${email}`);
    }
  }, CLEANUP_DELAY_MS);
  verificationTimers.set(userId, timer);

  return { message: "Account created. Please check your email to verify your account." };
};

/**
 * Builds the exact payload returned by POST /login:
 * access token, nickname, hasAcceptedTerms (only when false), isAdmin,
 * avatarSeed, avatarOptions and the 7-day refresh token.
 *
 * Both password and Google login use this so their success responses cannot
 * drift apart.
 */
export const buildLoginResponse = (user) => {
  const userId = user._id;
  const token = signToken({ userId, email: user.email });
  const refreshToken = jwt.sign(
    { userId },
    env.REFRESH_TOKEN_SECRET,
    { expiresIn: "7d" }
  );

  const storedNickname = user.nickname || null;
  // Existing accounts predate the unified nickname filter. Never lock them out:
  // report the stored name as unset so the client routes them through nickname
  // setup again, and flag why. The next PATCH /nickname must pass validation.
  const nicknameNeedsChange = storedNickname
    ? containsProfanity(storedNickname)
    : false;

  const response = {
    token,
    nickname: nicknameNeedsChange ? null : storedNickname,
  };

  if (nicknameNeedsChange) {
    response.nicknameNeedsChange = true;
  }

  if (!user.hasAcceptedTerms) {
    response.hasAcceptedTerms = false;
  }
  response.isAdmin = user.isAdmin;
  response.avatarSeed = user.avatarSeed;
  response.avatarOptions = user.avatarOptions || {};
  response.refreshToken = refreshToken;

  return response;
};

/**
 * Authenticates a user and returns the same session payload as POST /login.
 * Rejects unverified accounts before issuing any token.
 * @param {string} email
 * @param {string} password
 */
export const login = async (email, password) => {
  // Non-college addresses get the same generic response as a wrong password.
  if (!isCollegeEmail(email)) {
    throw httpError("Invalid credentials", 401);
  }

  const user = await findUserByEmail(email);
  if (!user) {
    throw httpError("Invalid credentials", 401);
  }

  // Google-only accounts have no password. Treat that exactly like a wrong
  // password — never throw, never reveal that the account exists.
  if (typeof password !== "string" || !password || typeof user.password !== "string") {
    throw httpError("Invalid credentials", 401);
  }

  const isMatch = await bcrypt.compare(password, user.password);
  if (!isMatch) {
    throw httpError("Invalid credentials", 401);
  }

  if (!user.isVerified) {
    const err = new Error("Please verify your email before logging in.");
    err.statusCode = 403;
    throw err;
  }

  // ── Ban Check (shared with Google login) ──────────────────────────────────
  await assertLoginNotBanned(user);

  return buildLoginResponse(user);
};

/**
 * Links a Google subject to an existing verified account without touching any
 * other field. The update is atomic and only succeeds while googleId is unset.
 */
const linkVerifiedGoogleUser = async (user, sub) => {
  let linked;
  try {
    linked = await User.findOneAndUpdate(
      {
        _id: user._id,
        $or: [{ googleId: { $exists: false } }, { googleId: null }],
      },
      { $set: { googleId: sub } },
      { returnDocument: "after" }
    );
  } catch (err) {
    if (err?.code === 11000) {
      console.warn(`[GoogleAuth] googleId conflict while linking user ${user._id}`);
      throw httpError(GOOGLE_CONFLICT_MESSAGE, 409);
    }
    throw err;
  }

  if (linked) return linked;

  // Lost a race: either the same Google account linked concurrently (fine) or
  // somebody else's googleId got there first (never overwrite).
  const current = await User.findById(user._id);
  if (current?.googleId === sub) return current;

  console.warn(`[GoogleAuth] Refused to overwrite an existing googleId for user ${user._id}`);
  throw httpError(GOOGLE_CONFLICT_MESSAGE, 409);
};

/**
 * Neutralises a pre-existing UNVERIFIED password account before linking Google.
 *
 * Attack this prevents: somebody pre-registers a victim's college email with
 * their own password, waits for the victim to use "Sign in with Google", and
 * later logs in with the password they chose. We therefore replace the old
 * password with an unusable random hash, clear verification/reset tokens and
 * cancel the pending deletion timer. The real mailbox owner (Google) then owns
 * the account; the squatter's password is worthless.
 */
const neutralizeUnverifiedGoogleUser = async (user, sub) => {
  const unusableHash = await bcrypt.hash(
    crypto.randomBytes(32).toString("hex"),
    SALT_ROUNDS
  );

  let updated;
  try {
    updated = await User.findOneAndUpdate(
      {
        _id: user._id,
        $or: [{ googleId: { $exists: false } }, { googleId: null }],
      },
      {
        $set: {
          password: unusableHash,
          isVerified: true,
          googleId: sub,
          passwordResetToken: null,
          passwordResetExpires: null,
        },
        $unset: {
          verificationToken: "",
          verificationTokenExpires: "",
        },
      },
      { returnDocument: "after" }
    );
  } catch (err) {
    if (err?.code === 11000) {
      console.warn(`[GoogleAuth] googleId conflict while claiming user ${user._id}`);
      throw httpError(GOOGLE_CONFLICT_MESSAGE, 409);
    }
    throw err;
  }

  if (updated) {
    cancelVerificationTimer(user._id);
    return updated;
  }

  const current = await User.findById(user._id);
  if (current?.googleId === sub) {
    cancelVerificationTimer(user._id);
    return current;
  }

  console.warn(`[GoogleAuth] Refused to overwrite an existing googleId for user ${user._id}`);
  throw httpError(GOOGLE_CONFLICT_MESSAGE, 409);
};

/**
 * Signs in (or signs up) with a Google Identity Services ID token.
 *
 * Resolution order:
 *   1. googleId === sub              → existing linked account
 *   2. case-insensitive email match  → link / neutralise / reject
 *   3. no match                      → create a verified passwordless account
 *
 * @param {string} idToken
 */
export const loginWithGoogle = async (idToken) => {
  let identity;
  try {
    identity = await googleAuth.verifyGoogleIdToken(idToken);
  } catch {
    // Never leak verification details (expiry, audience, signature, etc.).
    throw httpError(GENERIC_GOOGLE_FAILURE, 401);
  }

  if (!identity?.emailVerified || !isCollegeEmail(identity.email)) {
    throw httpError(GOOGLE_DOMAIN_MESSAGE, 403);
  }

  // Defense in depth: never let a missing subject turn into an unconstrained
  // Mongoose query. The real verifier already guarantees a non-empty sub.
  if (typeof identity.sub !== "string" || identity.sub.length === 0) {
    throw httpError(GENERIC_GOOGLE_FAILURE, 401);
  }

  // Whenever Google supplies an hd claim it must be the college domain. When
  // GOOGLE_REQUIRE_HD=true the claim is mandatory as well.
  if (
    (identity.hd !== undefined && identity.hd !== COLLEGE_HD) ||
    (env.GOOGLE_REQUIRE_HD && identity.hd !== COLLEGE_HD)
  ) {
    throw httpError(GOOGLE_DOMAIN_MESSAGE, 403);
  }

  const normalizedEmail = normalizeEmail(identity.email);
  const sub = identity.sub;

  // 1) googleId first. An email change at Google must never create a duplicate.
  const byGoogleId = await User.findOne({ googleId: sub });
  if (byGoogleId) {
    await assertLoginNotBanned(byGoogleId);
    return buildLoginResponse(byGoogleId);
  }

  // 2) Email match. Retry once when a concurrent first-time sign-in wins the
  // unique-email race and our insert gets E11000.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const user = await findUserByEmail(normalizedEmail);

    if (!user) {
      try {
        const created = await User.create({
          email: normalizedEmail,
          googleId: sub,
          isVerified: true,
          avatarSeed: crypto.randomBytes(8).toString("hex"),
        });
        return buildLoginResponse(created);
      } catch (err) {
        if (err?.code !== 11000) throw err;

        // Another request may have created this exact Google account.
        const raced = await User.findOne({ googleId: sub });
        if (raced) {
          await assertLoginNotBanned(raced);
          return buildLoginResponse(raced);
        }
        // Otherwise loop and resolve by email.
        continue;
      }
    }

    // A different Google identity is already attached — never overwrite it.
    if (user.googleId && user.googleId !== sub) {
      console.warn(`[GoogleAuth] googleId mismatch for user ${user._id}`);
      throw httpError(GOOGLE_CONFLICT_MESSAGE, 409);
    }

    await assertLoginNotBanned(user);

    if (user.googleId === sub) {
      return buildLoginResponse(user);
    }

    if (user.isVerified) {
      const linked = await linkVerifiedGoogleUser(user, sub);
      return buildLoginResponse(linked);
    }

    const neutralized = await neutralizeUnverifiedGoogleUser(user, sub);
    return buildLoginResponse(neutralized);
  }

  throw httpError(GOOGLE_CONFLICT_MESSAGE, 409);
};

/**
 * Verifies an email using the token from the verification link.
 * Token is single-use — cleared immediately after verification.
 * @param {string} token - raw hex token from query param
 * @returns {{ message: string }}
 */
export const verifyEmail = async (token) => {
  const user = await User.findOne({
    verificationToken: token,
    verificationTokenExpires: { $gt: new Date() }, // not expired
  });

  if (!user) {
    const err = new Error("Verification link is invalid or has expired.");
    err.statusCode = 400;
    throw err;
  }

  user.isVerified = true;
  user.verificationToken = undefined;
  user.verificationTokenExpires = undefined;
  await user.save();

  // Cancel the pending auto-delete timer for this user
  cancelVerificationTimer(user._id);

  return { message: "Email verified successfully. You can now log in." };
};

/**
 * Resends a verification email.
 * Returns the same message regardless of whether the email exists
 * to prevent account enumeration.
 * @param {string} email
 * @returns {{ message: string }}
 */
export const resendVerification = async (email) => {
  const GENERIC_RESPONSE = {
    message: "If that email is registered and unverified, a new link has been sent.",
  };

  const user = await findUserByEmail(email);

  // Silently ignore unknown emails (including already-deleted accounts) or already-verified accounts
  if (!user || user.isVerified) {
    return GENERIC_RESPONSE;
  }

  const { token, expires } = generateVerificationToken();
  user.verificationToken = token;
  user.verificationTokenExpires = expires;
  await user.save();

  // Fire-and-forget — don't block or fail the response on email delivery.
  sendVerificationEmail(user.email, token).catch((err) => {
    console.error("[emailService] Failed to resend verification email:", err.message);
  });

  // Cancel any existing timer and start a fresh 5-minute window
  const userId = user._id.toString();
  const existing = verificationTimers.get(userId);
  if (existing) {
    clearTimeout(existing);
    verificationTimers.delete(userId);
  }
  const timer = setTimeout(async () => {
    verificationTimers.delete(userId);
    const stale = await User.findById(userId);
    if (stale && !stale.isVerified) {
      await User.findByIdAndDelete(userId);
      console.log(`[Auth] Deleted unverified account (after resend): ${user.email}`);
    }
  }, CLEANUP_DELAY_MS);
  verificationTimers.set(userId, timer);

  return GENERIC_RESPONSE;
};

/**
 * Sends a password reset link to the given email.
 * Always returns a generic message to prevent email enumeration.
 * @param {string} email
 * @returns {{ message: string }}
 */
export const forgotPassword = async (email) => {
  const GENERIC_RESPONSE = {
    message: "If that email exists, a reset link has been sent.",
  };

  const user = await findUserByEmail(email);
  // Silently ignore unknown emails to prevent enumeration
  if (!user) return GENERIC_RESPONSE;

  const rawToken = crypto.randomBytes(32).toString("hex");
  const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");

  user.passwordResetToken = hashedToken;
  user.passwordResetExpires = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes
  await user.save();

  const resetUrl = `${env.APP_URL}/reset-password?token=${rawToken}`;

  // Fire-and-forget — don't block the response on email delivery
  sendPasswordResetEmail(user.email, resetUrl).catch((err) => {
    console.error("[emailService] Failed to send password reset email:", err.message);
  });

  return GENERIC_RESPONSE;
};

/**
 * Resets a user's password using the raw token from the reset link.
 * @param {string} rawToken - raw hex token from URL query param
 * @param {string} newPassword
 * @returns {{ message: string }}
 */
export const resetPassword = async (rawToken, newPassword) => {
  const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");

  const user = await User.findOne({
    passwordResetToken: hashedToken,
    passwordResetExpires: { $gt: new Date() },
  });

  if (!user) {
    const err = new Error("Reset link is invalid or has expired");
    err.statusCode = 400;
    throw err;
  }

  if (!newPassword || newPassword.length < 8) {
    const err = new Error("Password must be at least 8 characters");
    err.statusCode = 400;
    throw err;
  }

  user.password = await bcrypt.hash(newPassword, SALT_ROUNDS);
  user.passwordResetToken = null;
  user.passwordResetExpires = null;
  await user.save();

  return { message: "Password reset successfully. You can now log in." };
};
