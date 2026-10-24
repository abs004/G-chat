import { useState } from "react";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";

// ── Helper ────────────────────────────────────────────────────────────────────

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

// ── Hook ──────────────────────────────────────────────────────────────────────

/**
 * Manages the browser push notification subscription lifecycle:
 *   - Requests permission from the user
 *   - Subscribes via the Push API and saves the endpoint to the backend
 *   - Provides an unsubscribe path
 *
 * Returns { permission, isSubscribed, requestPermission, unsubscribe }
 */
const usePushNotifications = () => {
  const [permission, setPermission] = useState(
    () => (typeof Notification !== "undefined" ? Notification.permission : "default")
  );
  const [isSubscribed, setIsSubscribed] = useState(false);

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
      const res = await fetch(`${API_BASE_URL}/push/subscribe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ subscription }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        console.error(`[Push] Failed to save subscription | status=${res.status}`, body);
        return false;
      }

      setIsSubscribed(true);
      return true;
    } catch (err) {
      console.error("[Push] Subscription error:", err);
      return false;
    }
  };

  // ── Unsubscribe ───────────────────────────────────────────────────────────
  const unsubscribe = async () => {
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await subscription.unsubscribe();
      }

      await fetch(`${API_BASE_URL}/push/subscribe`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${getToken()}`,
        },
      });

      setIsSubscribed(false);
    } catch (err) {
      console.error("[Push] Unsubscribe error:", err);
    }
  };

  return { permission, isSubscribed, requestPermission, unsubscribe };
};

export default usePushNotifications;
