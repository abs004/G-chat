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
  lastNotifiedAt: {
    type: Date,
    default: null,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

// Fast lookup by userId (unique index already handles this, but explicit for clarity)
pushSubscriptionSchema.index({ userId: 1 });

const PushSubscription = mongoose.model("PushSubscription", pushSubscriptionSchema);

export default PushSubscription;
