import { useState, useEffect, useCallback, useRef } from "react";
import { useBlocker } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import { useSocket } from "../context/SocketContext.jsx";
import { fetchMessages } from "../services/api/messageApi.js";
import { play as playIncomingMessageSound } from "../services/sound/messageSound.js";

/**
 * useChat encapsulates the entire chat session state and socket event wiring.
 * The Chat page component becomes a pure renderer — no socket or API code inside it.
 */
const useChat = () => {
  const { userId, authenticatedFetch } = useAuth();
  const { socketRef, socket } = useSocket();

  // Set only after fetchMessages() resolves for the current conversation.
  // Live receive-message events that arrive earlier (fresh match, reconnect,
  // reload) must not play a sound, because they are history/state sync rather
  // than a new message the user is present for.
  const historyLoadedRef = useRef(false);
  // Keeps the socket handler reading the latest user id without re-registering
  // the whole listener set.
  const userIdRef = useRef(userId);
  userIdRef.current = userId;

  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [conversationId, setConversationId] = useState(null);
  const [partnerUserId, setPartnerUserId] = useState(null);
  const [partnerAvatarSeed, setPartnerAvatarSeed] = useState(null);
  const [partnerAvatarOptions, setPartnerAvatarOptions] = useState({});
  const [partnerNickname, setPartnerNickname] = useState(null);
  // Ref so event handlers / beforeunload / blocker always read the latest
  // conversationId without stale closures.
  const conversationIdRef = useRef(null);
  const [isMatching, setIsMatching] = useState(true);
  const isMatchingRef = useRef(true); // Track for reconnect handler
  const cancelledRef = useRef(false);
  const [isActive, setIsActive] = useState(true);
  const [localEnded, setLocalEnded] = useState(false);
  const [isTyping, setIsTyping] = useState(false);
  const [replyingTo, setReplyingTo] = useState(null); // { messageId, content, isOwn }
  const [connectionStatus, setConnectionStatus] = useState("connected");
  const typingTimeoutRef = useRef(null);

  // ── Friend request state ─────────────────────────────────────────────────
  const [friendStatus, setFriendStatus] = useState("none");
  const [friendshipId, setFriendshipId] = useState(null);
  const [friendNotice, setFriendNotice] = useState("");
  const [friendNoticeType, setFriendNoticeType] = useState("info");
  const friendRequestIdRef = useRef(null);
  const friendNoticeTimerRef = useRef(null);

  // ── Helper: emit leave-chat once and clear the ref ───────────────────────
  // Centralising emission here guarantees the ref is always nulled afterward
  // so duplicate emissions are impossible regardless of which code path fires.
  const emitLeaveChat = useCallback((convId) => {
    if (convId === undefined) return;
    socketRef.current?.emit("leave-chat", { conversationId: convId });
    conversationIdRef.current = null;
  }, [socketRef]);

  // ── Load message history when a match is found ───────────────────────────
  const loadHistory = useCallback(async (convId, liveMatch = false) => {
    historyLoadedRef.current = false;
    try {
      const { messages: history, isActive: active } =
        await fetchMessages(convId, authenticatedFetch);
      setMessages(history || []);
      // For a fresh live match, trust the socket state (isActive=true already set).
      // Only update isActive from the server when loading a pre-existing conversation
      // that might already be closed — prevents a stale false from blanking the screen.
      if (!liveMatch) {
        setIsActive(active);
      }
      // Only now can a receive-message event be treated as a live arrival.
      historyLoadedRef.current = true;
    } catch (err) {
      console.error("[useChat] Failed to load history:", err.message);
    }
  }, [authenticatedFetch]);

  // ── Friend state helpers ─────────────────────────────────────────────────
  const showFriendNotice = useCallback((message, type = "info") => {
    setFriendNotice(message);
    setFriendNoticeType(type);

    if (friendNoticeTimerRef.current) {
      clearTimeout(friendNoticeTimerRef.current);
    }
    friendNoticeTimerRef.current = setTimeout(() => {
      setFriendNotice("");
      friendNoticeTimerRef.current = null;
    }, 3000);
  }, []);

  const setFriendRequestState = useCallback((status, id = null) => {
    const normalizedId = id === null || id === undefined ? null : id.toString();
    friendRequestIdRef.current = normalizedId;
    setFriendStatus(status);
    setFriendshipId(normalizedId);
  }, []);

  const resetFriendState = useCallback(() => {
    friendRequestIdRef.current = null;
    setFriendStatus("none");
    setFriendshipId(null);
    setFriendNotice("");
    setFriendNoticeType("info");

    if (friendNoticeTimerRef.current) {
      clearTimeout(friendNoticeTimerRef.current);
      friendNoticeTimerRef.current = null;
    }
  }, []);

  // ── Socket event listeners ───────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return;

    const onMatchFound = ({ conversationId: convId, partnerUserId: pid, partnerAvatarSeed: pas, partnerAvatarOptions: pao, partnerNickname: pn }) => {
      // Never silently switch conversations
      if (conversationIdRef.current && !isMatchingRef.current) {
        console.warn("[useChat] Received match-found while already in active conversation — ignoring");
        return;
      }
      // A new match always starts with a clean friend-request state.
      resetFriendState();
      setConversationId(convId);
      setPartnerUserId(pid);
      setPartnerAvatarSeed(pas || null);
      setPartnerAvatarOptions(pao && typeof pao === "object" ? pao : {});
      setPartnerNickname(pn || null);
      conversationIdRef.current = convId;   // keep ref in sync
      setIsMatching(false);
      isMatchingRef.current = false;
      setIsActive(true);
      // Pass liveMatch=true so loadHistory won't overwrite isActive=true
      // with a stale server value while the conversation is actively in progress.
      historyLoadedRef.current = false;
      loadHistory(convId, true);
    };

    const onReceiveMessage = (message) => {
      const senderId = message?.sender?.toString();
      const currentUserId = userIdRef.current?.toString();
      const isFromPartner = Boolean(senderId) && senderId !== currentUserId;
      // Only real chat messages (text/GIF). System lines and game cards are
      // separate events, but this keeps them silent if one ever shares a path.
      const isChatMessage =
        !message?.type || message.type === "text" || message.type === "gif";

      if (historyLoadedRef.current && isFromPartner && isChatMessage) {
        playIncomingMessageSound();
      }

      setMessages((prev) => [...prev, message]);
    };

    const onMessageUnsent = ({ messageId }) => {
      setMessages((prev) => prev.filter((m) => m._id !== messageId));
    };

    const onMessageReaction = ({ messageId, reactions } = {}) => {
      if (!messageId) return;

      // The server already shapes this per recipient as [{ emoji, mine }], so
      // it can be stored as-is. If the message was unsent while the reaction
      // was in flight it is no longer in state and this map is a no-op.
      setMessages((prev) =>
        prev.map((message) =>
          message._id === messageId
            ? {
                ...message,
                reactions: Array.isArray(reactions) ? reactions : [],
              }
            : message
        )
      );
    };

    const onPartnerDisconnected = () => {
      setIsActive(false);
      setIsTyping(false);
      // A pending request can no longer be answered after the partner leaves.
      resetFriendState();
    };

    const onFriendRequestSent = ({ friendshipId: id } = {}) => {
      setFriendRequestState("sent", id ?? null);
    };

    const onFriendRequestReceived = ({ friendshipId: id } = {}) => {
      setFriendRequestState("received", id ?? null);
    };

    const onFriendRequestAccepted = ({ friendshipId: id, friend } = {}) => {
      setFriendRequestState("friends", id ?? null);
      showFriendNotice(
        `You and ${friend?.nickname || "your partner"} are now friends`,
        "success"
      );
    };

    const onFriendRequestDeclined = ({ friendshipId: id } = {}) => {
      const currentId = friendRequestIdRef.current;
      if (id && currentId && id.toString() !== currentId) return;

      setFriendRequestState("none", null);
      showFriendNotice("Friend request declined.");
    };

    const onFriendRequestCancelled = ({ friendshipId: id } = {}) => {
      const currentId = friendRequestIdRef.current;
      if (id && currentId && id.toString() !== currentId) return;

      setFriendRequestState("none", null);
      showFriendNotice("Friend request cancelled.");
    };

    const onFriendError = ({ message, code } = {}) => {
      if (code === "ALREADY_FRIENDS") {
        setFriendRequestState("friends", friendRequestIdRef.current);
        return;
      }
      if (code === "REQUEST_ALREADY_SENT") {
        setFriendRequestState("sent", friendRequestIdRef.current);
        return;
      }
      showFriendNotice(message || "Something went wrong.", "error");
    };

    // Ready for typing indicators — wire up 'typing' event from partner
    const onTyping = () => setIsTyping(true);
    const onStopTyping = () => setIsTyping(false);
    const onConnectError = (err) => console.error("[Socket] connection error:", err.message);

    // Re-emit match-me if the socket drops and reconnects
    const onConnect = () => {
      setConnectionStatus("connected");
      if (cancelledRef.current) return;
      if (isMatchingRef.current || conversationIdRef.current) {
        socket.emit("match-me");
      }
    };

    const onDisconnect = (reason) => {
      if (reason !== "io client disconnect") {
        setConnectionStatus("reconnecting");
      }
    };
    const onReconnect = () => setConnectionStatus("connected");
    const onReconnectFailed = () => setConnectionStatus("disconnected");

    socket.on("match-found", onMatchFound);
    socket.on("receive-message", onReceiveMessage);
    socket.on("message-unsent", onMessageUnsent);
    socket.on("message-reaction", onMessageReaction);
    socket.on("partner-disconnected", onPartnerDisconnected);
    socket.on("typing", onTyping);
    socket.on("stop-typing", onStopTyping);
    socket.on("connect_error", onConnectError);
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("reconnect", onReconnect);
    socket.on("reconnect_failed", onReconnectFailed);
    socket.on("friend-request-sent", onFriendRequestSent);
    socket.on("friend-request-received", onFriendRequestReceived);
    socket.on("friend-request-accepted", onFriendRequestAccepted);
    socket.on("friend-request-declined", onFriendRequestDeclined);
    socket.on("friend-request-cancelled", onFriendRequestCancelled);
    socket.on("friend-error", onFriendError);

    // Request a match as soon as we're wired up
    socket.emit("match-me");

    return () => {
      // Do NOT emit leave-chat here — it is emitted only from explicit actions:
      // handleEnd, handleNext, confirmed blocker navigation, and beforeunload.
      // Emitting here would double-fire on every React strict-mode remount and
      // on the "Next" flow where match-me must not see a stale active conversation.
      socket.off("match-found", onMatchFound);
      socket.off("receive-message", onReceiveMessage);
      socket.off("message-unsent", onMessageUnsent);
      socket.off("message-reaction", onMessageReaction);
      socket.off("partner-disconnected", onPartnerDisconnected);
      socket.off("typing", onTyping);
      socket.off("stop-typing", onStopTyping);
      socket.off("connect_error", onConnectError);
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("reconnect", onReconnect);
      socket.off("reconnect_failed", onReconnectFailed);
      socket.off("friend-request-sent", onFriendRequestSent);
      socket.off("friend-request-received", onFriendRequestReceived);
      socket.off("friend-request-accepted", onFriendRequestAccepted);
      socket.off("friend-request-declined", onFriendRequestDeclined);
      socket.off("friend-request-cancelled", onFriendRequestCancelled);
      socket.off("friend-error", onFriendError);
    };
  }, [
    socket,
    socketRef,
    loadHistory,
    resetFriendState,
    setFriendRequestState,
    showFriendNotice,
  ]);

  // ── Leave the matchmaking queue when this page unmounts ─────────────────
  // The socket is owned by SocketProvider and stays connected across route
  // changes, so leaving /chat while still on the "Finding someone…" screen
  // would otherwise leave a live waitingQueue entry with no match-found
  // listener here. Keep this separate from the listener effect above and read
  // refs inside the cleanup so there are no stale closure values.
  //
  // Why "leave-queue" instead of "leave-chat" is safe: it only removes this
  // socket's queue entry and clears its notifyTimer. It never closes a
  // conversation, leaves a room, or deletes messages. It is emitted only when
  // isMatchingRef is true and conversationIdRef is null, so an active chat,
  // reload/rejoin, handleNext, handleEnd, the blocker, and the Cancel button
  // keep their existing behavior.
  useEffect(() => {
    return () => {
      // Read the ref at cleanup time on purpose: SocketProvider may replace
      // the socket during this component's lifetime.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const socket = socketRef.current;
      if (!socket) return;
      if (!isMatchingRef.current) return;
      if (conversationIdRef.current !== null) return;

      socket.emit("leave-queue");
    };
    // Empty deps are intentional: this effect only needs its unmount cleanup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── beforeunload — tab close / browser refresh ───────────────────────────
  // Shows the native browser "Leave site?" dialog and emits leave-chat
  // synchronously (sendBeacon-style via socket) before the page unloads.
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (!conversationIdRef.current) return;
      // Trigger browser's native "Leave site?" confirmation
      e.preventDefault();
      e.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [emitLeaveChat]);

  // ── useBlocker — intercept in-app navigation ─────────────────────────────
  // IMPORTANT: the shouldBlock function MUST be stable (not recreated each render).
  // Closing over `isActive` (state) directly causes RR v7 to re-register the blocker
  // on every render → render loop → blank screen.
  // Solution: store the condition in a ref; the callback reads the ref and is
  // defined once with useCallback so React Router sees a single stable reference.
  const shouldBlockRef = useRef(false);
  shouldBlockRef.current =
    isActive && conversationIdRef.current !== null && !isMatching;

  const shouldBlock = useCallback(
    ({ currentLocation, nextLocation }) =>
      shouldBlockRef.current &&
      currentLocation.pathname !== nextLocation.pathname,
    [] // ← stable: no deps, reads ref at call time
  );

  const blocker = useBlocker(shouldBlock);

  // Confirm: user chose "Leave" — emit leave-chat then let navigation proceed
  const confirmBlocker = useCallback(() => {
    emitLeaveChat(conversationIdRef.current);
    blocker.proceed?.();
  }, [blocker, emitLeaveChat]);

  // Cancel: user chose "Stay" — reset blocker without leaving
  const cancelBlocker = useCallback(() => {
    blocker.reset?.();
  }, [blocker]);

  // ── Typing Indicator Logic ───────────────────────────────────────────────
  const handleInputChange = useCallback((e) => {
    const value = e.target.value;
    setInput(value);

    if (!isActive || !conversationIdRef.current) return;

    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }

    socketRef.current?.emit("typing", { conversationId: conversationIdRef.current });

    typingTimeoutRef.current = setTimeout(() => {
      socketRef.current?.emit("stop-typing", { conversationId: conversationIdRef.current });
    }, 2000);
  }, [isActive, socketRef]);

  // Clean up typing/notice timers on unmount
  useEffect(() => {
    return () => {
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
      }
      if (friendNoticeTimerRef.current) {
        clearTimeout(friendNoticeTimerRef.current);
      }
    };
  }, []);

  // ── Actions ──────────────────────────────────────────────────────────────
  const cancelReply = useCallback(() => setReplyingTo(null), []);

  const handleReply = useCallback((message) => {
    setReplyingTo({
      messageId: message._id,
      content: message.type === "gif" ? "GIF" : message.content,
      isOwn: message.sender === userId,
    });
  }, [userId]);

  const sendMessage = useCallback(() => {
    if (!input.trim() || !conversationId || !isActive || localEnded) return;
    socketRef.current?.emit("send-message", {
      conversationId,
      content: input.trim(),
      ...(replyingTo ? {
        replyTo: {
          messageId: replyingTo.messageId,
          content: replyingTo.content,
          senderIsYou: replyingTo.isOwn,
        }
      } : {}),
    });
    setInput("");
    cancelReply();
  }, [input, conversationId, isActive, localEnded, socketRef, replyingTo, cancelReply]);

  /**
   * Sends a GIF immediately. The server re-validates the URLs against the
   * Klipy allowlist; the client only forwards the fields the picker received.
   */
  const sendGif = useCallback((gif) => {
    if (!gif?.url || !gif?.previewUrl || !conversationId || !isActive || localEnded) return;

    socketRef.current?.emit("send-message", {
      conversationId,
      type: "gif",
      gif: {
        url: gif.url,
        previewUrl: gif.previewUrl,
        width: gif.width,
        height: gif.height,
      },
      ...(replyingTo ? {
        replyTo: {
          messageId: replyingTo.messageId,
          content: replyingTo.content,
          senderIsYou: replyingTo.isOwn,
        }
      } : {}),
    });
    cancelReply();
  }, [conversationId, isActive, localEnded, socketRef, replyingTo, cancelReply]);

  const unsendMessage = useCallback((messageId) => {
    if (!conversationId || !isActive || localEnded) return;
    socketRef.current?.emit("unsend-message", { 
      messageId, 
      conversationId 
    });
  }, [conversationId, isActive, localEnded, socketRef]);

  /**
   * Applies or removes the current user's reaction.
   * `emoji === null` removes it; the server also toggles the same emoji off.
   * UI callers pass null explicitly when the chip/button is already selected.
   */
  const reactToMessage = useCallback((messageId, emoji) => {
    if (!messageId || !conversationId || !isActive || localEnded) return;
    socketRef.current?.emit("react-message", { messageId, emoji });
  }, [conversationId, isActive, localEnded, socketRef]);

  const handleEnd = useCallback(() => {
    emitLeaveChat(conversationIdRef.current);
    historyLoadedRef.current = false;
    setLocalEnded(true);
    setPartnerNickname(null);
    resetFriendState();
  }, [emitLeaveChat, resetFriendState]);

  const handleCancelMatch = useCallback(() => {
    cancelledRef.current = true;
    emitLeaveChat(null);
    historyLoadedRef.current = false;
    setIsMatching(false);
    isMatchingRef.current = false;
    setLocalEnded(false);
    setIsActive(false);
    setMessages([]);
    setConversationId(null);
    setPartnerNickname(null);
    resetFriendState();
  }, [emitLeaveChat, resetFriendState]);

  const handleNext = useCallback(() => {
    cancelledRef.current = false;
    emitLeaveChat(conversationIdRef.current);
    historyLoadedRef.current = false;
    setConversationId(null);
    setPartnerUserId(null);
    setPartnerAvatarSeed(null);
    setPartnerAvatarOptions({});
    setPartnerNickname(null);
    setIsMatching(true);
    isMatchingRef.current = true;
    setMessages([]);
    setIsActive(true);
    setLocalEnded(false);
    setIsTyping(false);
    resetFriendState();
    socketRef.current?.emit("match-me");
  }, [emitLeaveChat, socketRef, resetFriendState]);

  // ── Friend request actions ───────────────────────────────────────────────
  // Every action is a no-op unless there is a live conversation the user has
  // not locally ended.
  const canFriendAction = isActive && !localEnded && conversationId !== null;

  const sendFriendRequest = useCallback(() => {
    if (!isActive || localEnded || !conversationId) return;
    if (friendStatus === "sent" || friendStatus === "friends") return;

    socketRef.current?.emit("send-friend-request", { conversationId });
  }, [isActive, localEnded, conversationId, friendStatus, socketRef]);

  const respondFriendRequest = useCallback((accept) => {
    if (!isActive || localEnded || !conversationId || !friendshipId) return;

    // The server notifies the requester on decline but sends nothing back to
    // the decliner, so clear the banner locally.
    if (!accept) {
      setFriendRequestState("none", null);
      showFriendNotice("Friend request declined.");
    }

    socketRef.current?.emit("respond-friend-request", {
      friendshipId,
      accept: Boolean(accept),
    });
  }, [
    isActive,
    localEnded,
    conversationId,
    friendshipId,
    socketRef,
    setFriendRequestState,
    showFriendNotice,
  ]);

  const cancelFriendRequest = useCallback(() => {
    if (!isActive || localEnded || !conversationId) return;
    if (!friendshipId) {
      // Reload edge case: the server knows a request exists, but the client
      // no longer has its friendshipId.
      showFriendNotice("Request already sent. It will expire automatically.", "error");
      return;
    }

    socketRef.current?.emit("cancel-friend-request", { friendshipId });
    setFriendRequestState("none", null);
    showFriendNotice("Friend request cancelled.");
  }, [
    isActive,
    localEnded,
    conversationId,
    friendshipId,
    socketRef,
    setFriendRequestState,
    showFriendNotice,
  ]);

  const handleKeyDown = useCallback(
    (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    },
    [sendMessage]
  );

  const insertEmoji = useCallback((emoji) => {
    setInput((prev) => prev + (emoji.native || ""));
  }, []);

  return {
    messages,
    input,
    setInput,
    conversationId,
    isMatching,
    isActive,
    localEnded,
    isTyping,
    userId,
    partnerUserId,
    partnerAvatarSeed,
    partnerAvatarOptions,
    partnerNickname,
    friendStatus,
    friendshipId,
    friendNotice,
    friendNoticeType,
    canFriendAction,
    sendFriendRequest,
    respondFriendRequest,
    cancelFriendRequest,
    handleInputChange,
    sendMessage,
    sendGif,
    unsendMessage,
    reactToMessage,
    handleEnd,
    handleNext,
    handleCancelMatch,
    handleKeyDown,
    insertEmoji,
    replyingTo,
    handleReply,
    cancelReply,
    connectionStatus,
    setConnectionStatus,
    socket,
    socketRef,
    // Blocker state for the confirmation modal in Chat.jsx
    isBlocking: blocker.state === "blocked",
    confirmBlocker,
    cancelBlocker,
  };
};

export default useChat;
