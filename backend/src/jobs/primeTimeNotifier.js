import webpush from "web-push";
import env from "../config/env.js";
import PushSubscription from "../models/PushSubscription.js";
import User from "../models/User.js";
import Conversation from "../models/Conversation.js";
import JobRun from "../models/JobRun.js";
import SessionRsvp from "../models/SessionRsvp.js";
import { activeSubscriptionFilter, isAttached, isPaused, now as sharedNow } from "../services/pushPause.js";
import { isOnline } from "../sockets/presence.js";
import { RSVP_PUSH_MIN_COUNT } from "../config/session.js";

/**
 * Daily "prime time" notification.
 *
 * Runs once per IST calendar day, at/after 20:00 IST and inside a catch-up
 * window (60 minutes by default). The day is claimed atomically in JobRun, so
 * restarts and overlapping deploys cannot send twice.
 *
 * Time is always derived with Intl and the Asia/Kolkata timezone, independent
 * of the server's own timezone. The clock is injectable for tests.
 */

webpush.setVapidDetails(
  env.VAPID_EMAIL,
  env.VAPID_PUBLIC_KEY,
  env.VAPID_PRIVATE_KEY
);

export const PRIME_TIME_JOB_NAME = "prime-time-notifier";
export const PRIME_TIME_TIME_ZONE = "Asia/Kolkata";
export const PRIME_TIME_TICK_MS = 30 * 1000;
export const PRIME_TIME_SEND_BATCH_SIZE = 20;
export const PRIME_TIME_SEND_OPTIONS = Object.freeze({
  TTL: 3600,
  urgency: "normal",
});

/** All user-facing copy lives here. No ids, emails or online claims. */
export const PRIME_TIME_NOTIFICATION = Object.freeze({
  title: "Prime time on G-Chat 💬",
  body: "It's 8 PM, a great time to meet someone new. Hop in!",
  tag: "gchat-prime-time",
  url: "/chat-landing",
  icon: "/favicon-96x96.png",
  badge: "/favicon-96x96.png",
});

/**
 * Each recipient exclusion is a named switch so it can be flipped without
 * hunting through the query. Paused recipients are excluded by default and
 * must never receive a notification while paused.
 */
export const PRIME_TIME_EXCLUSIONS = Object.freeze({
  PAUSED: true,
  BANNED: true,
  IN_CHAT: true,
  ONLINE: true,
  // Users who committed to tonight's session already got the 19:50 RSVP
  // reminder, so the general 20:00 invitation skips them.
  RSVP: true,
});

/**
 * Broadcast copy. With at least RSVP_PUSH_MIN_COUNT RSVPs for the session it
 * names the real count; below that it keeps the original generic text. Never
 * invents numbers.
 */
export const buildPrimeTimeNotification = (rsvpCount) => {
  const count = Number.isInteger(rsvpCount) ? rsvpCount : 0;
  if (count < RSVP_PUSH_MIN_COUNT) return PRIME_TIME_NOTIFICATION;

  return {
    ...PRIME_TIME_NOTIFICATION,
    body: `${count} students are joining G-Chat tonight. Tap to get in line.`,
  };
};

const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  hourIst: 20,
  catchupMinutes: 60,
});

const parseHour = (raw) => {
  const value = Number.parseInt(raw, 10);
  return Number.isInteger(value) && value >= 0 && value <= 23
    ? value
    : DEFAULT_CONFIG.hourIst;
};

const parseCatchupMinutes = (raw) => {
  const value = Number.parseInt(raw, 10);
  return Number.isInteger(value) && value >= 0
    ? value
    : DEFAULT_CONFIG.catchupMinutes;
};

/**
 * Reads the optional configuration from an environment-like object.
 * Missing or malformed values fall back to defaults and never throw.
 */
export const readPrimeTimeConfig = (source = process.env) => {
  const rawEnabled = source.PRIME_TIME_ENABLED;
  const enabled =
    rawEnabled === undefined || rawEnabled === null
      ? DEFAULT_CONFIG.enabled
      : String(rawEnabled).trim().toLowerCase() !== "false";

  return {
    enabled,
    hourIst: parseHour(source.PRIME_TIME_HOUR_IST),
    catchupMinutes: parseCatchupMinutes(source.PRIME_TIME_CATCHUP_MINUTES),
  };
};

const normalizeAt = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
};

let nowProvider = () => sharedNow();

/** Current time according to the injectable prime-time clock. */
export const getPrimeTimeNow = () => normalizeAt(nowProvider());

/** Replaces the prime-time clock. Call with no function to restore default. */
export const setPrimeTimeNowProvider = (provider) => {
  nowProvider = typeof provider === "function" ? provider : () => sharedNow();
};

/** Restores the clock backed by the shared push-pause clock. */
export const resetPrimeTimeNowProvider = () => {
  nowProvider = () => sharedNow();
};

const istFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: PRIME_TIME_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Returns the IST calendar date and wall-clock time for an instant. */
export const getIstDateTime = (at = getPrimeTimeNow()) => {
  const parts = {};
  for (const part of istFormatter.formatToParts(normalizeAt(at))) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }

  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
};

const pad2 = (value) => String(value).padStart(2, "0");

/** IST date key used by JobRun, formatted as YYYY-MM-DD. */
export const getIstDateKey = (at = getPrimeTimeNow()) => {
  const { year, month, day } = getIstDateTime(at);
  return `${year}-${pad2(month)}-${pad2(day)}`;
};

/**
 * Whether `at` is inside today's run window.
 *
 * The window starts at the configured IST hour and lasts catch-up minutes.
 * A 0-minute catch-up still gets the current minute so the job can run.
 */
export const getPrimeTimeWindow = (at = getPrimeTimeNow(), config = readPrimeTimeConfig()) => {
  const dateTime = getIstDateTime(at);
  const minuteOfDay = dateTime.hour * 60 + dateTime.minute;
  const startMinute = config.hourIst * 60;
  const windowMinutes = Math.max(1, config.catchupMinutes);

  return {
    dateKey: getIstDateKey(at),
    minuteOfDay,
    startMinute,
    endMinute: startMinute + windowMinutes,
    inWindow: minuteOfDay >= startMinute && minuteOfDay < startMinute + windowMinutes,
  };
};

/**
 * Atomically claims `dateKey` for the prime-time job.
 *
 * Returns true only for the single winner. A duplicate-key error means another
 * process (or an earlier run) already claimed the day.
 */
export const claimPrimeTimeRun = async (
  dateKey = getIstDateKey(),
  at = getPrimeTimeNow()
) => {
  try {
    await JobRun.findOneAndUpdate(
      { name: PRIME_TIME_JOB_NAME, lastRunDate: { $ne: dateKey } },
      { $set: { lastRunDate: dateKey, lastRunAt: normalizeAt(at) } },
      { upsert: true, new: true }
    );
    return true;
  } catch (err) {
    if (err?.code === 11000 || err?.codeName === "DuplicateKey") {
      return false;
    }
    throw err;
  }
};

const loadBannedUserIds = async (at) => {
  const users = await User.find({
    isBanned: true,
    $or: [{ banExpiresAt: null }, { banExpiresAt: { $gt: at } }],
  })
    .select("_id")
    .lean();

  return new Set(users.map((user) => user._id.toString()));
};

const loadActiveChatUserIds = async () => {
  const conversations = await Conversation.find({ isActive: true })
    .select("participants")
    .lean();

  const ids = new Set();
  for (const conversation of conversations) {
    for (const participant of conversation.participants) {
      ids.add(participant.toString());
    }
  }
  return ids;
};

/**
 * Sends one push and removes a dead subscription (410/404) the way every push
 * path in this codebase does. Exported so other scheduled jobs (the RSVP
 * reminder) reuse the exact same delivery and cleanup behaviour.
 */
export const sendOne = async (
  subscriptionDoc,
  payload,
  options = PRIME_TIME_SEND_OPTIONS
) => {
  try {
    await webpush.sendNotification(
      subscriptionDoc.subscription,
      payload,
      options
    );
  } catch (err) {
    if (err?.statusCode === 410 || err?.statusCode === 404) {
      try {
        await PushSubscription.findByIdAndDelete(subscriptionDoc._id);
      } catch {
        // Cleanup failure must not turn a dead subscription into a thrown job.
      }
    }
    throw err;
  }
};

const deliverPrimeTime = async (at, dateKey) => {
  // One read serves both the RSVP audience exclusion and the real count:
  // SessionRsvp is unique on (user, sessionDate), so distinct users === count.
  const rsvpUserIds = await SessionRsvp.distinct("user", {
    sessionDate: dateKey,
  });
  const rsvpCount = rsvpUserIds.length;
  const rsvpAudienceFilter =
    PRIME_TIME_EXCLUSIONS.RSVP && rsvpCount > 0
      ? { userId: { $nin: rsvpUserIds } }
      : {};

  // Detached documents are not live subscriptions, so they must not inflate
  // the paused count in the run summary. The RSVP filter is applied here too,
  // so "paused = total - candidates" keeps counting only paused users.
  const totalSubscriptions = await PushSubscription.countDocuments({
    detached: { $ne: true },
    ...rsvpAudienceFilter,
  });

  const candidates = await PushSubscription.find({
    ...(PRIME_TIME_EXCLUSIONS.PAUSED ? activeSubscriptionFilter(at) : {}),
    ...rsvpAudienceFilter,
  })
    .select("_id userId subscription")
    .lean();

  const skipped = {
    paused: PRIME_TIME_EXCLUSIONS.PAUSED
      ? Math.max(0, totalSubscriptions - candidates.length)
      : 0,
    banned: 0,
    inConversation: 0,
    online: 0,
  };

  const bannedIds = PRIME_TIME_EXCLUSIONS.BANNED
    ? await loadBannedUserIds(at)
    : new Set();
  const inChatIds = PRIME_TIME_EXCLUSIONS.IN_CHAT
    ? await loadActiveChatUserIds()
    : new Set();

  const recipients = [];
  for (const subscriptionDoc of candidates) {
    const userId = subscriptionDoc.userId?.toString();
    if (!userId) continue;

    if (PRIME_TIME_EXCLUSIONS.BANNED && bannedIds.has(userId)) {
      skipped.banned += 1;
      continue;
    }
    if (PRIME_TIME_EXCLUSIONS.IN_CHAT && inChatIds.has(userId)) {
      skipped.inConversation += 1;
      continue;
    }
    if (PRIME_TIME_EXCLUSIONS.ONLINE && isOnline(userId)) {
      skipped.online += 1;
      continue;
    }

    recipients.push(subscriptionDoc);
  }

  const payload = JSON.stringify(buildPrimeTimeNotification(rsvpCount));
  let sent = 0;
  let failed = 0;

  for (let index = 0; index < recipients.length; index += PRIME_TIME_SEND_BATCH_SIZE) {
    const batch = recipients.slice(index, index + PRIME_TIME_SEND_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map((subscriptionDoc) => sendOne(subscriptionDoc, payload))
    );

    for (const result of results) {
      if (result.status === "fulfilled") sent += 1;
      else failed += 1;
    }
  }

  // One summary line per run. Never include endpoints or keys.
  console.log(
    `[PrimeTime] date=${dateKey} rsvpCount=${rsvpCount} candidates=${candidates.length} sent=${sent} failed=${failed} skipped=${JSON.stringify(skipped)}`
  );

  return {
    ran: true,
    reason: "sent",
    dateKey,
    rsvpCount,
    candidates: candidates.length,
    sent,
    failed,
    skipped,
  };
};

/**
 * Runs one tick. Safe to call repeatedly: only the first claim per IST day
 * sends. Never throws.
 */
export const runPrimeTimeOnce = async (at = getPrimeTimeNow()) => {
  try {
    const config = readPrimeTimeConfig();
    if (!config.enabled) {
      return { ran: false, reason: "disabled" };
    }

    const instant = normalizeAt(at);
    const window = getPrimeTimeWindow(instant, config);
    if (!window.inWindow) {
      return {
        ran: false,
        reason: "outside-window",
        dateKey: window.dateKey,
      };
    }

    const claimed = await claimPrimeTimeRun(window.dateKey, instant);
    if (!claimed) {
      return {
        ran: false,
        reason: "already-claimed",
        dateKey: window.dateKey,
      };
    }

    return await deliverPrimeTime(instant, window.dateKey);
  } catch (err) {
    console.error("[PrimeTime] run failed:", err?.message || "unknown error");
    return { ran: false, reason: "error" };
  }
};

/**
 * Sends the prime-time notification to one user's own subscription.
 * Used by the admin manual test endpoint. Ignores the daily claim but still
 * respects the pause rule. Never throws.
 */
export const sendPrimeTimeToUser = async (
  userId,
  at = getPrimeTimeNow()
) => {
  const instant = normalizeAt(at);

  try {
    const subscriptionDoc = await PushSubscription.findOne({ userId }).lean();
    if (!isAttached(subscriptionDoc)) {
      return { sent: false, reason: "no-subscription" };
    }

    if (isPaused(subscriptionDoc, instant)) {
      return { sent: false, reason: "paused" };
    }

    try {
      await webpush.sendNotification(
        subscriptionDoc.subscription,
        JSON.stringify(PRIME_TIME_NOTIFICATION),
        PRIME_TIME_SEND_OPTIONS
      );
      return { sent: true };
    } catch (err) {
      if (err?.statusCode === 410 || err?.statusCode === 404) {
        try {
          await PushSubscription.findByIdAndDelete(subscriptionDoc._id);
        } catch {
          // Ignore cleanup failures.
        }
      }
      console.error(
        `[PrimeTime] admin test send failed status=${err?.statusCode ?? "unknown"}`
      );
      return { sent: false, reason: "send-failed" };
    }
  } catch (err) {
    console.error("[PrimeTime] admin test failed:", err?.message || "unknown error");
    return { sent: false, reason: "error" };
  }
};

let primeTimeTimer = null;

/**
 * Starts the 30-second ticker after MongoDB is connected. The initial tick
 * lets a server that restarts inside the catch-up window still send.
 */
export const startPrimeTimeNotifier = async () => {
  const config = readPrimeTimeConfig();
  if (!config.enabled) {
    console.log("[PrimeTime] disabled via PRIME_TIME_ENABLED");
    return null;
  }

  if (primeTimeTimer) return primeTimeTimer;

  try {
    // Make sure the unique name index exists before two deploys can race.
    await JobRun.init();
  } catch (err) {
    console.error("[PrimeTime] index init failed:", err?.message || "unknown error");
  }

  const tick = () => {
    runPrimeTimeOnce().catch((err) => {
      console.error("[PrimeTime] tick failed:", err?.message || "unknown error");
    });
  };

  tick();
  primeTimeTimer = setInterval(tick, PRIME_TIME_TICK_MS);
  if (typeof primeTimeTimer.unref === "function") primeTimeTimer.unref();

  console.log(
    `[PrimeTime] scheduler started (hour=${config.hourIst} IST, catchup=${config.catchupMinutes}m, every=${PRIME_TIME_TICK_MS / 1000}s)`
  );
  return primeTimeTimer;
};

/** Stops the ticker (used by tests and graceful shutdown). */
export const stopPrimeTimeNotifier = () => {
  if (!primeTimeTimer) return;
  clearInterval(primeTimeTimer);
  primeTimeTimer = null;
};

export default {
  PRIME_TIME_JOB_NAME,
  PRIME_TIME_NOTIFICATION,
  PRIME_TIME_EXCLUSIONS,
  buildPrimeTimeNotification,
  readPrimeTimeConfig,
  getPrimeTimeNow,
  setPrimeTimeNowProvider,
  resetPrimeTimeNowProvider,
  getIstDateTime,
  getIstDateKey,
  getPrimeTimeWindow,
  claimPrimeTimeRun,
  runPrimeTimeOnce,
  sendPrimeTimeToUser,
  startPrimeTimeNotifier,
  stopPrimeTimeNotifier,
};
