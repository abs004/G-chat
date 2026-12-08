import mongoose from "mongoose";
import { THREAD_DECLINE_MEMORY_MS } from "../config/thread.js";

/**
 * ThreadFriendRequestDecline — short-lived memory of a declined Campus Thread
 * friend request.
 *
 * The friendship document itself is deleted when a request is declined (the
 * original behavior), so this separate directional record remembers the
 * decline without exposing it. While it exists, the same sender cannot create
 * another thread request to the same recipient.
 *
 * `sender` / `recipient` are directional on purpose: if the recipient later
 * decides to send a request the other way, that is a new action and is not
 * blocked by the sender's declined attempt.
 *
 * The TTL index removes the record after ~30 days.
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
    declinedAt: {
      type: Date,
      default: Date.now,
    },
    expiresAt: {
      type: Date,
      required: true,
      default: () => new Date(Date.now() + THREAD_DECLINE_MEMORY_MS),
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
