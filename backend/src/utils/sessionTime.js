import {
  REMINDER_MINUTES_BEFORE,
  SESSION_END_HOUR,
  SESSION_HOUR,
  TIMEZONE,
} from "../config/session.js";

/**
 * Asia/Kolkata date/time helpers for the nightly RSVP session.
 *
 * Every value is derived with Intl and the TIMEZONE constant, so the result is
 * the same whether the server runs in UTC, IST or any other local timezone.
 * Nothing here depends on the device timezone of an HTTP client either.
 */

const pad2 = (value) => String(value).padStart(2, "0");

const formatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const normalizeAt = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
};

/** Returns the calendar date and wall-clock time in TIMEZONE for an instant. */
export const getZonedParts = (at = new Date()) => {
  const parts = {};
  for (const part of formatter.formatToParts(normalizeAt(at))) {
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

/** TIMEZONE calendar date key (YYYY-MM-DD) for an instant. */
export const getZonedDateKey = (at = new Date()) => {
  const { year, month, day } = getZonedParts(at);
  return `${year}-${pad2(month)}-${pad2(day)}`;
};

/** Adds whole days to a YYYY-MM-DD key. Pure calendar arithmetic. */
export const addDaysToDateKey = (dateKey, days) => {
  const [year, month, day] = String(dateKey).split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
};

/**
 * Milliseconds by which TIMEZONE is ahead of UTC at a given instant.
 * Asia/Kolkata is +05:30, but deriving it keeps the helper correct for any
 * zone configured in one place.
 */
const getZoneOffsetMs = (at) => {
  const parts = getZonedParts(at);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
  const wholeSecond = at.getTime() - at.getMilliseconds();
  return asUtc - wholeSecond;
};

/**
 * Converts a TIMEZONE wall-clock time (dateKey at hour:minute) to epoch ms.
 * Uses the zone offset at the target instant so it is independent of both the
 * host timezone and the browser timezone.
 */
export const zonedTimeToEpochMs = (dateKey, hour, minute = 0) => {
  const [year, month, day] = String(dateKey).split("-").map(Number);
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let epochMs = guess - getZoneOffsetMs(new Date(guess));

  // Re-check the offset at the resolved instant (DST safety; a no-op for IST).
  const corrected = guess - getZoneOffsetMs(new Date(epochMs));
  if (corrected !== epochMs) epochMs = corrected;

  return epochMs;
};

/** Epoch ms for the session start (SESSION_HOUR) on a date key. */
export const getSessionStartEpochMs = (dateKey) =>
  zonedTimeToEpochMs(dateKey, SESSION_HOUR);

/** Epoch ms for the session end (SESSION_END_HOUR) on a date key. */
export const getSessionEndEpochMs = (dateKey) =>
  zonedTimeToEpochMs(dateKey, SESSION_END_HOUR);

/**
 * The session a new RSVP belongs to.
 *
 * Before/upside SESSION_END_HOUR this is today's session (including the live
 * 8-10 PM window); once the window has ended it is tomorrow's session.
 */
export const getUpcomingSession = (at = new Date()) => {
  const instant = normalizeAt(at);
  const parts = getZonedParts(instant);
  const serverDate = getZonedDateKey(instant);
  const sessionDate =
    parts.hour >= SESSION_END_HOUR
      ? addDaysToDateKey(serverDate, 1)
      : serverDate;

  return {
    sessionDate,
    sessionStartsAt: getSessionStartEpochMs(sessionDate),
    sessionEndsAt: getSessionEndEpochMs(sessionDate),
    serverDate,
    serverNow: instant.getTime(),
  };
};

/** YYYY-MM-DD of the session a new RSVP belongs to. */
export const getUpcomingSessionDateKey = (at = new Date()) =>
  getUpcomingSession(at).sessionDate;

/**
 * Whether the reminder for the current calendar day is due and not yet sent.
 *
 * Due from REMINDER_MINUTES_BEFORE before SESSION_HOUR until SESSION_END_HOUR,
 * so a restart inside that span still delivers a (late) reminder. After the
 * window the next day's reminder is not due yet.
 */
export const getReminderWindow = (at = new Date()) => {
  const instant = normalizeAt(at);
  const { hour, minute } = getZonedParts(instant);
  const sessionDate = getZonedDateKey(instant);
  const minuteOfDay = hour * 60 + minute;
  const dueFromMinute = SESSION_HOUR * 60 - REMINDER_MINUTES_BEFORE;
  const dueToMinute = SESSION_END_HOUR * 60;

  return {
    sessionDate,
    sessionStartsAt: getSessionStartEpochMs(sessionDate),
    due: minuteOfDay >= dueFromMinute && minuteOfDay < dueToMinute,
  };
};

export default {
  getZonedParts,
  getZonedDateKey,
  addDaysToDateKey,
  zonedTimeToEpochMs,
  getSessionStartEpochMs,
  getSessionEndEpochMs,
  getUpcomingSession,
  getUpcomingSessionDateKey,
  getReminderWindow,
};
