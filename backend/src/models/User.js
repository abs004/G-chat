import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: [true, "Email is required"],
      unique: true,
      lowercase: true,
      trim: true,
    },
    password: {
      type: String,
      required: [true, "Password is required"],
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    verificationToken: String,
    verificationTokenExpires: Date,
    hasAcceptedTerms: {
      type: Boolean,
      default: false,
    },
    avatarSeed: {
      type: String,
      default: "default",
    },
    // ── Ban / Admin ──────────────────────────────────────────────────────────
    isBanned: {
      type: Boolean,
      default: false,
    },
    // null = permanent ban; a Date = ban lifts at that time
    banExpiresAt: {
      type: Date,
      default: null,
    },
    banReason: {
      type: String,
      default: null,
    },
    isAdmin: {
      type: Boolean,
      default: false,
    },
    // ── Password Reset ───────────────────────────────────────────────────────
    passwordResetToken: {
      type: String,
      default: null,
    },
    passwordResetExpires: {
      type: Date,
      default: null,
    },
    // ── Ban History ──────────────────────────────────────────────────────────
    banHistory: [
      {
        duration: { type: String }, // "1d", "7d", "permanent"
        reason: { type: String },   // optional note
        bannedAt: { type: Date, default: Date.now },
      },
    ],
    // ── Nickname ─────────────────────────────────────────────────────────────
    nickname: {
      type: String,
      default: null,
      maxlength: 20,
    },
    // Lowercased version used for case-insensitive uniqueness checks.
    // The sparse index below allows many null values while enforcing
    // uniqueness for any non-null value.
    nicknameNormalized: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);

// Sparse unique index: null values are excluded, so multiple users may have
// no nickname, but every set nickname must be unique (case-insensitively via
// the normalized field).
userSchema.index(
  { nicknameNormalized: 1 },
  { unique: true, sparse: true }
);

const User = mongoose.model("User", userSchema);

export default User;
