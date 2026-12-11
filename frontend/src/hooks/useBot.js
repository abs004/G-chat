import { useCallback, useEffect, useRef, useState } from "react";
import { useSocket } from "../context/SocketContext.jsx";

const FALLBACK_NAME = "Umesh";
const MAX_MESSAGE_LENGTH = 1000;

let localMessageCounter = 0;

/** Local ids are only used as React keys; nothing is persisted. */
const nextMessageId = () => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  localMessageCounter += 1;
  return `bot-local-${Date.now()}-${localMessageCounter}`;
};

/**
 * Owns the memory-only Umesh bot state and wires the exact backend contract:
 *
 *   server → bot:available, bot:started, bot:typing, bot:message, bot:ended
 *   client → bot:start, bot:send, bot:leave
 *
 * No bot text is ever written to localStorage, sessionStorage or any other
 * storage. Everything below lives in React state/refs and disappears on
 * unmount, disconnect or session end.
 *
 * @param {{ waiting?: boolean }} [options]
 *   `waiting` is true while the user is in the matchmaking queue. Offers are
 *   only accepted in that state; a stale event can never show the card during
 *   a real chat.
 */
const useBot = ({ waiting = false } = {}) => {
  const { socket, socketRef } = useSocket();

  const [offer, setOffer] = useState(null);
  const [session, setSession] = useState(null);
  const [messages, setMessages] = useState([]);
  const [botTyping, setBotTyping] = useState(false);
  const [endedReason, setEndedReason] = useState(null);
  const [replyCount, setReplyCount] = useState(0);
  const [limitNotice, setLimitNotice] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const sessionRef = useRef(null);
  const waitingRef = useRef(waiting);
  const dismissedRef = useRef(false);
  const wasDisconnectedRef = useRef(false);
  const prevWaitingRef = useRef(waiting);

  waitingRef.current = waiting;

  const dropActiveSession = useCallback(() => {
    sessionRef.current = null;
    setSession(null);
    setMessages([]);
    setBotTyping(false);
    setReplyCount(0);
  }, []);

  const clearSession = useCallback(
    (reason = null) => {
      dropActiveSession();
      setEndedReason(reason);
    },
    [dropActiveSession]
  );

  // A new queue wait starts with a fresh offer card and no old notice. The
  // transition false → true happens after a real match (Next chat), while a
  // session ending leaves `waiting` true and therefore keeps the dismissal.
  // Leaving the queue (true → false) must also drop any bot transcript, even
  // if a bot:ended event was missed; a real match takes over the screen.
  useEffect(() => {
    if (waiting && !prevWaitingRef.current) {
      dismissedRef.current = false;
      setDismissed(false);
      setLimitNotice(false);
      setEndedReason(null);
      setOffer(null);
    } else if (!waiting && prevWaitingRef.current) {
      dropActiveSession();
    }
    prevWaitingRef.current = waiting;
  }, [waiting, dropActiveSession]);

  // Subscribe to the exact bot events. Refs keep handlers fresh without
  // re-registering listeners on every render.
  useEffect(() => {
    if (!socket) return undefined;

    const onAvailable = (payload = {}) => {
      if (!waitingRef.current) return;
      if (sessionRef.current || dismissedRef.current) return;
      setOffer({ name: payload.name || FALLBACK_NAME });
    };

    const onStarted = (payload = {}) => {
      const started = {
        name: payload.name || FALLBACK_NAME,
        intro: typeof payload.intro === "string" ? payload.intro : "",
        disclosure:
          typeof payload.disclosure === "string" ? payload.disclosure : "",
        maxReplies:
          Number.isFinite(Number(payload.maxReplies)) &&
          Number(payload.maxReplies) > 0
            ? Number(payload.maxReplies)
            : 0,
      };

      sessionRef.current = started;
      dismissedRef.current = false;
      setDismissed(false);
      setOffer(null);
      setLimitNotice(false);
      setEndedReason(null);
      setSession(started);
      setReplyCount(0);
      setBotTyping(false);
      setMessages(
        started.intro
          ? [
              {
                id: nextMessageId(),
                text: started.intro,
                from: "bot",
                createdAt: Date.now(),
              },
            ]
          : []
      );
    };

    const onTyping = (payload = {}) => {
      setBotTyping(Boolean(payload.on));
    };

    const onMessage = (payload = {}) => {
      if (!sessionRef.current) return;
      const text = typeof payload.text === "string" ? payload.text : "";
      if (!text) return;

      setMessages((prev) => [
        ...prev,
        {
          id: payload.id || nextMessageId(),
          text,
          from: "bot",
          createdAt: Date.now(),
        },
      ]);
      setReplyCount((count) => count + 1);
      setBotTyping(false);
    };

    const onEnded = (payload = {}) => {
      const reason =
        typeof payload.reason === "string" ? payload.reason : "error";

      // The server session is gone for every reason, so sending is closed even
      // while a "limit" transcript is still on screen.
      sessionRef.current = null;
      setBotTyping(false);
      setOffer(null);
      setEndedReason(reason);

      if (reason === "limit") {
        // Keep the transcript and the closing message visible. The ended chat
        // screen shows a note and a "Back to waiting" button; it must not
        // auto-return. Do not offer the bot again during this queue wait.
        dismissedRef.current = true;
        setDismissed(true);
        setLimitNotice(true);
        return;
      }

      // "match" switches straight to the real chat; every other reason returns
      // to the plain waiting screen quietly.
      setSession(null);
      setMessages([]);
      setReplyCount(0);
    };

    const onDisconnect = () => {
      // The server forgets in-memory bot state when the socket is gone.
      wasDisconnectedRef.current = true;
    };

    const onConnect = () => {
      if (!wasDisconnectedRef.current) return;
      wasDisconnectedRef.current = false;

      // Never keep stale bot messages across a reconnect.
      sessionRef.current = null;
      dismissedRef.current = false;
      setDismissed(false);
      setSession(null);
      setMessages([]);
      setBotTyping(false);
      setReplyCount(0);
      setOffer(null);
      setLimitNotice(false);
      setEndedReason(null);
    };

    socket.on("bot:available", onAvailable);
    socket.on("bot:started", onStarted);
    socket.on("bot:typing", onTyping);
    socket.on("bot:message", onMessage);
    socket.on("bot:ended", onEnded);
    socket.on("disconnect", onDisconnect);
    socket.on("connect", onConnect);

    return () => {
      socket.off("bot:available", onAvailable);
      socket.off("bot:started", onStarted);
      socket.off("bot:typing", onTyping);
      socket.off("bot:message", onMessage);
      socket.off("bot:ended", onEnded);
      socket.off("disconnect", onDisconnect);
      socket.off("connect", onConnect);
    };
  }, [socket]);

  // Leaving Chat entirely while a bot session is open tells the server to
  // forget it. Cleanup only emits; it never writes state after unmount.
  useEffect(
    () => () => {
      const activeSocket = socketRef.current;
      if (activeSocket && sessionRef.current) {
        activeSocket.emit("bot:leave");
      }
    },
    [socketRef]
  );

  const start = useCallback(() => {
    const activeSocket = socketRef.current;
    if (!activeSocket || !waitingRef.current || sessionRef.current) {
      return false;
    }

    // The offer card disappears immediately; a failed/ignored start cannot
    // bring it back for this queue wait.
    dismissedRef.current = true;
    setDismissed(true);
    setOffer(null);
    setEndedReason(null);
    setLimitNotice(false);
    activeSocket.emit("bot:start");
    return true;
  }, [socketRef]);

  const send = useCallback(
    (rawText) => {
      const activeSocket = socketRef.current;
      const text =
        typeof rawText === "string"
          ? rawText.trim().slice(0, MAX_MESSAGE_LENGTH)
          : "";

      if (!activeSocket || !sessionRef.current || !text) return false;

      setMessages((prev) => [
        ...prev,
        {
          id: nextMessageId(),
          text,
          from: "user",
          createdAt: Date.now(),
        },
      ]);
      activeSocket.emit("bot:send", { text });
      return true;
    },
    [socketRef]
  );

  const leave = useCallback(() => {
    const activeSocket = socketRef.current;
    if (activeSocket && sessionRef.current) {
      activeSocket.emit("bot:leave");
    }

    dismissedRef.current = true;
    setDismissed(true);
    setOffer(null);
    setLimitNotice(false);
    clearSession(sessionRef.current ? "left" : null);
  }, [socketRef, clearSession]);

  const dismissOffer = useCallback(() => {
    dismissedRef.current = true;
    setDismissed(true);
    setOffer(null);
  }, []);

  // Leaves the ended transcript for the plain waiting screen without leaving
  // the queue. The bot stays dismissed for the rest of this queue wait.
  const backToWaiting = useCallback(() => {
    dismissedRef.current = true;
    setDismissed(true);
    setOffer(null);
    dropActiveSession();
    setEndedReason(null);
  }, [dropActiveSession]);

  return {
    // Offer (only meaningful while the user is still in the queue)
    offerAvailable: waiting ? offer : null,
    // Session + transcript
    session,
    messages,
    botTyping,
    endedReason,
    replyCount,
    limitNotice,
    dismissed,
    // Actions
    start,
    send,
    leave,
    dismissOffer,
    backToWaiting,
  };
};

export default useBot;
