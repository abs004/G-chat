import mongoose from "mongoose";
import Report from "../models/Report.js";
import ThreadMessage from "../models/ThreadMessage.js";
import User from "../models/User.js";
import { THREAD_AUTO_HIDE_REPORTERS } from "../config/thread.js";
import { getThreadSettings } from "./threadService.js";
import { broadcastThreadMessageAutoHidden } from "../sockets/threadHandler.js";
import { getIo } from "../sockets/socketRegistry.js";

/**
 * Counts the DISTINCT accounts that have reported a thread message.
 *
 * The author is excluded explicitly even though the report endpoint rejects
 * self-reports: old data or a future caller must not be able to lower the
 * threshold. `distinct` also guarantees that one account reporting the same
 * message more than once still only counts once.
 */
export const countAutoHideReporters = async (messageId, authorId = null) => {
  if (!messageId || !mongoose.isValidObjectId(messageId)) return 0;

  const filter = { threadMessageId: messageId };
  if (authorId && mongoose.isValidObjectId(authorId)) {
    filter.reporter = { $ne: authorId };
  }

  const reporters = await Report.distinct("reporter", filter);
  return Array.isArray(reporters) ? reporters.length : 0;
};

/**
 * Atomically moves a reported message into the automatic review hold once the
 * distinct-reporter threshold is met.
 *
 * Safety rules:
 *   - disabled globally => no change;
 *   - admin-authored messages are never auto-hidden;
 *   - moderator-removed messages keep their existing removal state;
 *   - messages a moderator already restored (`autoHideDismissed`) never hide
 *     again;
 *   - the `autoHidden: { $ne: true }` filter makes the transition one-shot even
 *     when several reports arrive concurrently, so only one broadcast happens.
 *
 * Broadcast failures are non-fatal: the durable row state is what history and
 * reconnects read, so a report must still succeed if the socket server is down.
 */
export const maybeAutoHideThreadMessage = async (messageId) => {
  if (!messageId || !mongoose.isValidObjectId(messageId)) {
    return { hidden: false, reason: "invalid" };
  }

  const settings = await getThreadSettings();
  if (settings.autoHideEnabled === false) {
    return { hidden: false, reason: "disabled" };
  }

  const message = await ThreadMessage.findById(messageId)
    .select("sender deletedByAdmin autoHidden autoHideDismissed")
    .lean();

  if (!message) return { hidden: false, reason: "missing" };
  if (message.deletedByAdmin === true) {
    return { hidden: false, reason: "moderator_removed" };
  }
  if (message.autoHideDismissed === true) {
    return { hidden: false, reason: "dismissed" };
  }

  const author = message.sender
    ? await User.findById(message.sender).select("isAdmin").lean()
    : null;
  if (!author || author.isAdmin === true) {
    return { hidden: false, reason: "admin_author" };
  }

  const reportCount = await countAutoHideReporters(message._id, message.sender);
  if (reportCount < THREAD_AUTO_HIDE_REPORTERS) {
    return { hidden: false, reportCount, reason: "below_threshold" };
  }

  // An existing hold just receives a fresh count so admin badges stay current.
  if (message.autoHidden === true) {
    const current = await ThreadMessage.findById(message._id).lean();
    if (current) {
      try {
        await broadcastThreadMessageAutoHidden(getIo(), current, reportCount);
      } catch (err) {
        console.error(
          "[Thread] Failed to refresh auto-hidden broadcast:",
          err?.message || err
        );
      }
    }
    return { hidden: true, alreadyHidden: true, reportCount };
  }

  const now = new Date();
  const updated = await ThreadMessage.findOneAndUpdate(
    {
      _id: message._id,
      deletedByAdmin: { $ne: true },
      autoHidden: { $ne: true },
      autoHideDismissed: { $ne: true },
    },
    { $set: { autoHidden: true, autoHiddenAt: now } },
    { returnDocument: "after" }
  ).lean();

  if (!updated) {
    // Another concurrent report won the transition. Re-read the count for the
    // response; no second broadcast is needed.
    const currentCount = await countAutoHideReporters(
      message._id,
      message.sender
    );
    return { hidden: false, reportCount: currentCount, reason: "race" };
  }

  // A reply snapshot captured before the hold must not keep leaking the text.
  await ThreadMessage.updateMany(
    { "replyTo.messageId": updated._id },
    { $set: { "replyTo.content": null, "replyTo.type": "text" } }
  );

  try {
    await broadcastThreadMessageAutoHidden(getIo(), updated, reportCount);
  } catch (err) {
    console.error(
      "[Thread] Failed to broadcast auto-hidden message:",
      err?.message || err
    );
  }

  return { hidden: true, reportCount, message: updated };
};
