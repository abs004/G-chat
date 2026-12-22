import mongoose from "mongoose";

/**
 * Stores browser push subscriptions per user.
 * One subscription per user — upserted on save so re-subscribing
 * (e.g. after clearing browser data) refreshes the endpoint.
 */
const pushSubscriptionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
    unique: true, // one sub per user
  },
  subscription: {
    type: Object,
    required: true,
    // Stores the full browser PushSubscription: { endpoint, keys: { p256dh, auth } }
  },
  // True when this browser is no longer subscribed (logout or the same browser
  // endpoint was claimed by another account). The document is kept so pause
  // settings survive; a later save reattaches it. Missing/legacy = false.
  detached: {
    type: Boolean,
    default: false,
  },
  lastNotifiedAt: {
    type: Date,
    default: null,
  },
  // Durable per-recipient cooldown for Campus Thread message pushes. Stored on
  // the subscription row so concurrent sends and restarts cannot double-send.
  lastThreadPushAt: {
    type: Date,
    default: null,
  },
  // Separate durable cooldown for admin-only announcements (postedInAdminOnly),
  // which bypass the normal cooldown but keep their own shorter window.
  lastThreadAnnouncementPushAt: {
    type: Date,
    default: null,
  },
  // ── Notification pause ────────────────────────────────────────────────────
  // A user is paused when pausedForever is true OR pausedUntil is in the
  // future. Existing documents that predate these fields have neither value
  // and are treated as active; no migration is needed.
  pausedUntil: {
    type: Date,
    default: null,
  },
  pausedForever: {
    type: Boolean,
    default: false,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

// Fast lookup by userId (unique index already handles this, but explicit for clarity)
pushSubscriptionSchema.index({ userId: 1 });

// Non-unique: several saves may briefly reference the same browser endpoint and
// handleSaveSubscription removes stale documents owned by another user.
pushSubscriptionSchema.index({ "subscription.endpoint": 1 });

const PushSubscription = mongoose.model("PushSubscription", pushSubscriptionSchema);

export default PushSubscription;
