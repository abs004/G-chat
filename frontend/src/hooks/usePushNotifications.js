import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";

// ── Helpers ───────────────────────────────────────────────────────────────────

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY;

export const SYNC_FAILED_MESSAGE = "Couldn't finish enabling notifications";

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

const isPushSupported = () =>
  typeof window !== "undefined" &&
  "Notification" in window &&
  "serviceWorker" in navigator &&
  "PushManager" in window;

// ── Hook ──────────────────────────────────────────────────────────────────────

/**
 * Manages the browser push notification subscription lifecycle:
 *   - Requests permission from the user (only from the explicit Enable button)
 *   - Silently repairs a missing server record during auto-sync
 *   - Subscribes via the Push API and saves the endpoint to the backend
 *   - Provides an unsubscribe path
 *   - Reads/pauses/resumes notification delivery from the server
 *
 * `authenticatedFetch` comes from AuthContext. It performs the 401 refresh
 * retry but does NOT add an Authorization header, so every request below sets
 * `Authorization: Bearer ${getToken()}` explicitly.
 *
 * `authenticated` and `hasNickname` gate auto-sync. Auto-sync never calls
 * Notification.requestPermission and runs at most once per page load.
 *
 * Returns {
 *   permission, isSubscribed, pauseStatus, loading, error,
 *   syncing, syncFailed, requestPermission, unsubscribe, refreshStatus,
 *   syncIfNeeded, retrySync, pause, resume
 * }
 */
const usePushNotifications = (
  authenticatedFetch,
  { authenticated = false, hasNickname = false } = {}
) => {
  const [permission, setPermission] = useState(
    () => (typeof Notification !== "undefined" ? Notification.permission : "default")
  );
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [pauseStatus, setPauseStatus] = useState(EMPTY_PUSH_STATUS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);

  // Synchronous guard so two fast clicks cannot both start a pause/resume.
  const actionLock = useRef(false);
  // At most one automatic sync attempt per hook lifetime (page load).
  const autoSyncAttempted = useRef(false);
  // Prevent overlapping automatic/manual syncs.
  const syncInFlight = useRef(false);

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

  // ── Subscribe & save ───────────────────────────────────────────────────────
  /**
   * Always starts from a clean browser subscription. Reusing an old endpoint
   * can leave the server pointing at another account or at a dead endpoint.
   */
  const subscribeAndSave = useCallback(async () => {
    const registration = await navigator.serviceWorker.ready;

    const existing = await registration.pushManager.getSubscription();
    if (existing) {
      await existing.unsubscribe();
    }

    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    });

    const res = await request(`${API_BASE_URL}/push/subscribe`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ subscription }),
    });

    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      console.error(`[Push] Failed to save subscription | status=${res.status}`, body);
      throw new Error(body.message || "Failed to enable notifications");
    }

    // Pause state always comes from the server, never from local storage.
    const status = await refreshStatus();
    return Boolean(status?.subscribed);
  }, [request, refreshStatus]);

  // ── Request permission (explicit user action only) ─────────────────────────
  const requestPermission = async () => {
    if (!isPushSupported()) {
      console.warn("[Push] Browser does not support push notifications");
      return false;
    }

    // Only this explicit Enable path may prompt the user.
    const result = await Notification.requestPermission();
    setPermission(result);
    if (result !== "granted") return false;

    setSyncFailed(false);
    try {
      const saved = await subscribeAndSave();
      if (saved) autoSyncAttempted.current = true;
      return saved;
    } catch (err) {
      console.error("[Push] Subscription error:", err);
      setError(err.message || "Failed to enable notifications");
      setSyncFailed(true);
      return false;
    }
  };

  // ── Auto-sync / retry ──────────────────────────────────────────────────────
  const runSync = useCallback(async () => {
    if (!authenticated || !hasNickname || !isPushSupported()) return false;
    if (Notification.permission !== "granted") return false;
    if (!VAPID_PUBLIC_KEY) {
      setSyncFailed(true);
      return false;
    }
    if (syncInFlight.current) return false;

    syncInFlight.current = true;
    setSyncing(true);
    setSyncFailed(false);
    setError("");

    try {
      const status = await refreshStatus();
      if (!status) throw new Error("Failed to load notification status");
      if (status.subscribed) return true;

      const saved = await subscribeAndSave();
      if (!saved) throw new Error("Failed to save subscription");
      return true;
    } catch (err) {
      console.error("[Push] Auto-sync failed:", err);
      setSyncFailed(true);
      return false;
    } finally {
      syncInFlight.current = false;
      setSyncing(false);
    }
  }, [authenticated, hasNickname, refreshStatus, subscribeAndSave]);

  /**
   * Automatic entry point. Safe to call on every mount/modal open: the ref
   * guard guarantees at most one automatic attempt per page load, including
   * under StrictMode's double effect invocation.
   */
  const syncIfNeeded = useCallback(async () => {
    if (!authenticated || !hasNickname || !isPushSupported()) return false;
    if (Notification.permission !== "granted") return false;
    if (!VAPID_PUBLIC_KEY) {
      setSyncFailed(true);
      return false;
    }
    if (autoSyncAttempted.current) return false;

    autoSyncAttempted.current = true;
    return runSync();
  }, [authenticated, hasNickname, runSync]);

  /** Explicit Retry button path; bypasses the once-per-page-load guard. */
  const retrySync = useCallback(() => {
    autoSyncAttempted.current = true;
    return runSync();
  }, [runSync]);

  // Landing-page mount auto-sync. The modal-open trigger calls syncIfNeeded too.
  useEffect(() => {
    if (!authenticated || !hasNickname) return;
    if (permission !== "granted") return;
    if (!VAPID_PUBLIC_KEY) {
      setSyncFailed(true);
      return;
    }
    syncIfNeeded();
  }, [authenticated, hasNickname, permission, syncIfNeeded]);

  // ── Pause / resume ─────────────────────────────────────────────────────────
  const runAction = useCallback(
    async (path, body, fallbackMessage) => {
      if (actionLock.current) return null;

      actionLock.current = true;
      setLoading(true);
      setError("");

      try {
        const send = () =>
          request(`${API_BASE_URL}${path}`, {
            method: "POST",
            headers: authHeaders({ "Content-Type": "application/json" }),
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          });

        let res = await send();
        let data = await res.json().catch(() => ({}));

        // Granted but the server lost the record (e.g. browser data cleared
        // differently, account switch): repair silently, then retry once.
        if (
          res.status === 404 &&
          data.message === "Notifications aren't enabled" &&
          Notification.permission === "granted"
        ) {
          const synced = await runSync();
          if (synced) {
            res = await send();
            data = await res.json().catch(() => ({}));
          }
        }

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
    [request, runSync]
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

      autoSyncAttempted.current = true;
      setSyncFailed(false);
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
    syncing,
    syncFailed,
    requestPermission,
    unsubscribe,
    refreshStatus,
    syncIfNeeded,
    retrySync,
    pause,
    resume,
  };
};

export default usePushNotifications;
