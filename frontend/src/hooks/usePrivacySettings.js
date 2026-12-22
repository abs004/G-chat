import { useEffect, useState } from "react";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";

/**
 * Shared logic for the privacy preferences shown on the Settings page.
 * The state, persistence and API calls live here so the page can be
 * remounted (refresh, direct URL, back navigation) without changing behavior.
 */
export default function usePrivacySettings({ authenticatedFetch, onNotify }) {
  // ── Privacy: appear offline ────────────────────────────────────────────────
  const [appearOffline, setAppearOffline] = useState(false);
  const [appearOfflineLoading, setAppearOfflineLoading] = useState(true);
  const [appearOfflineSaving, setAppearOfflineSaving] = useState(false);

  // ── Notifications: Campus Thread messages ──────────────────────────────────
  const [threadNotifications, setThreadNotifications] = useState(true);
  const [threadNotificationsLoading, setThreadNotificationsLoading] =
    useState(true);
  const [threadNotificationsSaving, setThreadNotificationsSaving] =
    useState(false);

  // ── Notifications: friend-online master switch ─────────────────────────────
  const [friendOnlineNotifications, setFriendOnlineNotifications] =
    useState(true);
  const [friendOnlineLoading, setFriendOnlineLoading] = useState(true);
  const [friendOnlineSaving, setFriendOnlineSaving] = useState(false);

  // ── Campus Thread: friend requests from thread messages ────────────────────
  // Stored as an opt-OUT so older accounts default to accepting requests.
  const [threadFriendRequestsOptOut, setThreadFriendRequestsOptOut] =
    useState(false);
  const [threadRequestsLoading, setThreadRequestsLoading] = useState(true);
  const [threadRequestsSaving, setThreadRequestsSaving] = useState(false);

  useEffect(() => {
    let active = true;

    (async () => {
      try {
        const res = await authenticatedFetch(`${API_BASE_URL}/profile`, {
          method: "GET",
          headers: { Authorization: `Bearer ${getToken()}` },
        });
        const data = await res.json().catch(() => ({}));
        const value = data?.data?.appearOffline ?? data?.appearOffline;
        const friendValue =
          data?.data?.friendOnlineNotifications ??
          data?.friendOnlineNotifications;
        const threadOptOut =
          data?.data?.threadFriendRequestsOptOut ??
          data?.threadFriendRequestsOptOut;
        const threadPush =
          data?.data?.threadNotifications ?? data?.threadNotifications;
        if (active && res.ok) {
          if (typeof value === "boolean") setAppearOffline(value);
          if (typeof friendValue === "boolean") {
            setFriendOnlineNotifications(friendValue);
          }
          if (typeof threadPush === "boolean") {
            setThreadNotifications(threadPush);
          }
          if (typeof threadOptOut === "boolean") {
            setThreadFriendRequestsOptOut(threadOptOut);
          }
        }
      } catch {
        // Keep the defaults; the toggles still work if this read failed.
      } finally {
        if (active) {
          setAppearOfflineLoading(false);
          setFriendOnlineLoading(false);
          setThreadNotificationsLoading(false);
          setThreadRequestsLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [authenticatedFetch]);

  const handleToggleAppearOffline = async () => {
    if (appearOfflineSaving || appearOfflineLoading) return;

    const next = !appearOffline;
    setAppearOfflineSaving(true);
    setAppearOffline(next);

    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/profile`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ appearOffline: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || "Failed to update privacy setting");
      }

      const saved = data?.data?.appearOffline ?? data?.appearOffline ?? next;
      setAppearOffline(Boolean(saved));
      onNotify?.(
        saved
          ? "You're appearing offline."
          : "You're visible to friends again."
      );
    } catch (err) {
      setAppearOffline(!next);
      onNotify?.(err.message || "Failed to update privacy setting", "error");
    } finally {
      setAppearOfflineSaving(false);
    }
  };

  const handleToggleFriendOnlineNotifications = async () => {
    if (friendOnlineSaving || friendOnlineLoading) return;

    const next = !friendOnlineNotifications;
    setFriendOnlineSaving(true);
    setFriendOnlineNotifications(next);

    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/profile`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ friendOnlineNotifications: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          data.message || "Failed to update notification setting"
        );
      }

      const saved =
        data?.data?.friendOnlineNotifications ??
        data?.friendOnlineNotifications ??
        next;
      setFriendOnlineNotifications(saved !== false);
      onNotify?.(
        saved
          ? "Friend online notifications on."
          : "Friend online notifications off."
      );
    } catch (err) {
      setFriendOnlineNotifications(!next);
      onNotify?.(
        err.message || "Failed to update notification setting",
        "error"
      );
    } finally {
      setFriendOnlineSaving(false);
    }
  };

  const handleToggleThreadNotifications = async () => {
    if (threadNotificationsSaving || threadNotificationsLoading) return;

    const next = !threadNotifications;
    setThreadNotificationsSaving(true);
    setThreadNotifications(next);

    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/profile`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ threadNotifications: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          data.message || "Failed to update notification setting"
        );
      }

      const saved =
        data?.data?.threadNotifications ?? data?.threadNotifications ?? next;
      setThreadNotifications(saved !== false);
      onNotify?.(
        saved
          ? "Campus Thread notifications on."
          : "Campus Thread notifications off."
      );
    } catch (err) {
      setThreadNotifications(!next);
      onNotify?.(
        err.message || "Failed to update notification setting",
        "error"
      );
    } finally {
      setThreadNotificationsSaving(false);
    }
  };

  const handleToggleThreadFriendRequests = async () => {
    if (threadRequestsSaving || threadRequestsLoading) return;

    // UI shows "allow" (checked) but the API stores the inverse opt-out.
    const nextOptOut = !threadFriendRequestsOptOut;
    setThreadRequestsSaving(true);
    setThreadFriendRequestsOptOut(nextOptOut);

    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/profile`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ threadFriendRequestsOptOut: nextOptOut }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          data.message || "Failed to update thread request setting"
        );
      }

      const saved =
        data?.data?.threadFriendRequestsOptOut ??
        data?.threadFriendRequestsOptOut ??
        nextOptOut;
      setThreadFriendRequestsOptOut(saved === true);
      onNotify?.(
        saved
          ? "Thread friend requests off."
          : "Thread friend requests on."
      );
    } catch (err) {
      setThreadFriendRequestsOptOut(!nextOptOut);
      onNotify?.(
        err.message || "Failed to update thread request setting",
        "error"
      );
    } finally {
      setThreadRequestsSaving(false);
    }
  };

  return {
    appearOffline,
    appearOfflineLoading,
    appearOfflineSaving,
    friendOnlineNotifications,
    friendOnlineLoading,
    friendOnlineSaving,
    threadNotifications,
    threadNotificationsLoading,
    threadNotificationsSaving,
    threadFriendRequestsOptOut,
    threadRequestsLoading,
    threadRequestsSaving,
    handleToggleAppearOffline,
    handleToggleFriendOnlineNotifications,
    handleToggleThreadNotifications,
    handleToggleThreadFriendRequests,
  };
}
