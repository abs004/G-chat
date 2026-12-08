import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import { useSocket } from "../context/SocketContext.jsx";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";

/**
 * Pending friend requests that came from Campus Thread messages.
 *
 * The payload deliberately contains only the sender's current public
 * nickname/avatar — never the triggering message text, an account id, email,
 * or private profile field.
 * Requests are answered through the existing respond-friend-request event, so
 * the accept/decline behaviour stays identical to chat-originated requests.
 */
export default function useThreadFriendRequests() {
  const { authenticatedFetch, authReady, token, nickname } = useAuth();
  const { socket } = useSocket();

  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [respondingId, setRespondingId] = useState(null);
  const requestIdRef = useRef(0);
  const fallbackTimerRef = useRef(null);

  const canLoad = Boolean(authReady && token && nickname);

  const load = useCallback(
    async ({ silent = false } = {}) => {
      if (!canLoad) return;

      const requestId = ++requestIdRef.current;
      if (!silent) setLoading(true);
      setError("");

      try {
        const res = await authenticatedFetch(
          `${API_BASE_URL}/friends/thread-requests`,
          { headers: { Authorization: `Bearer ${getToken()}` } }
        );
        const payload = await res.json();
        if (!res.ok) {
          throw new Error(payload.message || "Failed to load thread requests");
        }
        if (requestId !== requestIdRef.current) return;

        const list = payload?.data?.requests ?? payload?.requests ?? [];
        setRequests(Array.isArray(list) ? list : []);
      } catch (err) {
        if (requestId === requestIdRef.current) {
          setError(err.message || "Failed to load thread requests");
        }
      } finally {
        if (requestId === requestIdRef.current) setLoading(false);
      }
    },
    [authenticatedFetch, canLoad]
  );

  useEffect(() => {
    if (!canLoad) {
      setRequests([]);
      setLoading(false);
      return;
    }
    load();
  }, [canLoad, load]);

  useEffect(() => {
    if (!canLoad) return;
    const onFocus = () => load({ silent: true });
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [canLoad, load]);

  // Live updates: a new request, an acceptance, a decline, or a cancellation
  // all change what belongs in this list.
  useEffect(() => {
    if (!socket || !canLoad) return;

    const refresh = () => load({ silent: true });
    socket.on("friend-request-received", refresh);
    socket.on("friend-request-accepted", refresh);
    socket.on("friend-request-declined", refresh);
    socket.on("friend-request-cancelled", refresh);

    return () => {
      socket.off("friend-request-received", refresh);
      socket.off("friend-request-accepted", refresh);
      socket.off("friend-request-declined", refresh);
      socket.off("friend-request-cancelled", refresh);
    };
  }, [socket, canLoad, load]);

  useEffect(
    () => () => {
      if (fallbackTimerRef.current) clearTimeout(fallbackTimerRef.current);
    },
    []
  );

  const respond = useCallback(
    (friendshipId, accept) => {
      if (!socket || !friendshipId || respondingId) return;

      setRespondingId(String(friendshipId));
      socket.emit("respond-friend-request", { friendshipId, accept });

      if (fallbackTimerRef.current) clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = setTimeout(() => {
        setRespondingId(null);
        load({ silent: true });
      }, 10000);

      if (!accept) {
        // The server does not echo a declaration back to the recipient, so
        // remove it optimistically; a refetch corrects any race.
        setRequests((prev) =>
          prev.filter((r) => String(r.friendshipId) !== String(friendshipId))
        );
      }
    },
    [socket, respondingId, load]
  );

  // Accepted requests leave the pending list once the event arrives.
  useEffect(() => {
    if (!socket) return;
    const clear = () => setRespondingId(null);
    socket.on("friend-request-accepted", clear);
    socket.on("friend-request-declined", clear);
    return () => {
      socket.off("friend-request-accepted", clear);
      socket.off("friend-request-declined", clear);
    };
  }, [socket]);

  return { requests, loading, error, respondingId, refresh: load, respond };
}
