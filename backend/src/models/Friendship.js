import mongoose from "mongoose";

/**
 * Friendship — a relationship between two users that may have started during
 * an active chat. It stores ONLY the friendship metadata (who, when, and which
 * conversation it started in). It never stores messages or any chat history;
 * messages remain encrypted and are deleted by the existing cleanup timers.
 *
 * Status lifecycle:
 *   pending  → accepted
 *   pending  → deleted (declined, cancelled, or TTL-expired)
 *
 * pairKey is the two user IDs sorted and joined with "_", which guarantees a
 * single document per unordered pair (A↔B == B↔A) via a unique index. userA
 * and userB are stored in that same sorted order so the two compound indexes
 * below cover both directions consistently.
 */
const friendshipSchema = new mongoose.Schema(
  {
    userA: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    userB: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    pairKey: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "accepted"],
      default: "pending",
    },
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // The conversation in which the request was sent. Used only to verify that
    // the chat is still active when the request is answered — no message data
    // is ever copied here.
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Conversation",
      required: true,
    },
    acceptedAt: {
      type: Date,
      default: null,
    },
    // Per-side opt-in for "friend came online" pushes. Each side controls its
    // own alerts: notifyOnlineA means userA gets a push when userB comes online,
    // and notifyOnlineB means userB gets a push when userA comes online.
    //
    // On by default for every new friendship. Existing friendships are covered
    // by scripts/enableFriendOnlineNotify.js, and the per-user master switch on
    // the User model can still silence all of them.
    notifyOnlineA: {
      type: Boolean,
      default: true,
    },
    notifyOnlineB: {
      type: Boolean,
      default: true,
    },
    // While pending this is set to now + 10 minutes. The TTL index below
    // deletes stale pending requests automatically. On accept this field is
    // unset so accepted friendships never expire.
    //
    // No path-level `default` here: Mongoose applies path defaults when
    // hydrating a document, which would make an accepted document (where the
    // field was $unset) appear to have an expiry again. The pre-validate hook
    // below supplies the value only for pending documents that are saved.
    pendingExpiresAt: {
      type: Date,
    },
  },
  { timestamps: true }
);

// Pending friendships get a 10-minute TTL; accepted ones never expire.
// (findOneAndUpdate accept paths $unset the field explicitly and do not run
// document middleware, so both mechanisms are intentional.)
friendshipSchema.pre("validate", function () {
  if (this.status === "pending") {
    if (!this.pendingExpiresAt) {
      this.pendingExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
    }
  } else {
    this.pendingExpiresAt = undefined;
  }
});

// Exactly one friendship document per unordered pair.
friendshipSchema.index({ pairKey: 1 }, { unique: true });

// TTL: documents are removed once pendingExpiresAt is in the past.
// Accepted documents have the field unset and are therefore never expired.
friendshipSchema.index({ pendingExpiresAt: 1 }, { expireAfterSeconds: 0 });

// Efficient "friends of this user with this status" lookups in both directions.
friendshipSchema.index({ userA: 1, status: 1 });
friendshipSchema.index({ userB: 1, status: 1 });

const Friendship = mongoose.model("Friendship", friendshipSchema);

export default Friendship;
