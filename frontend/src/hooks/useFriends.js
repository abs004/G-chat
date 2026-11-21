import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import { useSocket } from "../context/SocketContext.jsx";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";

/**
 * Loads the authenticated user's accepted friends.
 *
 * Refreshes on mount, on window focus, and whenever a friend-error arrives.
 * A friend-removed event updates the list immediately without a refetch.
 * There is no polling timer.
 */
const useFriends = () => {
  const { authenticatedFetch, authReady, token, nickname } = useAuth();
  const { socket } = useSocket();
  const [friends, setFriends] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requestIdRef = useRef(0);

  const canLoad = Boolean(authReady && token && nickname);

  const load = useCallback(
    async ({ silent = false } = {}) => {
      if (!authReady || !token || !nickname) return;

      const requestId = ++requestIdRef.current;
      if (!silent) setLoading(true);
      setError("");

      try {
        const res = await authenticatedFetch(`${API_BASE_URL}/friends`, {
          headers: {
            Authorization: `Bearer ${getToken()}`,
          },
        });
        const payload = await res.json();

        if (!res.ok) {
          throw new Error(payload.message || "Failed to load friends");
        }

        if (requestId !== requestIdRef.current) return;

        const list =
          payload?.data?.friends ?? payload?.friends ?? [];
        setFriends(Array.isArray(list) ? list : []);
      } catch (err) {
        if (requestId === requestIdRef.current) {
          setError(err.message || "Failed to load friends");
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false);
        }
      }
    },
    [authenticatedFetch, authReady, token, nickname]
  );

  // Initial load and whenever the auth identity changes.
  useEffect(() => {
    if (!canLoad) {
      setFriends([]);
      setLoading(false);
      return;
    }

    load();
  }, [canLoad, load]);

  // Refresh whenever the tab/window regains focus.
  useEffect(() => {
    if (!canLoad) return;

    const handleFocus = () => load({ silent: true });
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [canLoad, load]);

  // Live updates. These listeners are removed on unmount and on socket change.
  useEffect(() => {
    if (!socket || !canLoad) return;

    const handleFriendRemoved = ({ friendshipId } = {}) => {
      if (!friendshipId) return;
      setFriends((prev) =>
        prev.filter(
          (friend) => String(friend.friendshipId) !== String(friendshipId)
        )
      );
    };
    const handleFriendError = () => load({ silent: true });

    socket.on("friend-removed", handleFriendRemoved);
    socket.on("friend-error", handleFriendError);

    return () => {
      socket.off("friend-removed", handleFriendRemoved);
      socket.off("friend-error", handleFriendError);
    };
  }, [socket, canLoad, load]);

  const refresh = useCallback(() => load(), [load]);

  const removeFriendLocally = useCallback((friendshipId) => {
    setFriends((prev) =>
      prev.filter(
        (friend) => String(friend.friendshipId) !== String(friendshipId)
      )
    );
  }, []);

  /** Applies a partial update (e.g. notifyOnline) without a refetch. */
  const patchFriendLocally = useCallback((friendshipId, patch) => {
    setFriends((prev) =>
      prev.map((friend) =>
        String(friend.friendshipId) === String(friendshipId)
          ? { ...friend, ...patch }
          : friend
      )
    );
  }, []);

  return {
    friends,
    loading,
    error,
    refresh,
    removeFriendLocally,
    patchFriendLocally,
  };
};

export default useFriends;
