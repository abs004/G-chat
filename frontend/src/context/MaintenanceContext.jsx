import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE_URL } from "../constants/config.js";
import { useSocket } from "./SocketContext.jsx";
import MaintenanceContext from "./maintenanceContext.js";

/**
 * App-wide maintenance status.
 *
 * - Fetches GET /api/maintenance-status on load and every ~45 seconds.
 * - Reacts to the server's `maintenance-updated` socket event so connected
 *   users flip immediately without a refresh.
 * - Fails OPEN: if the request errors or times out, the app stays usable and
 *   normal connection-error handling takes over. The backend still enforces
 *   maintenance with 503s.
 * - The legacy VITE_MAINTENANCE_MODE variable remains an emergency FORCE-ON
 *   override.
 */

const POLL_INTERVAL_MS = 45 * 1000;
const REQUEST_TIMEOUT_MS = 5000;

const EMPTY_STATUS = { enabled: false, message: "", eta: null };

export const MaintenanceProvider = ({ children }) => {
  const { socket } = useSocket();
  const [status, setStatus] = useState(EMPTY_STATUS);
  const [ready, setReady] = useState(false);
  const inFlightRef = useRef(null);
  const wasEnabledRef = useRef(false);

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
        if (!res.ok) throw new Error("Maintenance status unavailable");
        const data = await res.json();
        setStatus({
          enabled: data?.enabled === true,
          message: data?.message || "",
          eta: data?.eta || null,
        });
      } catch {
        // Fail open. A status read failure must never hide the app.
        setStatus(EMPTY_STATUS);
      } finally {
        clearTimeout(timeout);
        setReady(true);
        inFlightRef.current = null;
      }
    })();

    inFlightRef.current = request;
    return request;
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (!socket) return undefined;

    const onMaintenanceUpdated = (payload) => {
      setStatus({
        enabled: payload?.enabled === true,
        message: payload?.message || "",
        eta: payload?.eta || null,
      });
      setReady(true);
    };

    socket.on("maintenance-updated", onMaintenanceUpdated);
    return () => socket.off("maintenance-updated", onMaintenanceUpdated);
  }, [socket]);

  const enabled = envForceOn || status.enabled === true;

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
      }}
    >
      {children}
    </MaintenanceContext.Provider>
  );
};

export default MaintenanceProvider;
