import Message from "../models/Message.js";
import Conversation from "../models/Conversation.js";
import { decryptMessage } from "../utils/crypto.js";
import { maskProfanity } from "../utils/profanity.js";
import { toClientReactions } from "../config/reactions.js";

/**
 * Fetches all messages for a conversation and its active status.
 *
 * `viewerId` is used only to shape each message's reactions for the requester
 * ({ emoji, mine }); no reaction user identifiers are returned.
 *
 * @param {string} conversationId
 * @param {string} viewerId
 * @returns {{ messages: Message[], isActive: boolean }}
 * @throws {Error} with statusCode 404 if conversation not found
 */
export const getConversationMessages = async (conversationId, viewerId) => {
  const conversation = await Conversation.findById(conversationId);
  if (!conversation) {
    const err = new Error("Conversation not found");
    err.statusCode = 404;
    throw err;
  }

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
