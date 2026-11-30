import Message from "../models/Message.js";
import Conversation from "../models/Conversation.js";
import Report from "../models/Report.js";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const DELETION_DELAY_MS = 5 * MINUTE_MS;
export const REPORT_RETENTION_MS = 7 * DAY_MS;
export const SOFT_DELETE_RETENTION_MS = 30 * DAY_MS;

const SOFT_DELETE_PURGE_INTERVAL_MS = 6 * HOUR_MS;

const DELETION_DELAY_LABEL = `${Math.round(DELETION_DELAY_MS / MINUTE_MS)} min`;
const REPORT_RETENTION_LABEL = `${Math.round(REPORT_RETENTION_MS / DAY_MS)} days`;
const SOFT_DELETE_RETENTION_LABEL = `${Math.round(SOFT_DELETE_RETENTION_MS / DAY_MS)} days`;

const deletionTimers = new Map();
let softDeletePurgeTimer = null;

const conversationKey = (conversationId) => conversationId?.toString();

const getConversation = (conversationId) =>
  Conversation.findById(conversationId).select("reported retainUntil").lean();

const hasPendingReport = async (conversationId) =>
  Boolean(await Report.exists({ conversationId, status: "pending" }));

const hasAnyMessage = async (conversationId) =>
  Boolean(await Message.exists({ conversation: conversationId }));

/**
 * Deletes a conversation shell only when it has no messages left. This keeps
 * moderation evidence reachable while still removing empty shells.
 */
const deleteConversationIfEmpty = async (conversationId) => {
  if (await hasAnyMessage(conversationId)) return false;

  await Conversation.findByIdAndDelete(conversationId);
  return true;
};

/**
 * Deletes messages for a conversation.
 *
 * By default, reported conversations are skipped and user-soft-deleted rows
 * are retained. The reviewed-report purge opts into both overrides so it can
 * remove all evidence after the admin retention window.
 */
export const deleteConversationMessages = async (
  conversationId,
  { includeSoftDeleted = false, ignoreReported = false } = {}
) => {
  if (!conversationId) return { deletedCount: 0, skipped: false };

  try {
    // DB-backed check: the in-memory report set did not survive restarts.
    if (!ignoreReported) {
      const conversation = await getConversation(conversationId);
      if (conversation?.reported) {
        console.log(`[messageCleanup] Skipping deletion for reported conversation ${conversationId}`);
        return { deletedCount: 0, skipped: true };
      }
    }

    const filter = { conversation: conversationId };
    if (!includeSoftDeleted) {
      // `$ne` also matches older documents without the field.
      filter.deletedByUser = { $ne: true };
    }

    const result = await Message.deleteMany(filter);
    console.log(`[messageCleanup] Deleted ${result.deletedCount} messages for conversation ${conversationId}`);
    return { deletedCount: result.deletedCount, skipped: false };
  } catch (error) {
    console.error(`[messageCleanup] Failed to delete messages for conversation ${conversationId}:`, error.message);
    return { deletedCount: 0, skipped: false, error };
  }
};

/**
 * Purges soft-deleted messages once they are older than the 30-day retention
 * window. Conversations with a pending report are left untouched so moderation
 * evidence is never removed before review.
 */
export const purgeExpiredSoftDeletedMessages = async () => {
  const cutoff = new Date(Date.now() - SOFT_DELETE_RETENTION_MS);

  try {
    const expired = await Message.find({
      deletedByUser: true,
      deletedAt: { $lt: cutoff },
    })
      .select("_id conversation")
      .lean();

    if (expired.length === 0) {
      return { deletedCount: 0, conversationsRemoved: 0 };
    }

    const conversationIds = [
      ...new Set(
        expired
          .map((message) => conversationKey(message.conversation))
          .filter(Boolean)
      ),
    ];

    const protectedIds = new Set();
    if (conversationIds.length > 0) {
      const pendingReports = await Report.find({
        conversationId: { $in: conversationIds },
        status: "pending",
      })
        .select("conversationId")
        .lean();

      for (const report of pendingReports) {
        protectedIds.add(conversationKey(report.conversationId));
      }
    }

    const deletableIds = expired
      .filter((message) => !protectedIds.has(conversationKey(message.conversation)))
      .map((message) => message._id);

    let deletedCount = 0;
    if (deletableIds.length > 0) {
      const result = await Message.deleteMany({ _id: { $in: deletableIds } });
      deletedCount = result.deletedCount;
    }

    let conversationsRemoved = 0;
    for (const conversationId of conversationIds) {
      if (await deleteConversationIfEmpty(conversationId)) {
        conversationsRemoved += 1;
      }
    }

    console.log(
      `[messageCleanup] Purged ${deletedCount} soft-deleted message(s) older than ${SOFT_DELETE_RETENTION_LABEL}`
    );
    return { deletedCount, conversationsRemoved };
  } catch (error) {
    console.error("[messageCleanup] Failed to purge expired soft-deleted messages:", error.message);
    return { deletedCount: 0, conversationsRemoved: 0, error };
  }
};

/**
 * Schedules the ordinary 5-minute cleanup after a chat ends. Reported
 * conversations are skipped using the current database state.
 */
export const scheduleMessageDeletion = async (conversationId) => {
  if (!conversationId) return;

  const key = conversationKey(conversationId);

  try {
    const conversation = await getConversation(conversationId);
    if (conversation?.reported) {
      console.log(`[messageCleanup] Skipping deletion for reported conversation ${key}`);
      return;
    }
  } catch (err) {
    console.error(`[messageCleanup] Failed to check report state for ${key}:`, err.message);
    return;
  }

  if (deletionTimers.has(key)) {
    clearTimeout(deletionTimers.get(key));
    deletionTimers.delete(key);
  }

  const timer = setTimeout(async () => {
    deletionTimers.delete(key);
    try {
      // Re-check at fire time: a report may have been filed while waiting.
      const conversation = await getConversation(conversationId);
      if (conversation?.reported) {
        console.log(`[messageCleanup] Skipping deletion for reported conversation ${key}`);
        return;
      }

      await deleteConversationMessages(conversationId);
      await deleteConversationIfEmpty(conversationId);
    } catch (err) {
      console.error(`[messageCleanup] Failed to delete conversation ${key}:`, err.message);
    }
  }, DELETION_DELAY_MS);

  timer.unref?.();
  deletionTimers.set(key, timer);

  Conversation.findByIdAndUpdate(conversationId, {
    deletionScheduledAt: new Date(),
  }).catch((err) => {
    console.error(`[messageCleanup] Failed to stamp deletionScheduledAt for ${key}:`, err.message);
  });

  console.log(`[messageCleanup] Deletion scheduled in ${DELETION_DELAY_LABEL} for conversation ${key}`);
};

export const cancelMessageDeletion = (conversationId) => {
  if (!conversationId) return false;

  const key = conversationKey(conversationId);

  if (!deletionTimers.has(key)) return false;

  clearTimeout(deletionTimers.get(key));
  deletionTimers.delete(key);

  console.log(`[messageCleanup] Deletion cancelled for conversation ${key} (report filed)`);
  return true;
};

export const markConversationReported = (conversationId) => {
  if (!conversationId) return;

  // The DB's `conversation.reported` flag is now the source of truth; this only
  // cancels a timer that was already scheduled before the report was filed.
  cancelMessageDeletion(conversationId);
};

/**
 * Purges a reviewed/dismissed reported conversation. This is the only path
 * that deletes soft-deleted messages, and it runs only after the report is no
 * longer pending.
 */
export const purgeReportedConversation = async (conversationId) => {
  if (!conversationId) return { purged: false };

  try {
    if (await hasPendingReport(conversationId)) {
      console.log(`[messageCleanup] Skipping purge for conversation ${conversationId}: report still pending`);
      return { purged: false };
    }

    const deletion = await deleteConversationMessages(conversationId, {
      includeSoftDeleted: true,
      ignoreReported: true,
    });
    if (deletion.error) {
      return { purged: false, error: deletion.error };
    }

    await Conversation.findByIdAndDelete(conversationId);

    console.log(
      `[messageCleanup] Deleted reported conversation ${conversationId} after ${REPORT_RETENTION_LABEL}`
    );
    return { purged: true };
  } catch (err) {
    console.error(`[messageCleanup] Failed to purge reported conversation ${conversationId}:`, err.message);
    return { purged: false, error: err };
  }
};

/**
 * Schedules the reviewed-report purge. `purgeAt` lets startup restore the
 * original retainUntil instead of extending the retention window.
 */
export const scheduleReportedMessageDeletion = (conversationId, { purgeAt } = {}) => {
  if (!conversationId) return;

  const key = conversationKey(conversationId);
  const effectivePurgeAt =
    purgeAt instanceof Date ? purgeAt : new Date(Date.now() + REPORT_RETENTION_MS);
  const delay = Math.max(0, effectivePurgeAt.getTime() - Date.now());

  if (deletionTimers.has(key)) {
    clearTimeout(deletionTimers.get(key));
    deletionTimers.delete(key);
  }

  const timer = setTimeout(async () => {
    deletionTimers.delete(key);
    await purgeReportedConversation(conversationId);
  }, delay);

  timer.unref?.();
  deletionTimers.set(key, timer);

  if (!purgeAt) {
    // Set the retention date for admins to know how long it is available.
    Conversation.findByIdAndUpdate(conversationId, {
      retainUntil: effectivePurgeAt,
    }).catch((err) => {
      console.error(`[messageCleanup] Failed to stamp retainUntil for ${key}:`, err.message);
    });
  }

  const label = purgeAt
    ? `at ${effectivePurgeAt.toISOString()}`
    : `in ${REPORT_RETENTION_LABEL}`;
  console.log(`[messageCleanup] Deletion scheduled ${label} for reported conversation ${key}`);
};

/**
 * Restores cleanup work after a restart:
 * - ended conversations that still have messages get the 5-minute cleanup;
 * - reviewed/dismissed reports get their original retainUntil purge restored;
 * - empty ended conversation shells are removed.
 */
export const resumePendingCleanups = async () => {
  try {
    const endedConversations = await Conversation.find({ isActive: false })
      .select("_id reported")
      .lean();

    for (const conversation of endedConversations) {
      const conversationId = conversation._id;
      const hasMessages = await Message.exists({ conversation: conversationId });

      if (!hasMessages) {
        await Conversation.findByIdAndDelete(conversationId);
        continue;
      }

      // Reported conversations are either pending evidence or handled by the
      // reviewed-report pass below.
      if (conversation.reported) continue;

      await scheduleMessageDeletion(conversationId);
    }

    const reviewedReports = await Report.find({
      status: { $in: ["reviewed", "dismissed"] },
    })
      .select("conversationId")
      .lean();

    const reviewedConversationIds = [
      ...new Set(
        reviewedReports
          .map((report) => conversationKey(report.conversationId))
          .filter(Boolean)
      ),
    ];

    if (reviewedConversationIds.length > 0) {
      const reviewedConversations = await Conversation.find({
        _id: { $in: reviewedConversationIds },
      })
        .select("_id retainUntil")
        .lean();

      for (const conversation of reviewedConversations) {
        if (!conversation.retainUntil) {
          // Missing retention stamp (e.g. an interrupted write): restore the
          // normal 7-day window instead of orphaning the conversation.
          scheduleReportedMessageDeletion(conversation._id);
          continue;
        }

        scheduleReportedMessageDeletion(conversation._id, {
          purgeAt: conversation.retainUntil,
        });
      }
    }

    console.log(
      `[messageCleanup] Resumed cleanup for ${endedConversations.length} ended conversation(s)`
    );
  } catch (err) {
    console.error("[messageCleanup] Failed to resume pending cleanups:", err.message);
  }
};

/**
 * Starts the recurring 30-day soft-delete purge and runs startup recovery.
 */
export const startMessageCleanupJobs = async () => {
  await resumePendingCleanups();
  await purgeExpiredSoftDeletedMessages();

  if (softDeletePurgeTimer) {
    clearInterval(softDeletePurgeTimer);
  }

  softDeletePurgeTimer = setInterval(() => {
    purgeExpiredSoftDeletedMessages().catch((err) => {
      console.error("[messageCleanup] Soft-delete purge failed:", err.message);
    });
  }, SOFT_DELETE_PURGE_INTERVAL_MS);

  softDeletePurgeTimer.unref?.();

  console.log(
    `[messageCleanup] Soft-delete purge job started (retention=${SOFT_DELETE_RETENTION_LABEL})`
  );
};

export const stopMessageCleanupJobs = () => {
  if (softDeletePurgeTimer) {
    clearInterval(softDeletePurgeTimer);
    softDeletePurgeTimer = null;
  }

  for (const timer of deletionTimers.values()) {
    clearTimeout(timer);
  }
  deletionTimers.clear();
};
