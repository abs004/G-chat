import Message from "../models/Message.js";
import { decryptMessage } from "../utils/crypto.js";
import { maskProfanity } from "../utils/profanity.js";
import { toClientReactions } from "../config/reactions.js";
import { assertConversationParticipant } from "./conversationAccessService.js";

/**
 * Fetches all messages for a conversation and its active status.
 *
 * Only conversation participants may read the history. Reading remains
 * allowed after the conversation ends so participants can review history
 * within the retention window.
 *
 * `viewerId` is also used to shape each message's reactions for the requester
 * ({ emoji, mine }); no reaction user identifiers are returned.
 *
 * @param {string} conversationId
 * @param {string} viewerId
 * @returns {{ messages: Message[], isActive: boolean }}
 * @throws {import("./conversationAccessService.js").ConversationAccessError}
 *   with statusCode 404 if conversation is missing or not readable by viewer
 */
export const getConversationMessages = async (conversationId, viewerId) => {
  const conversation = await assertConversationParticipant(
    viewerId,
    conversationId,
    { requireActive: false }
  );

  const messages = await Message.find({
    conversation: conversationId,
    // `$ne` also matches older documents that predate the field.
    deletedByUser: { $ne: true },
  }).sort({
    createdAt: 1,
  });

  const decryptedMessages = messages.map(msg => {
    const obj = msg.toObject();
    // Mask on read as a second line of defence (e.g. rows stored before
    // masking existed). Masking is idempotent, so already-masked text is
    // returned unchanged.
    obj.content = maskProfanity(decryptMessage(obj.content));
    if (obj.replyTo && obj.replyTo.content) {
      obj.replyTo.content = maskProfanity(decryptMessage(obj.replyTo.content));
    }
    // Old documents without the field load as an empty array.
    obj.reactions = toClientReactions(obj.reactions, viewerId);
    return obj;
  });

  return { messages: decryptedMessages, isActive: conversation.isActive };
};
