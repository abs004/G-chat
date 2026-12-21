import mongoose from "mongoose";
import Conversation from "../models/Conversation.js";

export const CONVERSATION_NOT_FOUND_MESSAGE = "Conversation not found";

/**
 * Typed error for a conversation that is missing, inactive (when required),
 * or not visible to the caller. Deliberately identical in every case so
 * callers cannot distinguish them.
 */
export class ConversationAccessError extends Error {
  constructor() {
    super(CONVERSATION_NOT_FOUND_MESSAGE);
    this.name = "ConversationAccessError";
    this.statusCode = 404;
  }
}

/**
 * Verifies that `userId` is a participant of `conversationId` and returns the
 * lean conversation document (`_id`, `participants`, `isActive`).
 *
 * Missing, malformed, inactive (when `requireActive` is true), and
 * non-participant conversations all throw the same ConversationAccessError.
 *
 * @param {string|import("mongoose").Types.ObjectId} userId
 * @param {string|import("mongoose").Types.ObjectId} conversationId
 * @param {{ requireActive?: boolean }} [options]
 * @returns {Promise<{ _id: import("mongoose").Types.ObjectId, participants: import("mongoose").Types.ObjectId[], isActive: boolean }>}
 */
export const assertConversationParticipant = async (
  userId,
  conversationId,
  { requireActive = false } = {}
) => {
  const callerId = userId?.toString();
  const conversationKey = conversationId?.toString();

  if (
    !callerId ||
    !conversationKey ||
    !mongoose.isValidObjectId(conversationKey)
  ) {
    throw new ConversationAccessError();
  }

  let conversation;
  try {
    conversation = await Conversation.findById(conversationKey)
      .select("participants isActive")
      .lean();
  } catch (err) {
    if (err?.name === "CastError") throw new ConversationAccessError();
    throw err;
  }

  if (!conversation) throw new ConversationAccessError();
  if (requireActive && !conversation.isActive) {
    throw new ConversationAccessError();
  }

  const isParticipant = conversation.participants.some(
    (participant) => participant.toString() === callerId
  );
  if (!isParticipant) throw new ConversationAccessError();

  return conversation;
};
