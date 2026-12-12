import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE_URL } from "../constants/config.js";
import { useSocket } from "./SocketContext.jsx";
import { useAuth } from "./AuthContext.jsx";
import MaintenanceContext from "./maintenanceContext.js";

/**
 * App-wide maintenance status.
 *
 * - Fetches GET /api/maintenance-status on load and every ~45 seconds.
 * - Reacts to the server's `maintenance-updated` socket event so connected
 *   users flip immediately without a refresh.
 * - Fails OPEN on one failed check: if the request errors or times out, the app
 *   stays usable and normal connection-error handling takes over. The backend
 *   still enforces maintenance with 503s.
 * - After several consecutive failures it exposes `serverUnreachable` so the
 *   gate can show a distinct "can't reach the server" screen while continuing
 *   to poll. The first two failures retry quickly, then it settles back to the
 *   normal interval.
 * - Immediately after login it forces a fresh check and records which session
 *   the check belongs to, so app pages are not mounted against a stale "off"
 *   status that would only return 503s.
 * - The legacy VITE_MAINTENANCE_MODE variable remains an emergency FORCE-ON
 *   build-time override.
 */

const POLL_INTERVAL_MS = 45 * 1000;
const RETRY_INTERVAL_MS = 5 * 1000;
const UNREACHABLE_AFTER = 3;
const REQUEST_TIMEOUT_MS = 5000;

const EMPTY_STATUS = { enabled: false, message: "", eta: null };

export const MaintenanceProvider = ({ children }) => {
  const { socket } = useSocket();
  const { userId } = useAuth();

  const [status, setStatus] = useState(EMPTY_STATUS);
  const [ready, setReady] = useState(false);
  const [consecutiveFailures, setConsecutiveFailures] = useState(0);
  // User id at the time the most recent status check finished. The gate holds
  // protected pages right after login until a check has run for that session,
  // so a fresh login cannot mount the app against a stale "off". A silent
  // token refresh keeps the same user id and therefore does not re-trigger it.
  const [lastCheckedUserId, setLastCheckedUserId] = useState(null);

  const inFlightRef = useRef(null);
  const failuresRef = useRef(0);
  const mountedRef = useRef(true);
  const wasEnabledRef = useRef(false);
  const userIdRef = useRef(userId);
  const previousUserIdRef = useRef(userId);

  // Keep the user id visible to the stable refresh callback.
  userIdRef.current = userId;

  const envForceOn = import.meta.env.VITE_MAINTENANCE_MODE === "true";

  const refresh = useCallback(() => {
    if (inFlightRef.current) return inFlightRef.current;

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      REQUEST_TIMEOUT_MS
    );

    const request = (async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/maintenance-status`, {
          cache: "no-store",
          signal: controller.signal,
        });

        if (!res.ok) {
          const error = new Error("Maintenance status unavailable");
          error.status = res.status;
          throw error;
        }

        const data = await res.json();
        if (!mountedRef.current) return;

        failuresRef.current = 0;
        setConsecutiveFailures(0);
        setStatus({
          enabled: data?.enabled === true,
          message: data?.message || "",
          eta: data?.eta || null,
        });
      } catch (err) {
        if (!mountedRef.current) return;

        // A 429 means the server answered, so it is not unreachable. Keep the
        // last known state; the next poll recovers without a false alarm.
        if (err?.status === 429) {
          failuresRef.current = 0;
          setConsecutiveFailures(0);
        } else {
          // Fail open on a single failure. After several failures the gate
          // switches to the dedicated "can't reach the server" screen.
          failuresRef.current += 1;
          setConsecutiveFailures(failuresRef.current);
          setStatus(EMPTY_STATUS);
        }
      } finally {
        clearTimeout(timeout);
        if (mountedRef.current) {
          setReady(true);
          setLastCheckedUserId(userIdRef.current);
        }
        inFlightRef.current = null;
      }
    })();

    inFlightRef.current = request;
    return request;
  }, []);

  // Poll forever so the connectivity screen recovers on its own. Retry quickly
  // for the first couple of failures, then settle back to the normal cadence.
  useEffect(() => {
    mountedRef.current = true;
    let timer = null;
    let cancelled = false;

    const tick = async () => {
      await refresh();
      if (cancelled) return;

      const delay =
        failuresRef.current > 0 && failuresRef.current < UNREACHABLE_AFTER
          ? RETRY_INTERVAL_MS
          : POLL_INTERVAL_MS;

      timer = setTimeout(tick, delay);
    };

    tick();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      mountedRef.current = false;
    };
  }, [refresh]);

  // After a login (logged-out -> logged-in) force a fresh check. The gate holds
  // protected pages for that round trip instead of mounting them against the
  // previous "off" status. A silent token refresh does not change the user id,
  // so it never re-triggers this hold.
  useEffect(() => {
    const wasLoggedIn = Boolean(previousUserIdRef.current);
    previousUserIdRef.current = userId;

    if (!wasLoggedIn && userId) {
      refresh();
    }
  }, [userId, refresh]);

  useEffect(() => {
    if (!socket) return undefined;

    const onMaintenanceUpdated = (payload) => {
      // Receiving the event proves the server is reachable.
      failuresRef.current = 0;
      setConsecutiveFailures(0);
      setStatus({
        enabled: payload?.enabled === true,
        message: payload?.message || "",
        eta: payload?.eta || null,
      });
      setReady(true);
      setLastCheckedUserId(userIdRef.current);
    };

    socket.on("maintenance-updated", onMaintenanceUpdated);
    return () => socket.off("maintenance-updated", onMaintenanceUpdated);
  }, [socket]);

  const enabled = envForceOn || status.enabled === true;
  const serverUnreachable = consecutiveFailures >= UNREACHABLE_AFTER;
  // True only between login and the completion of the fresh status check.
  const checkingLogin =
    !envForceOn && Boolean(userId) && ready && lastCheckedUserId !== userId;

  // A non-admin socket is disconnected by the server when maintenance turns on.
  // When it turns off again, reconnect so the user recovers without a reload.
  useEffect(() => {
    if (wasEnabledRef.current && !enabled && socket && !socket.connected) {
      try {
        socket.connect();
      } catch {
        // The next poll/render will retry.
      }
    }
    wasEnabledRef.current = enabled;
  }, [enabled, socket]);

  return (
    <MaintenanceContext.Provider
      value={{
        enabled,
        message: status.message,
        eta: status.eta,
        ready,
        envForceOn,
        refresh,
        serverUnreachable,
        checkingLogin,
      }}
    >
      {children}
    </MaintenanceContext.Provider>
  );
};

export default MaintenanceProvider;
