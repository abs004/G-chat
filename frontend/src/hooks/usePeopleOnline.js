import { useState, useEffect } from "react";
import { useSocket } from "../context/SocketContext.jsx";

/**
 * usePeopleOnline
 * ---------------
 * Subscribes to the backend''s "public-user-count" event and returns the
 * current number of unique authenticated users online.
 *
 * Returns null while the first count is still in-flight so callers can
 * distinguish "loading" from "genuinely zero users".
 *
 * Ordering guarantee (prevents the listener-registration race):
 *  1. Register "public-user-count" listener.
 *  2. Register "connect" listener (fires on every (re)connect).
 *  3. If the socket is already connected, emit "public-get-user-count"
 *     immediately so we receive the current count without waiting for the
 *     next connect/disconnect event.
 *
 * @returns {number|null} count — null while loading, number (≥0) once known
 */
export function usePeopleOnline() {
  const { socketRef } = useSocket();
  const [count, setCount] = useState(null);

  useEffect(() => {
    const subscribe = (socket) => {
      const handleCount = ({ count: c }) => setCount(c);
      socket.on("public-user-count", handleCount);

      // On every (re)connect: clear stale count and re-request a fresh one.
      // The backend emits public-user-count directly to the socket on connect,
      // but we also emit the request here for robustness.
      const handleConnect = () => {
        setCount(null);
        socket.emit("public-get-user-count");
      };
      socket.on("connect", handleConnect);

      // If the socket is already connected when we subscribe, request the
      // current count now — the "connect" event will not fire retroactively.
      if (socket.connected) {
        socket.emit("public-get-user-count");
      }

      return () => {
        socket.off("public-user-count", handleCount);
        socket.off("connect", handleConnect);
      };
    };

    // Fast path: socket instance already exists.
    if (socketRef.current) {
      return subscribe(socketRef.current);
    }

    // Slow path: SocketContext hasn''t finished the auth→connect cycle yet.
    // Poll briefly until the socket object is populated, then subscribe.
    let cleanup = null;
    const interval = setInterval(() => {
      if (socketRef.current) {
        clearInterval(interval);
        cleanup = subscribe(socketRef.current);
      }
    }, 100);

    return () => {
      clearInterval(interval);
      if (cleanup) cleanup();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return count;
}