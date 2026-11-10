import PushSubscription from "../models/PushSubscription.js";
import SessionRsvp from "../models/SessionRsvp.js";
import SessionReminder from "../models/SessionReminder.js";
import { activeSubscriptionFilter, now } from "../services/pushPause.js";
import { sendOne } from "./primeTimeNotifier.js";
import {
  addDaysToDateKey,
  getReminderWindow,
  getZonedDateKey,
  getSessionStartEpochMs,
} from "../utils/sessionTime.js";
import { RSVP_PUSH_MIN_COUNT, RSVP_RETENTION_DAYS } from "../config/session.js";

/**
 * 10-minute "I'll be there" reminder.
 *
 * Runs on a 60-second in-process ticker and immediately on startup. A reminder
 * is due from 10 minutes before 8 PM IST until the 10 PM session end, so a
 * restart late in the window still sends a (late) reminder instead of losing
 * the day entirely.
 *
 * Idempotency is database-backed, not memory-backed: SessionReminder has one
 * unique document per sessionDate and reminderSentAt is set with a single
 * conditional update. Restarts and parallel deployments cannot double-send.
 */

export const RSVP_REMINDER_JOB_NAME = "rsvp-reminder";
export const RSVP_REMINDER_TICK_MS = 60 * 1000;
export const RSVP_REMINDER_BATCH_SIZE = 20;
export const RSVP_REMINDER_SEND_OPTIONS = Object.freeze({
  TTL: 3600,
  urgency: "normal",
});

/**
 * Builds the user-facing copy. At or above RSVP_PUSH_MIN_COUNT it names the
 * real RSVP count; below that it stays generic so a small session never looks
 * empty. No identities, endpoints or nicknames are included.
 */
export const buildRsvpReminderMessage = (rsvpCount) => {
  const count = Number.isInteger(rsvpCount) ? rsvpCount : 0;
  if (count < RSVP_PUSH_MIN_COUNT) {
    return "Your G-Chat session starts at 8 PM. Tap to get in line.";
  }
  return `${count} students are joining G-Chat at 8 PM. Tap to get in line.`;
};

export const buildRsvpReminderPayload = (rsvpCount) =>
  JSON.stringify({
    title: "G-Chat at 8 PM",
    body: buildRsvpReminderMessage(rsvpCount),
    tag: "gchat-rsvp-reminder",
    url: "/chat",
    icon: "/favicon-96x96.png",
    badge: "/favicon-96x96.png",
  });

/** Creates the indexes the atomic claim relies on. Safe to call repeatedly. */
export const ensureRsvpIndexes = async () => {
  await Promise.all([SessionReminder.init(), SessionRsvp.init()]);
};

/**
 * Atomically claims the reminder for `sessionDate`.
 *
 * Returns true only for the single caller that flips reminderSentAt from null
 * to a Date. The upsert guarantees a document exists; the conditional update
 * then decides the winner. A duplicate-key error from a truly concurrent
 * upsert means another instance already created/claimed the document.
 */
export const claimSessionReminder = async (
  sessionDate,
  at = now(),
  sessionStartsAt = getSessionStartEpochMs(sessionDate)
) => {
  try {
    await SessionReminder.updateOne(
      { sessionDate },
      { $setOnInsert: { reminderSentAt: null, sessionStartsAt } },
      { upsert: true }
    );
  } catch (err) {
    if (err?.code !== 11000 && err?.codeName !== "DuplicateKey") throw err;
  }

  try {
    const claimed = await SessionReminder.findOneAndUpdate(
      { sessionDate, reminderSentAt: null },
      { $set: { reminderSentAt: at, sessionStartsAt } },
      { new: true }
    );
    return Boolean(claimed);
  } catch (err) {
    if (err?.code === 11000 || err?.codeName === "DuplicateKey") return false;
    throw err;
  }
};

/** Deletes RSVP rows older than RSVP_RETENTION_DAYS (by IST date key). */
export const cleanupOldRsvps = async (at = now()) => {
  const cutoffKey = addDaysToDateKey(
    getZonedDateKey(at),
    -RSVP_RETENTION_DAYS
  );
  const { deletedCount } = await SessionRsvp.deleteMany({
    sessionDate: { $lt: cutoffKey },
  });
  return deletedCount;
};

/**
 * Loads the RSVP'd users for a session who can receive a push right now.
 * Excludes detached subscriptions and both pause modes via the shared filter.
 * Returns lean subscription documents only; no user profile data is read.
 */
const loadRecipients = async (sessionDate, at) => {
  const rsvpUserIds = await SessionRsvp.distinct("user", { sessionDate });
  if (rsvpUserIds.length === 0) return [];

  return PushSubscription.find({
    userId: { $in: rsvpUserIds },
    ...activeSubscriptionFilter(at),
  })
    .select("_id userId subscription")
    .lean();
};

const deliverReminder = async (sessionDate, at) => {
  const rsvpCount = await SessionRsvp.countDocuments({ sessionDate });

  // No audience yet. Do not claim: a late RSVP before/inside the window should
  // still be able to trigger the reminder on a later tick.
  if (rsvpCount === 0) {
    return { ran: false, reason: "no-rsvps", sessionDate, rsvpCount: 0 };
  }

  const claimed = await claimSessionReminder(sessionDate, at);
  if (!claimed) {
    return { ran: false, reason: "already-sent", sessionDate, rsvpCount };
  }

  const recipients = await loadRecipients(sessionDate, at);
  const payload = buildRsvpReminderPayload(rsvpCount);

  let sent = 0;
  let failed = 0;

  for (
    let index = 0;
    index < recipients.length;
    index += RSVP_REMINDER_BATCH_SIZE
  ) {
    const batch = recipients.slice(index, index + RSVP_REMINDER_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map((subscriptionDoc) =>
        sendOne(subscriptionDoc, payload, RSVP_REMINDER_SEND_OPTIONS)
      )
    );

    for (const result of results) {
      if (result.status === "fulfilled") sent += 1;
      else failed += 1;
    }
  }

  try {
    await SessionReminder.updateOne(
      { sessionDate },
      { $set: { recipientCount: recipients.length, sentCount: sent, failedCount: failed } }
    );
  } catch {
    // Counters are diagnostic only; a failed counter update must not fail the job.
  }

  // One summary line per run. Never endpoints, ids or emails.
  console.log(
    `[RsvpReminder] date=${sessionDate} rsvpCount=${rsvpCount} recipients=${recipients.length} sent=${sent} failed=${failed}`
  );

  return {
    ran: true,
    reason: "sent",
    sessionDate,
    rsvpCount,
    recipients: recipients.length,
    sent,
    failed,
  };
};

/**
 * Runs one tick. Safe to call repeatedly and from any number of instances.
 * Never throws.
 */
export const runRsvpReminderOnce = async (at = now()) => {
  try {
    const window = getReminderWindow(at);
    if (!window.due) {
      return {
        ran: false,
        reason: "outside-window",
        sessionDate: window.sessionDate,
      };
    }

    return await deliverReminder(window.sessionDate, at);
  } catch (err) {
    console.error(
      "[RsvpReminder] run failed:",
      err?.message || "unknown error"
    );
    return { ran: false, reason: "error" };
  }
};

let reminderTimer = null;
let lastCleanupDateKey = null;

/** Cleans old RSVPs at most once per IST calendar day. */
const maybeCleanup = async (at) => {
  const dateKey = getZonedDateKey(at);
  if (lastCleanupDateKey === dateKey) return;
  lastCleanupDateKey = dateKey;

  try {
    const deleted = await cleanupOldRsvps(at);
    if (deleted > 0) {
      console.log(`[RsvpReminder] Purged ${deleted} RSVP(s) older than 7 days`);
    }
  } catch (err) {
    // Retry on the next tick rather than waiting a whole day.
    lastCleanupDateKey = null;
    console.error(
      "[RsvpReminder] cleanup failed:",
      err?.message || "unknown error"
    );
  }
};

/**
 * Starts the 60-second ticker after MongoDB is connected. The immediate tick
 * is what makes a server that restarts inside the reminder window catch up.
 */
export const startRsvpReminderScheduler = async (intervalMs = RSVP_REMINDER_TICK_MS) => {
  if (reminderTimer) return reminderTimer;

  try {
    await ensureRsvpIndexes();
  } catch (err) {
    console.error(
      "[RsvpReminder] index init failed:",
      err?.message || "unknown error"
    );
  }

  const tick = () => {
    const at = now();
    maybeCleanup(at)
      .catch(() => {})
      .finally(() => {
        runRsvpReminderOnce(at).catch((err) => {
          console.error(
            "[RsvpReminder] tick failed:",
            err?.message || "unknown error"
          );
        });
      });
  };

  tick();
  reminderTimer = setInterval(tick, intervalMs);
  if (typeof reminderTimer.unref === "function") reminderTimer.unref();

  console.log(
    `[RsvpReminder] scheduler started (every=${intervalMs / 1000}s)`
  );
  return reminderTimer;
};

/** Stops the ticker (tests and graceful shutdown). */
export const stopRsvpReminderScheduler = () => {
  if (!reminderTimer) return;
  clearInterval(reminderTimer);
  reminderTimer = null;
};

export default {
  RSVP_REMINDER_JOB_NAME,
  RSVP_REMINDER_TICK_MS,
  buildRsvpReminderMessage,
  buildRsvpReminderPayload,
  ensureRsvpIndexes,
  claimSessionReminder,
  cleanupOldRsvps,
  runRsvpReminderOnce,
  startRsvpReminderScheduler,
  stopRsvpReminderScheduler,
};
