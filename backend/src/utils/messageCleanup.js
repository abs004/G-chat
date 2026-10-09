import Message from "../models/Message.js";
import Conversation from "../models/Conversation.js";

const reportedConversations = new Set();

export const deleteConversationMessages = async (conversationId) => {
  if (!conversationId) return;
  try {
    const result = await Message.deleteMany({ conversation: conversationId });
    console.log(`[messageCleanup] Deleted ${result.deletedCount} messages for conversation ${conversationId}`);
  } catch (error) {
    console.error(`[messageCleanup] Failed to delete messages for conversation ${conversationId}:`, error.message);
  }
};

const deletionTimers = new Map();
const DELETION_DELAY_MS = 5 * 60 * 1000;

export const scheduleMessageDeletion = (conversationId) => {
  if (!conversationId) return;

  const key = conversationId.toString();

  // ✅ Skip if this conversation has been reported
  if (reportedConversations.has(key)) {
    console.log(`[messageCleanup] Skipping deletion for reported conversation ${key}`);
    return;
  }

  if (deletionTimers.has(key)) {
    clearTimeout(deletionTimers.get(key));
    deletionTimers.delete(key);
  }

  const timer = setTimeout(async () => {
    deletionTimers.delete(key);
    await deleteConversationMessages(conversationId);
    try {
      const conversation = await Conversation.findById(conversationId);
      if (conversation && !conversation.reported) {
        await Conversation.findByIdAndDelete(conversationId);
        console.log(`[messageCleanup] Deleted conversation ${key}`);
      }
    } catch (err) {
      console.error(`[messageCleanup] Failed to delete conversation ${key}:`, err.message);
    }
  }, DELETION_DELAY_MS);

  deletionTimers.set(key, timer);

  Conversation.findByIdAndUpdate(conversationId, {
    deletionScheduledAt: new Date(),
  }).catch((err) => {
    console.error(`[messageCleanup] Failed to stamp deletionScheduledAt for ${key}:`, err.message);
  });

  console.log(`[messageCleanup] Deletion scheduled in 15 min for conversation ${key}`);
};

export const cancelMessageDeletion = (conversationId) => {
  if (!conversationId) return false;

  const key = conversationId.toString();

  if (!deletionTimers.has(key)) return false;

  clearTimeout(deletionTimers.get(key));
  deletionTimers.delete(key);

  console.log(`[messageCleanup] Deletion cancelled for conversation ${key} (report filed)`);
  return true;
};

// ✅ Defined after cancelMessageDeletion so it can reference it
export const markConversationReported = (conversationId) => {
  reportedConversations.add(conversationId.toString());
  cancelMessageDeletion(conversationId);
};

export const scheduleReportedMessageDeletion = (conversationId) => {
  if (!conversationId) return;

  const key = conversationId.toString();
  // Temporarily set to 15 seconds for testing
  const WEEK_MS = 15 * 1000; // 7 * 24 * 60 * 60 * 1000;

  if (deletionTimers.has(key)) {
    clearTimeout(deletionTimers.get(key));
    deletionTimers.delete(key);
  }

  const timer = setTimeout(async () => {
    deletionTimers.delete(key);
    await deleteConversationMessages(conversationId);
    try {
      await Conversation.findByIdAndDelete(conversationId);
      console.log(`[messageCleanup] Deleted reported conversation ${key} after 1 week`);
    } catch (err) {
      console.error(`[messageCleanup] Failed to delete reported conversation ${key}:`, err.message);
    }
  }, WEEK_MS);

  deletionTimers.set(key, timer);

  // Set the retention date for admins to know how long it's available
  Conversation.findByIdAndUpdate(conversationId, {
    retainUntil: new Date(Date.now() + WEEK_MS),
  }).catch((err) => {
    console.error(`[messageCleanup] Failed to stamp retainUntil for ${key}:`, err.message);
  });

  // Remove from reported set so that if another report somehow comes in,
  // it can behave normally, though this is primarily for clean state.
  reportedConversations.delete(key);

  console.log(`[messageCleanup] Deletion scheduled in 1 week for reported conversation ${key}`);
};