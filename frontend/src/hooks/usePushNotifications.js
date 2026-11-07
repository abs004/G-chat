import { useCallback, useRef, useState } from "react";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Converts a URL-safe base64 VAPID public key to a Uint8Array, as required
 * by pushManager.subscribe({ applicationServerKey }).
 */
const urlBase64ToUint8Array = (base64String) => {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
};

export const EMPTY_PUSH_STATUS = Object.freeze({
  subscribed: false,
  paused: false,
  pausedUntil: null,
  pausedForever: false,
});

/** Accepts either the bare status object or a { data: ... } wrapper. */
const normalizeStatus = (payload) => {
  const data = payload?.data ?? payload ?? {};

  return {
    subscribed: Boolean(data.subscribed),
    paused: Boolean(data.paused),
    pausedUntil: data.pausedUntil ?? null,
    pausedForever: Boolean(data.pausedForever),
  };
};

const authHeaders = (extra = {}) => ({
  Authorization: `Bearer ${getToken()}`,
  ...extra,
});

// ── Hook ──────────────────────────────────────────────────────────────────────

/**
 * Manages the browser push notification subscription lifecycle:
 *   - Requests permission from the user
 *   - Subscribes via the Push API and saves the endpoint to the backend
 *   - Provides an unsubscribe path
 *   - Reads/pauses/resumes notification delivery from the server
 *
 * `authenticatedFetch` comes from AuthContext. It performs the 401 refresh
 * retry but does NOT add an Authorization header, so every request below sets
 * `Authorization: Bearer ${getToken()}` explicitly.
 *
 * Returns {
 *   permission, isSubscribed, pauseStatus, loading, error,
 *   requestPermission, unsubscribe, refreshStatus, pause, resume
 * }
 */
const usePushNotifications = (authenticatedFetch) => {
  const [permission, setPermission] = useState(
    () => (typeof Notification !== "undefined" ? Notification.permission : "default")
  );
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [pauseStatus, setPauseStatus] = useState(EMPTY_PUSH_STATUS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Synchronous guard so two fast clicks cannot both start a pause/resume.
  const actionLock = useRef(false);

  const request = useCallback(
    (url, init) => {
      if (typeof authenticatedFetch !== "function") {
        throw new Error("usePushNotifications requires authenticatedFetch");
      }
      return authenticatedFetch(url, init);
    },
    [authenticatedFetch]
  );

  // ── Status ─────────────────────────────────────────────────────────────────
  const refreshStatus = useCallback(async () => {
    setError("");
    try {
      const res = await request(`${API_BASE_URL}/push/status`, {
        method: "GET",
        headers: authHeaders(),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || "Failed to load notification status");
      }

      const status = normalizeStatus(data);
      setPauseStatus(status);
      setIsSubscribed(status.subscribed);
      return status;
    } catch (err) {
      setError(err.message || "Failed to load notification status");
      return null;
    }
  }, [request]);

  // ── Request & subscribe ────────────────────────────────────────────────────
  const requestPermission = async () => {
    // Guard: browser must support the Push API stack
    if (
      !("Notification" in window) ||
      !("serviceWorker" in navigator) ||
      !("PushManager" in window)
    ) {
      console.warn("[Push] Browser does not support push notifications");
      return false;
    }

    // Ask the user for permission
    const result = await Notification.requestPermission();
    setPermission(result);
    if (result !== "granted") return false;

    try {
      // Wait for the service worker to be ready
      const registration = await navigator.serviceWorker.ready;

      // Subscribe to push — the VAPID key authenticates our server
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(
          import.meta.env.VITE_VAPID_PUBLIC_KEY
        ),
      });

      // Persist the subscription on the backend
      const res = await request(`${API_BASE_URL}/push/subscribe`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ subscription }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        console.error(`[Push] Failed to save subscription | status=${res.status}`, body);
        setError(body.message || "Failed to enable notifications");
        return false;
      }

      setIsSubscribed(true);

      // Pause state always comes from the server, never from local storage.
      await refreshStatus();
      return true;
    } catch (err) {
      console.error("[Push] Subscription error:", err);
      setError(err.message || "Failed to enable notifications");
      return false;
    }
  };

  // ── Pause / resume ─────────────────────────────────────────────────────────
  const runAction = useCallback(
    async (path, body, fallbackMessage) => {
      if (actionLock.current) return null;

      actionLock.current = true;
      setLoading(true);
      setError("");

      try {
        const res = await request(`${API_BASE_URL}${path}`, {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.message || fallbackMessage);
        }

        const status = normalizeStatus(data);
        setPauseStatus(status);
        setIsSubscribed(status.subscribed);
        return status;
      } catch (err) {
        setError(err.message || fallbackMessage);
        return null;
      } finally {
        actionLock.current = false;
        setLoading(false);
      }
    },
    [request]
  );

  const pause = useCallback(
    (duration) =>
      runAction("/push/pause", { duration }, "Failed to pause notifications"),
    [runAction]
  );

  const resume = useCallback(
    () => runAction("/push/resume", undefined, "Failed to resume notifications"),
    [runAction]
  );

  // ── Unsubscribe ───────────────────────────────────────────────────────────
  const unsubscribe = async () => {
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await subscription.unsubscribe();
      }

      await request(`${API_BASE_URL}/push/subscribe`, {
        method: "DELETE",
        headers: authHeaders(),
      });

      setIsSubscribed(false);
      setPauseStatus(EMPTY_PUSH_STATUS);
    } catch (err) {
      console.error("[Push] Unsubscribe error:", err);
      setError(err.message || "Failed to disable notifications");
    }
  };

  return {
    permission,
    isSubscribed,
    pauseStatus,
    loading,
    error,
    requestPermission,
    unsubscribe,
    refreshStatus,
    pause,
    resume,
  };
};

export default usePushNotifications;
