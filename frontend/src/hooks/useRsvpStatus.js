import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";

/**
 * useRsvpStatus
 * -------------
 * Loads the nightly RSVP state for the landing page and keeps the countdown
 * anchored to the SERVER clock.
 *
 * The device timezone is never consulted: the API returns `serverNow` and
 * `sessionStartsAt` as epoch milliseconds, and the countdown is the difference
 * between them plus the local elapsed time since the response arrived.
 *
 * Refresh triggers: page load, the tab regaining focus, the session start and
 * the session end. RSVP/cancel responses carry the refreshed status too, so a
 * tap never needs a second round trip.
 */

const RSVP_URL = `${API_BASE_URL}/api/rsvp`;
const REFRESH_DEBOUNCE_MS = 800;
// setTimeout overflows above the signed 32-bit limit (~24.8 days).
const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000 - 1;

const toFiniteNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/** Accepts the bare status object or a legacy { data: ... } wrapper. */
export const normalizeRsvpStatus = (payload) => {
  const data = payload?.data ?? payload;
  if (!data || typeof data !== "object") return null;

  const sessionStartsAt = toFiniteNumber(data.sessionStartsAt);
  const serverNow = toFiniteNumber(data.serverNow);
  if (sessionStartsAt === null || serverNow === null) return null;

  const sessionEndsAt = toFiniteNumber(data.sessionEndsAt);
  const rsvpCount = toFiniteNumber(data.rsvpCount);

  return {
    sessionDate: typeof data.sessionDate === "string" ? data.sessionDate : "",
    serverDate: typeof data.serverDate === "string" ? data.serverDate : "",
    sessionStartsAt,
    sessionEndsAt: sessionEndsAt ?? sessionStartsAt,
    serverNow,
    rsvpCount:
      rsvpCount === null ? 0 : Math.max(0, Math.trunc(rsvpCount)),
    iRsvped: data.iRsvped === true,
  };
};

/**
 * Formats a server-derived millisecond duration. Pure arithmetic, so it is
 * identical on every device regardless of locale or timezone.
 */
export const formatRsvpCountdown = (remainingMs) => {
  const totalSeconds = Math.max(0, Math.ceil((remainingMs ?? 0) / 1000));
  if (totalSeconds <= 0) return "0s";

  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, "0")}m ${String(
      seconds
    ).padStart(2, "0")}s`;
  }
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
};

export function useRsvpStatus() {
  const { authenticatedFetch, token } = useAuth();

  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(token));
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  // Server-anchored "now", re-derived once per second while a status exists.
  const [serverNowMs, setServerNowMs] = useState(null);

  const statusRef = useRef(null);
  const anchorRef = useRef({ serverNow: 0, receivedAt: 0 });
  const pendingRef = useRef(false);
  const inFlightRef = useRef(false);
  const lastFetchRef = useRef(0);

  const applyStatus = useCallback((payload) => {
    const normalized = normalizeRsvpStatus(payload);
    if (!normalized) return null;

    anchorRef.current = {
      serverNow: normalized.serverNow,
      receivedAt: Date.now(),
    };
    statusRef.current = normalized;
    setServerNowMs(normalized.serverNow);
    setStatus(normalized);
    return normalized;
  }, []);

  const refresh = useCallback(
    async ({ force = false } = {}) => {
      if (!token) return null;

      const requestedAt = Date.now();
      if (!force && requestedAt - lastFetchRef.current < REFRESH_DEBOUNCE_MS) {
        return null;
      }
      if (inFlightRef.current) return null;

      lastFetchRef.current = requestedAt;
      inFlightRef.current = true;
      // Only the very first load shows a loading state; background refreshes
      // must not flash the panel.
      if (!statusRef.current) setLoading(true);
      setError("");

      try {
        const res = await authenticatedFetch(`${RSVP_URL}/status`, {
          method: "GET",
          headers: { Authorization: `Bearer ${getToken()}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.message || "Couldn't load RSVP status");
        }
        return applyStatus(data);
      } catch (err) {
        setError(err.message || "Couldn't load RSVP status");
        return null;
      } finally {
        inFlightRef.current = false;
        setLoading(false);
      }
    },
    [authenticatedFetch, token, applyStatus]
  );

  // Initial load / account switch.
  useEffect(() => {
    if (!token) {
      statusRef.current = null;
      anchorRef.current = { serverNow: 0, receivedAt: 0 };
      setStatus(null);
      setServerNowMs(null);
      setError("");
      return;
    }
    refresh({ force: true });
  }, [token, refresh]);

  // One-second tick, based on the server anchor rather than the device clock.
  useEffect(() => {
    if (!status) return;

    const id = setInterval(() => {
      const { serverNow, receivedAt } = anchorRef.current;
      if (!receivedAt) return;
      setServerNowMs(serverNow + (Date.now() - receivedAt));
    }, 1000);

    return () => clearInterval(id);
  }, [status]);

  // Refresh when the tab regains focus (new count, correct phase after sleep).
  useEffect(() => {
    if (!token) return;

    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [token, refresh]);

  // Refresh right after the session starts (fresh count) and right after it
  // ends (the API then returns tomorrow's session).
  useEffect(() => {
    if (!status) return;

    const { serverNow, receivedAt } = anchorRef.current;
    const estimatedNow = serverNow + (Date.now() - receivedAt);
    const timers = [];

    for (const target of [status.sessionStartsAt, status.sessionEndsAt]) {
      const delay = target - estimatedNow;
      if (delay > 0 && delay < MAX_TIMEOUT_MS) {
        timers.push(
          setTimeout(() => refresh({ force: true }), delay + 1500)
        );
      }
    }

    return () => timers.forEach((timer) => clearTimeout(timer));
  }, [status, refresh]);

  const mutate = useCallback(
    async (method, fallbackMessage) => {
      if (!token || pendingRef.current) return false;

      pendingRef.current = true;
      setPending(true);
      setError("");

      try {
        const res = await authenticatedFetch(RSVP_URL, {
          method,
          headers: { Authorization: `Bearer ${getToken()}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || fallbackMessage);

        const normalized = applyStatus(data);
        if (!normalized) throw new Error(fallbackMessage);
        lastFetchRef.current = Date.now();
        return true;
      } catch (err) {
        setError(err.message || fallbackMessage);
        return false;
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [authenticatedFetch, token, applyStatus]
  );

  const rsvp = useCallback(
    () => mutate("POST", "Couldn't save your RSVP"),
    [mutate]
  );
  const cancel = useCallback(
    () => mutate("DELETE", "Couldn't cancel your RSVP"),
    [mutate]
  );

  const effectiveNow = status ? serverNowMs ?? status.serverNow : null;
  const remainingMs =
    status && effectiveNow !== null
      ? Math.max(0, status.sessionStartsAt - effectiveNow)
      : null;

  let phase = "unknown";
  if (status && effectiveNow !== null) {
    if (effectiveNow >= status.sessionEndsAt) phase = "after";
    else if (effectiveNow >= status.sessionStartsAt) phase = "live";
    else phase = "before";
  }

  // After 10 PM the API already points at tomorrow's session, so "before" plus
  // a different server date means tonight's window has closed.
  const isAfterWindow =
    phase === "after" ||
    (phase === "before" &&
      Boolean(status?.serverDate) &&
      status.sessionDate !== status.serverDate);

  return {
    status,
    loading,
    error,
    pending,
    phase,
    isAfterWindow,
    remainingMs,
    countdownLabel:
      remainingMs === null ? "" : formatRsvpCountdown(remainingMs),
    refresh,
    rsvp,
    cancel,
  };
}

export default useRsvpStatus;
