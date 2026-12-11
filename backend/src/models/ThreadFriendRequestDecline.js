import mongoose from "mongoose";
import { THREAD_DECLINE_STRIKE_WINDOW_MS } from "../config/thread.js";

/**
 * ThreadFriendRequestDecline — directional, server-only memory of declines for
 * Campus Thread friend requests.
 *
 * The friendship document itself is deleted when a request is declined, so
 * this separate record keeps the strike state without exposing it.
 *
 * `sender` / `recipient` are directional on purpose: if the recipient later
 * decides to send a request the other way, that is a new action and is not
 * affected by the sender's declined attempt.
 *
 * Rules (see config/thread.js):
 *   - the first decline is strike 1 and does NOT block;
 *   - a second decline within the strike window sets `blockedUntil` (5 days);
 *   - after the block ends the next decline starts again at strike 1;
 *   - a strike older than the strike window also starts again at strike 1.
 *
 * The TTL index removes stale records. `expiresAt` always covers both the
 * strike window and any active block, so a block can never be lifted early by
 * TTL cleanup (the request check still compares `blockedUntil` to now).
 */
const threadFriendRequestDeclineSchema = new mongoose.Schema(
  {
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // `${sender}_${recipient}` so the pair is directional and unique.
    pairKey: {
      type: String,
      required: true,
    },
    // Number of declines counted in the current strike window.
    strikeCount: {
      type: Number,
      default: 1,
      min: 1,
    },
    // Time of the most recent decline. Also the start of the strike window.
    declinedAt: {
      type: Date,
      default: Date.now,
    },
    // Set only when strikeCount reaches the threshold.
    blockedUntil: {
      type: Date,
      default: null,
    },
    // TTL: must outlive both the strike window and any active block.
    expiresAt: {
      type: Date,
      required: true,
      default: () =>
        new Date(Date.now() + THREAD_DECLINE_STRIKE_WINDOW_MS),
    },
  },
  { timestamps: true }
);

threadFriendRequestDeclineSchema.index({ pairKey: 1 }, { unique: true });
threadFriendRequestDeclineSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
threadFriendRequestDeclineSchema.index({ sender: 1, recipient: 1, expiresAt: 1 });

const ThreadFriendRequestDecline = mongoose.model(
  "ThreadFriendRequestDecline",
  threadFriendRequestDeclineSchema
);

export default ThreadFriendRequestDecline;
