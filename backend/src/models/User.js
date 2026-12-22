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
      // Google-only accounts have no password. The field stays required for
      // every account that does not have a Google identity linked.
      required: function () {
        return !this.googleId;
      },
    },
    // Google's stable subject ("sub") claim. No default/null: accounts without
    // Google Sign-In must not store the field at all so the partial unique
    // index below only covers real links.
    googleId: {
      type: String,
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
    // Optional DiceBear adventurer 7.x overrides. A missing or empty object
    // means every category stays seed-generated (legacy behaviour).
    avatarOptions: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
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
    // When true, the user is hidden from friends' online indicators and no
    // "friend is online" push is sent about them.
    appearOffline: {
      type: Boolean,
      default: false,
    },
    // Master switch for "friend came online" pushes RECEIVED by this user.
    // The per-friendship notifyOnlineA/B flags still apply; this switch can
    // silence all of them at once. Defaults on; older documents without the
    // field are treated as on.
    friendOnlineNotifications: {
      type: Boolean,
      default: true,
    },
    // ── Campus Thread restrictions ───────────────────────────────────────────
    // Admin-controlled thread ban: blocks both reading and posting.
    threadBanned: {
      type: Boolean,
      default: false,
    },
    // Admin-controlled thread mute: a future date blocks posting but still
    // allows reading. null/absent means not muted.
    threadMutedUntil: {
      type: Date,
      default: null,
    },
    // Recipient opt-out for Campus Thread message pushes. Missing/legacy
    // documents are treated as enabled (anything other than explicit false).
    threadNotifications: {
      type: Boolean,
      default: true,
    },
    // Recipient opt-out for friend requests that originate from a thread
    // message. Existing 1v1-chat requests are unaffected.
    threadFriendRequestsOptOut: {
      type: Boolean,
      default: false,
    },
    // Last time this user was caught up with Campus Thread. Missing/null means
    // "caught up": the first unread check initializes it to now and reports no
    // unread, so legacy messages do not create a permanent dot.
    threadLastReadAt: {
      type: Date,
      default: null,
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
    // A partial unique index (below) ensures uniqueness only when this field
    // is a string — null values (no nickname yet) are excluded from the index
    // entirely, so many users can register without a nickname without conflict.

    nicknameNormalized: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);

// Partial unique index: only documents where nicknameNormalized is a string
// are included in the index. Documents with null (or no nickname) are excluded
// entirely, so many users can have no nickname while every actual nickname
// remains case-insensitively unique (via the lowercased normalized field).
//
// NOTE: `sparse: true` is NOT sufficient here because our field has
// `default: null`, meaning every new document stores the field explicitly as
// null. A sparse index only ignores *absent* fields; a partial filter on
// $type:"string" correctly ignores null values too.
//
// IMPORTANT – When deploying to production for the first time, run the
// migration script `scripts/migrateNicknameIndex.js` which drops the old
// `nicknameNormalized_1` index (if it exists) and creates this correct one.
userSchema.index(
  { nicknameNormalized: 1 },
  {
    unique: true,
    partialFilterExpression: { nicknameNormalized: { $type: "string" } },
    name: "nicknameNormalized_partial_unique",
  }
);

// Only documents that actually have a string googleId participate. Accounts
// without Google Sign-In have no googleId field at all, so they never collide.
userSchema.index(
  { googleId: 1 },
  {
    unique: true,
    partialFilterExpression: { googleId: { $type: "string" } },
    name: "googleId_partial_unique",
  }
);

const User = mongoose.model("User", userSchema);

export default User;
