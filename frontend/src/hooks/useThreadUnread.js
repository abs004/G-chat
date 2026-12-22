import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { useSocket } from "../context/SocketContext.jsx";

export const CAMPUS_THREAD_PATH = "/campus-thread";

/**
 * Tracks whether the signed-in user has unread Campus Thread messages.
 *
 * The server remains the source of truth: the hook fetches a boolean on mount
 * and every socket reconnect, then listens for the lightweight `thread-unread`
 * live hint. On `/campus-thread` the dot is always cleared locally because the
 * page's `join-thread` handler also advances the durable read marker.
 */
export default function useThreadUnread() {
  const { socket } = useSocket();
  const { pathname } = useLocation();
  const onThreadPage = pathname === CAMPUS_THREAD_PATH;
  const [unread, setUnread] = useState(false);

  useEffect(() => {
    if (onThreadPage) {
      setUnread(false);
      return undefined;
    }
    if (!socket) {
      setUnread(false);
      return undefined;
    }

    let active = true;
    let requestSeq = 0;
    let liveEventVersion = 0;

    const requestUnread = () => {
      if (!socket.connected) return;
      const requestId = ++requestSeq;
      const liveAtRequest = liveEventVersion;
      socket.emit("get-thread-unread", {}, (res) => {
        if (!active || requestId !== requestSeq) return;
        if (!res?.ok) return;
        if (res.unread === true) {
          setUnread(true);
        } else if (liveEventVersion === liveAtRequest) {
          setUnread(false);
        }
      });
    };

    const onThreadUnread = (payload) => {
      if (!active) return;
      if (payload === true || payload?.unread === true) {
        liveEventVersion += 1;
        setUnread(true);
      }
    };

    const onConnect = () => {
      requestUnread();
    };

    socket.on("thread-unread", onThreadUnread);
    socket.on("connect", onConnect);
    if (socket.connected) requestUnread();

    return () => {
      active = false;
      socket.off("thread-unread", onThreadUnread);
      socket.off("connect", onConnect);
    };
  }, [socket, onThreadPage]);

  return onThreadPage ? false : unread;
}
