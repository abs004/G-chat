import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import {
  ChevronLeft,
  ChevronUp,
  Clock,
  Flag,
  Loader2,
  RefreshCw,
  Shield,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import { useSocket } from "../context/SocketContext.jsx";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";
import { getAvatarUrl } from "../utils/avatarUtils.js";
import ChatInputBar from "../components/chat/ChatInputBar.jsx";
import ChatSidebar from "../components/chat/ChatSidebar.jsx";
import GifPickerSheet from "../components/chat/GifPickerSheet.jsx";
import MessageList from "../components/chat/MessageList.jsx";

// Low-end phones: cap how many rows stay in the DOM. Older rows are dropped
// from the top (the "load older" button lets the user fetch them again).
const MAX_RENDERED_MESSAGES = 200;

const REPORT_REASONS = [
  { value: "harassment", label: "Harassment or bullying" },
  { value: "inappropriate", label: "Inappropriate content" },
  { value: "spam", label: "Spam or advertising" },
  { value: "impersonation", label: "Impersonation" },
  { value: "other", label: "Something else" },
];

const threadErrorText = (code, message) => {
  switch (code) {
    case "THREAD_RATE_LIMITED":
      return message || "You're sending messages too fast.";
    case "THREAD_MUTED":
      return message || "You're muted in Campus Thread right now.";
    case "THREAD_BANNED":
      return "You can't access Campus Thread right now.";
    case "THREAD_PENDING_LIMIT":
      return message || "You already have too many pending thread friend requests.";
    case "RATE_LIMITED":
      return message || "Too many thread friend requests today. Try again later.";
    case "THREAD_REQUESTS_OPTED_OUT":
      return "This person isn't accepting friend requests from the thread.";
    case "ALREADY_FRIENDS":
      return "You're already friends.";
    case "PARTNER_UNAVAILABLE":
      return "This person is currently unavailable.";
    case "FRIEND_LIMIT":
      return "One of you has reached the friend limit.";
    default:
      return message || "Something went wrong. Please try again.";
  }
};

/**
 * Small sender profile card triggered from a thread avatar/nickname.
 * Desktop: anchored to the tap point and clamped inside the viewport.
 * Mobile: a bottom sheet, matching the thread action sheet.
 */
function ThreadProfileCard({
  message,
  desktop,
  anchor,
  requesting,
  requestEntry,
  cancelling,
  error,
  onClose,
  onAddFriend,
  onCancelRequest,
}) {
  const cardRef = useRef(null);
  const [position, setPosition] = useState(anchor || { x: 16, y: 16 });

  useLayoutEffect(() => {
    if (!desktop) return;
    const card = cardRef.current;
    if (!card || !anchor) return;

    const rect = card.getBoundingClientRect();
    const margin = 8;
    setPosition({
      x: Math.max(
        margin,
        Math.min(anchor.x, window.innerWidth - rect.width - margin)
      ),
      y: Math.max(
        margin,
        Math.min(anchor.y, window.innerHeight - rect.height - margin)
      ),
    });
  }, [
    desktop,
    anchor,
    requesting,
    cancelling,
    error,
    requestEntry?.accepted,
    requestEntry?.friendshipId,
  ]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose();
    };
    const onScroll = () => onClose();
    const onResize = () => onClose();

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [onClose]);

  const messageId = String(message._id);
  const isModerated = message.moderated === true;
  const requested = Boolean(requestEntry);
  const isAccepted = requested && requestEntry.accepted;
  const isRequested = requested && !requestEntry.accepted;

  let actionArea;
  if (isModerated) {
    actionArea = (
      <p className="text-center text-[0.68rem] text-[#6B7280]">
        This message was removed by a moderator.
      </p>
    );
  } else if (isAccepted) {
    actionArea = (
      <div className="w-full rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-3 py-2.5 text-center text-xs font-semibold text-emerald-400">
        You&apos;re friends
      </div>
    );
  } else if (isRequested) {
    actionArea = (
      <div className="flex flex-col gap-2">
        <div className="w-full rounded-xl border border-white/[0.07] bg-white/[0.04] px-3 py-2.5 text-center text-xs font-semibold text-[#9CA3AF]">
          Request sent
        </div>
        {requestEntry.friendshipId && (
          <button
            type="button"
            onClick={() =>
              onCancelRequest(messageId, requestEntry.friendshipId)
            }
            disabled={cancelling}
            className="w-full rounded-xl border border-white/[0.08] bg-transparent px-3 py-2 text-xs font-semibold text-[#9CA3AF] transition-colors hover:border-red-500/25 hover:text-red-400 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cancelling ? "Cancelling…" : "Cancel request"}
          </button>
        )}
      </div>
    );
  } else {
    actionArea = (
      <button
        type="button"
        onClick={() => onAddFriend(messageId)}
        disabled={requesting}
        className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-500/25 bg-emerald-500/15 px-3 py-2.5 text-xs font-semibold text-emerald-400 transition-colors hover:bg-emerald-500/25 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
      >
        {requesting ? (
          <Loader2 size={13} className="animate-spin" />
        ) : (
          <UserPlus size={13} />
        )}
        {requesting ? "Sending…" : "Add friend"}
      </button>
    );
  }

  return (
    <div className="fixed inset-0 z-50" role="presentation">
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${message.nickname || "Member"} profile`}
        style={desktop ? { left: position.x, top: position.y } : undefined}
        className={
          desktop
            ? "absolute w-[280px] max-w-[calc(100vw-1rem)] rounded-2xl border border-white/[0.08] bg-[#111418] p-4 shadow-2xl"
            : "absolute inset-x-0 bottom-0 rounded-t-2xl border-t border-white/[0.08] bg-[#111418] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl"
        }
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close profile card"
          className="absolute right-3 top-3 border-none bg-transparent p-1 text-[#6B7280] hover:text-white cursor-pointer"
        >
          <X size={16} />
        </button>

        <div className="flex flex-col items-center gap-3 pt-1">
          <img
            src={getAvatarUrl(
              message.avatarSeed || "default",
              message.avatarOptions || {}
            )}
            alt=""
            className="h-16 w-16 object-cover"
          />
          <p className="max-w-full truncate text-sm font-semibold text-white">
            {message.nickname || "Anonymous"}
          </p>
        </div>

        <div className="mt-4">{actionArea}</div>
        {error && (
          <p
            role="alert"
            className="mt-2 text-center text-[0.68rem] font-medium text-red-400"
          >
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

export default function CampusThread() {
  const navigate = useNavigate();
  const { authenticatedFetch, userId, isAdmin } = useAuth();
  const { socket } = useSocket();

  const [status, setStatus] = useState("connecting"); // connecting|ready|banned|error
  const [messages, setMessages] = useState([]);
  const [profile, setProfile] = useState({
    nickname: "",
    avatarSeed: "default",
    avatarOptions: {},
  });
  const [canPost, setCanPost] = useState(false);
  const [slowMode, setSlowMode] = useState(false);
  const [slowModeSeconds, setSlowModeSeconds] = useState(10);
  const [mutedUntil, setMutedUntil] = useState(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState(null);
  const [notice, setNotice] = useState(null);
  const [replyTarget, setReplyTarget] = useState(null);
  const [gifOpen, setGifOpen] = useState(false);
  const [reportTarget, setReportTarget] = useState(null);
  const [reportReason, setReportReason] = useState("harassment");
  const [reportDescription, setReportDescription] = useState("");
  const [reporting, setReporting] = useState(false);
  const [requestingId, setRequestingId] = useState(null);
  const [cancellingId, setCancellingId] = useState(null);
  const [requestedIds, setRequestedIds] = useState({});
  const [canModerate, setCanModerate] = useState(Boolean(isAdmin));
  const [removeTarget, setRemoveTarget] = useState(null);
  const [removeReason, setRemoveReason] = useState("");
  const [removing, setRemoving] = useState(false);
  const [profileCard, setProfileCard] = useState(null);
  const [profileError, setProfileError] = useState("");

  const listRef = useRef(null);
  const noticeTimerRef = useRef(null);
  const historyLoadedRef = useRef(false);
  const loadingOlderRef = useRef(false);
  const requestTimerRef = useRef(null);

  const showNotice = useCallback((message, type = "info") => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setNotice({ message, type });
    noticeTimerRef.current = setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 5000);
  }, []);

  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (requestTimerRef.current) clearTimeout(requestTimerRef.current);
    },
    []
  );

  const closeProfileCard = useCallback(() => {
    setProfileCard(null);
    setProfileError("");
  }, []);

  const openProfileCard = useCallback((message, anchor) => {
    // Own messages never open a profile card; the server remains the source of
    // truth for the friend-request rules.
    if (!message?._id || message.mine) return;
    setProfileError("");
    setProfileCard({
      messageId: String(message._id),
      anchor: anchor || null,
      desktop:
        typeof window !== "undefined" &&
        window.matchMedia("(min-width: 768px)").matches,
    });
  }, []);

  const scrollToBottom = useCallback((behavior = "auto") => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  const loadHistory = useCallback(
    ({ before = null, replace = false } = {}) => {
      if (!socket) return;
      if (!replace) {
        // Scroll events can fire repeatedly before React re-renders, so guard
        // with a ref as well as the visible state.
        if (loadingOlderRef.current) return;
        loadingOlderRef.current = true;
        setLoadingOlder(true);
      }

      socket.emit("get-thread-history", { before }, (res) => {
        loadingOlderRef.current = false;
        setLoadingOlder(false);

        if (!res?.ok) {
          if (res?.code === "THREAD_BANNED") setStatus("banned");
          showNotice(threadErrorText(res?.code, res?.message), "error");
          return;
        }

        setHasMore(Boolean(res.hasMore));
        setNextBefore(res.nextBefore || null);

        const page = Array.isArray(res.messages) ? res.messages : [];

        if (replace) {
          historyLoadedRef.current = true;
          setMessages(page.slice(-MAX_RENDERED_MESSAGES));
          requestAnimationFrame(() => scrollToBottom());
        } else {
          setMessages((prev) => {
            const seen = new Set(prev.map((m) => String(m._id)));
            const older = page.filter((m) => !seen.has(String(m._id)));
            return [...older, ...prev].slice(-MAX_RENDERED_MESSAGES);
          });
        }
      });
    },
    [socket, scrollToBottom, showNotice]
  );

  // Join the room, load history once, and keep the room membership across
  // socket reconnects. Leaving on unmount is important: the room is public and
  // must not keep receiving events after the screen closes.
  useEffect(() => {
    if (!socket) return;

    let active = true;

    const join = () => {
      socket.emit("join-thread", {}, (res) => {
        if (!active) return;

        if (!res?.ok) {
          if (res?.code === "THREAD_BANNED") {
            setStatus("banned");
          } else {
            setStatus("error");
            showNotice(threadErrorText(res?.code, res?.message), "error");
          }
          return;
        }

        setStatus("ready");
        setProfile({
          nickname: res.nickname || "",
          avatarSeed: res.avatarSeed || "default",
          avatarOptions:
            res.avatarOptions && typeof res.avatarOptions === "object"
              ? res.avatarOptions
              : {},
        });
        setCanPost(Boolean(res.canPost));
        setSlowMode(Boolean(res.slowMode));
        setSlowModeSeconds(res.slowModeSeconds || 10);
        setMutedUntil(res.mutedUntil || null);
        setCanModerate(Boolean(res.isAdmin));

        if (!historyLoadedRef.current) {
          loadHistory({ replace: true });
        }
      });
    };

    const onThreadMessage = (message) => {
      if (!message?._id) return;
      setMessages((prev) => {
        if (prev.some((m) => String(m._id) === String(message._id))) return prev;
        return [...prev, message].slice(-MAX_RENDERED_MESSAGES);
      });
    };

    const onThreadMessageReaction = ({ messageId, reactions } = {}) => {
      if (!messageId) return;
      setMessages((prev) =>
        prev.map((message) =>
          String(message._id) === String(messageId)
            ? { ...message, reactions: Array.isArray(reactions) ? reactions : [] }
            : message
        )
      );
    };

    const onThreadMessageUnsent = ({ messageId } = {}) => {
      if (!messageId) return;
      setMessages((prev) =>
        prev.filter((m) => String(m._id) !== String(messageId))
      );
    };

    const onThreadMessageModerated = (message) => {
      if (!message?._id) return;
      const moderatedId = String(message._id);
      // Replace the message with the server-shaped placeholder (or the dimmed
      // original for admins). Any reply that quoted it loses its copied text
      // immediately, without waiting for a refresh.
      setMessages((prev) =>
        prev.map((existing) => {
          if (String(existing._id) === moderatedId) return message;
          if (
            existing.replyTo?.messageId &&
            String(existing.replyTo.messageId) === moderatedId
          ) {
            return {
              ...existing,
              replyTo: {
                ...existing.replyTo,
                content: null,
                type: "text",
                removed: true,
              },
            };
          }
          return existing;
        })
      );
    };

    const onThreadError = ({ code, message } = {}) => {
      if (code === "THREAD_BANNED") {
        setStatus("banned");
        setCanPost(false);
      }
      if (code === "THREAD_MUTED") {
        setCanPost(false);
      }
      showNotice(threadErrorText(code, message), "error");
    };

    const onRestriction = (payload = {}) => {
      if (payload.banned) {
        setStatus("banned");
        setCanPost(false);
        return;
      }
      setMutedUntil(payload.mutedUntil || null);
      setCanPost(!payload.mutedUntil);
    };

    const onFriendAccepted = ({ friendshipId } = {}) => {
      if (!friendshipId) return;
      setRequestedIds((prev) => {
        const next = { ...prev };
        for (const [messageId, entry] of Object.entries(next)) {
          if (String(entry.friendshipId) === String(friendshipId)) {
            next[messageId] = { ...entry, accepted: true };
          }
        }
        return next;
      });
    };

    const onFriendCancelled = ({ friendshipId } = {}) => {
      if (!friendshipId) return;
      setRequestedIds((prev) => {
        const next = { ...prev };
        for (const [messageId, entry] of Object.entries(next)) {
          if (String(entry.friendshipId) === String(friendshipId)) {
            delete next[messageId];
          }
        }
        return next;
      });
    };

    // A reconnect may have missed broadcasts; re-fetch the latest page instead
    // of trusting the local list. Older pages remain reachable again.
    const onConnect = () => {
      historyLoadedRef.current = false;
      join();
    };

    socket.on("thread-message", onThreadMessage);
    socket.on("thread-message-reaction", onThreadMessageReaction);
    socket.on("thread-message-unsent", onThreadMessageUnsent);
    socket.on("thread-message-moderated", onThreadMessageModerated);
    socket.on("thread-error", onThreadError);
    socket.on("thread-restriction-updated", onRestriction);
    socket.on("friend-request-accepted", onFriendAccepted);
    socket.on("friend-request-cancelled", onFriendCancelled);
    socket.on("connect", onConnect);

    join();

    return () => {
      active = false;
      socket.off("thread-message", onThreadMessage);
      socket.off("thread-message-reaction", onThreadMessageReaction);
      socket.off("thread-message-unsent", onThreadMessageUnsent);
      socket.off("thread-message-moderated", onThreadMessageModerated);
      socket.off("thread-error", onThreadError);
      socket.off("thread-restriction-updated", onRestriction);
      socket.off("friend-request-accepted", onFriendAccepted);
      socket.off("friend-request-cancelled", onFriendCancelled);
      socket.off("connect", onConnect);
      socket.emit("leave-thread");
    };
  }, [socket, loadHistory, scrollToBottom, showNotice]);

  const handleScroll = (event) => {
    const el = event?.currentTarget || listRef.current;
    if (!el) return;

    // Fetch the previous page when the user scrolls near the top. The button
    // in the list stays for keyboard/screen-reader users.
    if (
      status === "ready" &&
      hasMore &&
      messages.length < MAX_RENDERED_MESSAGES &&
      !loadingOlderRef.current &&
      nextBefore &&
      el.scrollTop < 80
    ) {
      loadHistory({ before: nextBefore, replace: false });
    }
  };

  const buildReplyPayload = () =>
    replyTarget?.messageId ? { messageId: String(replyTarget.messageId) } : null;

  const handleSend = () => {
    const text = input.trim();
    if (!text || !socket || sending || !canPost) return;

    setSending(true);

    const replyTo = buildReplyPayload();
    socket.emit("send-thread-message", { content: text, ...(replyTo ? { replyTo } : {}) }, (res) => {
      setSending(false);
      if (!res?.ok) {
        if (res?.code === "THREAD_BANNED") setStatus("banned");
        if (res?.code === "THREAD_MUTED") setCanPost(false);
        showNotice(threadErrorText(res?.code, res?.message), "error");
        return;
      }
      setInput("");
      setReplyTarget(null);
    });
  };

  const sendGif = useCallback(
    (gif) => {
      if (!socket || !canPost) return;

      const replyTo = buildReplyPayload();
      socket.emit(
        "send-thread-message",
        { type: "gif", gif, ...(replyTo ? { replyTo } : {}) },
        (res) => {
          if (!res?.ok) {
            if (res?.code === "THREAD_BANNED") setStatus("banned");
            if (res?.code === "THREAD_MUTED") setCanPost(false);
            showNotice(threadErrorText(res?.code, res?.message), "error");
            return;
          }
          setReplyTarget(null);
        }
      );
    },
    // buildReplyPayload only reads refs/state included here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [socket, canPost, showNotice, replyTarget]
  );

  const handleReact = (messageId, emoji) => {
    if (!socket) return;
    // `emoji === null` removes the reaction. The server broadcasts the
    // aggregated per-viewer chip list back to the room.
    socket.emit("react-thread-message", { messageId: String(messageId), emoji });
  };

  const handleUnsend = (messageId) => {
    if (!socket) return;
    socket.emit("unsend-thread-message", { messageId }, (res) => {
      if (res?.ok) {
        setMessages((prev) =>
          prev.filter((m) => String(m._id) !== String(messageId))
        );
        return;
      }
      showNotice(threadErrorText(res?.code, res?.message), "error");
    });
  };

  const handleAddFriend = (messageId) => {
    if (!socket || requestingId) return;

    const key = String(messageId);
    setRequestingId(key);
    setProfileError("");

    if (requestTimerRef.current) clearTimeout(requestTimerRef.current);
    requestTimerRef.current = setTimeout(() => setRequestingId(null), 10000);

    socket.emit("send-friend-request-from-thread", { messageId }, (res) => {
      if (requestTimerRef.current) {
        clearTimeout(requestTimerRef.current);
        requestTimerRef.current = null;
      }
      setRequestingId(null);

      if (res?.ok) {
        setRequestedIds((prev) => ({
          ...prev,
          [key]: {
            friendshipId: res.friendshipId ? String(res.friendshipId) : null,
            accepted: Boolean(res.accepted),
          },
        }));
        showNotice(
          res.accepted
            ? "You're now friends."
            : "Friend request sent. Check the Friends tab.",
          "success"
        );
        return;
      }

      // A duplicate request is a success from the user's point of view.
      if (
        res?.code === "REQUEST_ALREADY_SENT" ||
        res?.code === "ALREADY_FRIENDS"
      ) {
        setRequestedIds((prev) => ({
          ...prev,
          [key]: { friendshipId: null, accepted: true },
        }));
        setProfileError("");
        return;
      }

      const errorText = threadErrorText(res?.code, res?.message);
      setProfileError(errorText);
      showNotice(errorText, "error");
    });
  };

  const handleCancelRequest = (messageId, friendshipId) => {
    if (!socket || !friendshipId || cancellingId) return;

    const key = String(messageId);
    setCancellingId(key);
    setProfileError("");

    socket.emit("cancel-friend-request", { friendshipId }, (res) => {
      setCancellingId(null);
      if (res?.ok) {
        setRequestedIds((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        setProfileError("");
        showNotice("Friend request cancelled.", "info");
        return;
      }
      const errorText = threadErrorText(res?.code, res?.message);
      setProfileError(errorText);
      showNotice(errorText, "error");
    });
  };

  const submitReport = async () => {
    if (!reportTarget || reporting) return;
    setReporting(true);

    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({
          threadMessageId: String(reportTarget._id),
          reason: reportReason,
          description: reportDescription.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Failed to submit report");

      setReportTarget(null);
      setReportDescription("");
      showNotice("Report submitted. We will review it shortly.", "success");
    } catch (err) {
      showNotice(err.message || "Failed to submit report", "error");
    } finally {
      setReporting(false);
    }
  };

  const submitRemoval = async () => {
    if (!removeTarget || removing) return;
    setRemoving(true);
    const removedId = String(removeTarget._id);
    const reason = removeReason.trim();

    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/thread/messages/${removedId}/delete`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getToken()}`,
          },
          body: JSON.stringify(reason ? { reason } : {}),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Failed to remove message");

      // The socket broadcast normally updates every client. Apply the admin
      // view locally too, so the action is immediate even if the socket is
      // reconnecting.
      setMessages((prev) =>
        prev.map((message) => {
          if (String(message._id) === removedId) {
            return {
              ...message,
              moderated: true,
              adminView: true,
              reactions: [],
              removedAt: new Date().toISOString(),
              removedBy: profile.nickname || "Moderator",
              removedReason: reason || null,
            };
          }
          if (
            message.replyTo?.messageId &&
            String(message.replyTo.messageId) === removedId
          ) {
            return {
              ...message,
              replyTo: {
                ...message.replyTo,
                content: null,
                type: "text",
                removed: true,
              },
            };
          }
          return message;
        })
      );

      setRemoveTarget(null);
      setRemoveReason("");
      showNotice("Message removed for everyone.", "success");
    } catch (err) {
      showNotice(err.message || "Failed to remove message", "error");
    } finally {
      setRemoving(false);
    }
  };

  const rendered = useMemo(() => messages.slice(-MAX_RENDERED_MESSAGES), [messages]);
  const canLoadOlder =
    hasMore && messages.length < MAX_RENDERED_MESSAGES && Boolean(nextBefore);
  const profileMessage = profileCard
    ? messages.find(
        (message) => String(message._id) === profileCard.messageId
      )
    : null;

  // Thread-specific actions appended to the shared long-press/context menu.
  // Add friend no longer lives here: it is offered from the sender profile card
  // so it can also expose the pending/cancel state.
  const getThreadMenuActions = (message, { isOwn } = {}) => {
    if (isOwn || message.moderated) return [];

    const actions = [
      {
        key: "report",
        label: "Report",
        icon: <Flag size={16} />,
        onSelect: () => {
          setReportTarget(message);
          setReportReason("harassment");
          setReportDescription("");
        },
      },
    ];

    if (canModerate) {
      actions.push({
        key: "remove",
        label: "Remove",
        icon: <Trash2 size={16} />,
        tone: "danger",
        onSelect: () => {
          setRemoveTarget(message);
          setRemoveReason("");
        },
      });
    }

    return actions;
  };

  const listTopContent = (
    <>
      {canLoadOlder && (
        <button
          onClick={() => loadHistory({ before: nextBefore, replace: false })}
          disabled={loadingOlder}
          className="self-center flex items-center gap-1.5 text-[0.7rem] font-semibold text-[#9CA3AF] hover:text-white bg-white/[0.03] border border-white/[0.07] rounded-full px-3.5 py-2 cursor-pointer transition-colors disabled:opacity-50"
        >
          {loadingOlder ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <ChevronUp size={13} />
          )}
          Load older messages
        </button>
      )}

      {hasMore &&
        !canLoadOlder &&
        messages.length >= MAX_RENDERED_MESSAGES && (
          <p className="self-center text-[0.62rem] text-[#4B5563] py-1">
            Showing the latest {MAX_RENDERED_MESSAGES} messages to keep the
            thread fast on this device.
          </p>
        )}
    </>
  );

  const listEmptyContent =
    status === "connecting" ? (
      <div className="flex flex-col items-center gap-3 py-16 text-[#6B7280]">
        <Loader2 size={22} className="animate-spin text-emerald-400" />
        <p className="text-xs">Opening Campus Thread…</p>
      </div>
    ) : status === "error" ? (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <p className="text-[#6B7280] text-xs">Couldn't open Campus Thread.</p>
        <button
          onClick={() => window.location.reload()}
          className="flex items-center gap-1.5 text-xs font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2 cursor-pointer"
        >
          <RefreshCw size={13} /> Try again
        </button>
      </div>
    ) : status === "ready" ? (
      <div className="flex flex-col items-center gap-2 py-16 text-center">
        <div className="w-11 h-11 rounded-2xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center">
          <Clock size={19} />
        </div>
        <p className="text-white text-sm font-semibold">Nothing here yet</p>
        <p className="text-[#6B7280] text-xs max-w-xs leading-relaxed">
          Be the first to start a conversation. Everyone sees your nickname and
          avatar, not your account.
        </p>
      </div>
    ) : null;

  return (
    <div
      className="fixed inset-0 flex flex-col bg-[#0D0F12] text-white"
      style={{ fontFamily: "'Sora', sans-serif" }}
    >
      <div className="flex flex-1 min-h-0">
        <ChatSidebar variant="thread" userId={userId} />

        <main className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
          {/* Desktop Back Button (matches 1v1 chat) */}
          <button
            onClick={() => navigate("/chat-landing")}
            className="hidden md:flex absolute top-3 left-4 items-center gap-1 bg-transparent text-[#6B7280] hover:text-white border-none transition-colors duration-200 z-10 text-sm font-medium"
          >
            <ChevronLeft size={18} />
            Back
          </button>

          {/* Mobile top bar (matches 1v1 chat) */}
          <div className="shrink-0 flex md:hidden items-center justify-between bg-[#111418] border-b border-white/[0.06] px-4 py-3">
            <button
              onClick={() => navigate("/chat-landing")}
              className="flex items-center gap-1 bg-transparent text-[#6B7280] hover:text-white border-none transition-colors duration-200 text-sm font-medium"
            >
              <ChevronLeft size={18} />
              Back
            </button>
            <div className="flex items-center gap-0">
              <img src="/logo.png" alt="G-Chat" className="h-14 w-auto -mr-3" />
              <span
                className="text-white font-semibold text-lg tracking-tight leading-tight"
                style={{ fontFamily: "'Sora', sans-serif" }}
              >
                G-Chat
              </span>
            </div>
            <div className="w-11 shrink-0" aria-hidden="true" />
          </div>

          {/* Thread header */}
          <header className="shrink-0 border-b border-white/[0.06] bg-[#111418] px-4 md:pl-28 md:pr-6 py-2.5 flex items-center justify-between gap-3 min-h-[52px]">
            <div className="min-w-0">
              <h1 className="text-white font-semibold text-sm sm:text-base truncate">
                Campus Thread
              </h1>
              <p className="text-[#6B7280] text-[0.68rem] truncate">
                Public · everyone on campus · last 72 hours
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {slowMode && (
                <span className="hidden sm:inline-flex items-center gap-1.5 text-[0.62rem] font-semibold text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-full px-2.5 py-1">
                  Slow mode · {slowModeSeconds}s
                </span>
              )}
              {profile.nickname && (
                <span className="hidden sm:inline-flex items-center gap-1.5 text-[0.68rem] font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-full px-2.5 py-1 shrink-0 max-w-[10rem] truncate">
                  {profile.nickname}
                </span>
              )}
            </div>
          </header>

          {/* Compact moderation / retention notice */}
          <div className="shrink-0 px-4 sm:px-6 py-1.5 border-b border-white/[0.04] bg-white/[0.015] flex items-center gap-2 text-[0.65rem] text-[#6B7280]">
            <Shield size={12} className="text-emerald-400 shrink-0" />
            <span className="truncate">
              Moderated public chat. Messages disappear after 72 hours.
            </span>
          </div>

          {notice && (
            <div
              role={notice.type === "error" ? "alert" : "status"}
              className={`shrink-0 mx-3 sm:mx-6 mt-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
                notice.type === "error"
                  ? "bg-red-500/10 border-red-500/20 text-red-400"
                  : notice.type === "success"
                    ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400"
                    : "bg-white/[0.04] border-white/[0.08] text-[#D1D5DB]"
              }`}
            >
              {notice.message}
            </div>
          )}

          {status === "banned" ? (
            <div className="flex-1 flex items-center justify-center px-6">
              <div className="max-w-sm text-center flex flex-col items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-red-500/10 text-red-400 flex items-center justify-center">
                  <Shield size={22} />
                </div>
                <p className="text-white font-semibold text-sm">
                  Campus Thread unavailable
                </p>
                <p className="text-[#6B7280] text-xs leading-relaxed">
                  You can't read or post in Campus Thread right now. If you think
                  this is a mistake, contact support.
                </p>
                <button
                  onClick={() => navigate("/chat-landing")}
                  className="mt-2 text-xs font-semibold px-4 py-2.5 rounded-xl bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.08] cursor-pointer transition-colors"
                >
                  Back to landing
                </button>
              </div>
            </div>
          ) : (
            <>
              <MessageList
                variant="thread"
                messages={rendered}
                userId={userId}
                isActive={status === "ready"}
                listRef={listRef}
                onScroll={handleScroll}
                topContent={listTopContent}
                emptyContent={listEmptyContent}
                onOpenProfile={openProfileCard}
                getMessageMenuActions={getThreadMenuActions}
                onReply={(target) =>
                  setReplyTarget({
                    messageId: target._id,
                    content: target.type === "gif" ? "GIF" : target.content || "",
                    isOwn: Boolean(target.mine),
                  })
                }
                unsendMessage={handleUnsend}
                onReact={handleReact}
              />

              {mutedUntil && !canPost ? (
                <div className="shrink-0 border-t border-white/[0.06] bg-[#111418] px-4 py-4 text-center text-xs text-amber-400">
                  You're muted in Campus Thread until{" "}
                  {new Date(mutedUntil).toLocaleString()}.
                </div>
              ) : (
                <ChatInputBar
                  input={input}
                  onInputChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      handleSend();
                    }
                  }}
                  onSend={handleSend}
                  onOpenGifs={() => setGifOpen(true)}
                  canPlayGame={false}
                  isActive={canPost && status === "ready"}
                  localEnded={false}
                  botMode={true}
                  showChatControls={true}
                  insertEmoji={(emoji) =>
                    setInput((prev) => prev + (emoji.native || ""))
                  }
                  replyingTo={replyTarget}
                  cancelReply={() => setReplyTarget(null)}
                  placeholder="Message Campus Thread…"
                />
              )}
            </>
          )}
        </main>
      </div>

      <GifPickerSheet
        open={gifOpen && canPost && status === "ready"}
        onClose={() => setGifOpen(false)}
        onSelect={sendGif}
        authenticatedFetch={authenticatedFetch}
      />

      {profileCard && profileMessage && (
        <ThreadProfileCard
          message={profileMessage}
          desktop={profileCard.desktop}
          anchor={profileCard.anchor}
          requesting={requestingId === String(profileMessage._id)}
          requestEntry={requestedIds[String(profileMessage._id)]}
          cancelling={cancellingId === String(profileMessage._id)}
          error={profileError}
          onClose={closeProfileCard}
          onAddFriend={handleAddFriend}
          onCancelRequest={handleCancelRequest}
        />
      )}

      {removeTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Remove thread message"
        >
          <div className="w-full max-w-md bg-[#111418] border border-white/[0.08] rounded-2xl p-5 flex flex-col gap-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-white font-semibold text-sm">
                  Remove message for everyone
                </h2>
                <p className="text-[#6B7280] text-[0.68rem] mt-0.5">
                  The message is replaced with a moderator-removal placeholder.
                  The original stays available to admins for moderation.
                </p>
              </div>
              <button
                onClick={() => !removing && setRemoveTarget(null)}
                aria-label="Close remove dialog"
                className="text-[#6B7280] hover:text-white bg-transparent border-none cursor-pointer p-1"
              >
                <X size={18} />
              </button>
            </div>

            <div className="rounded-xl bg-white/[0.04] border border-white/[0.07] px-3 py-2.5 text-xs text-[#9CA3AF]">
              {removeTarget.type === "gif" ? (
                <span className="italic">GIF message</span>
              ) : (
                <span className="line-clamp-3">{removeTarget.content}</span>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[0.68rem] font-semibold uppercase tracking-wider text-[#6B7280]">
                Reason (optional)
              </label>
              <textarea
                value={removeReason}
                onChange={(event) => setRemoveReason(event.target.value)}
                placeholder="Short note for other moderators"
                maxLength={200}
                rows={2}
                className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2.5 text-xs text-white placeholder-[#4B5563] outline-none focus:border-red-500/40 resize-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => setRemoveTarget(null)}
                disabled={removing}
                className="text-xs font-semibold px-3.5 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.08] cursor-pointer transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={submitRemoval}
                disabled={removing}
                className="flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-xl bg-red-500/15 border border-red-500/25 text-red-400 hover:bg-red-500/25 cursor-pointer transition-colors disabled:opacity-50"
              >
                {removing && <Loader2 size={12} className="animate-spin" />}
                Remove message
              </button>
            </div>
          </div>
        </div>
      )}

      {reportTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Report thread message"
        >
          <div className="w-full max-w-md bg-[#111418] border border-white/[0.08] rounded-2xl p-5 flex flex-col gap-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-white font-semibold text-sm">
                  Report message
                </h2>
                <p className="text-[#6B7280] text-[0.68rem] mt-0.5">
                  The moderators will see this message and its surrounding
                  context.
                </p>
              </div>
              <button
                onClick={() => !reporting && setReportTarget(null)}
                aria-label="Close report dialog"
                className="text-[#6B7280] hover:text-white bg-transparent border-none cursor-pointer p-1"
              >
                <X size={18} />
              </button>
            </div>

            <div className="rounded-xl bg-white/[0.04] border border-white/[0.07] px-3 py-2.5 text-xs text-[#9CA3AF]">
              {reportTarget.type === "gif" ? (
                <span className="italic">GIF message</span>
              ) : (
                <span className="line-clamp-3">{reportTarget.content}</span>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[0.68rem] font-semibold uppercase tracking-wider text-[#6B7280]">
                Reason
              </label>
              <div className="grid grid-cols-1 gap-1.5">
                {REPORT_REASONS.map((reason) => (
                  <button
                    key={reason.value}
                    type="button"
                    onClick={() => setReportReason(reason.value)}
                    className={`text-left text-xs font-medium rounded-xl border px-3 py-2.5 cursor-pointer transition-colors ${
                      reportReason === reason.value
                        ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400"
                        : "bg-white/[0.03] border-white/[0.07] text-[#9CA3AF] hover:bg-white/[0.06]"
                    }`}
                  >
                    {reason.label}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              value={reportDescription}
              onChange={(event) => setReportDescription(event.target.value)}
              placeholder="Anything else the moderators should know? (optional)"
              maxLength={500}
              rows={3}
              className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2.5 text-xs text-white placeholder-[#4B5563] outline-none focus:border-emerald-500/40 resize-none"
            />

            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => setReportTarget(null)}
                disabled={reporting}
                className="text-xs font-semibold px-3.5 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.08] cursor-pointer transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={submitReport}
                disabled={reporting}
                className="flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-xl bg-amber-500/15 border border-amber-500/25 text-amber-400 hover:bg-amber-500/25 cursor-pointer transition-colors disabled:opacity-50"
              >
                {reporting && <Loader2 size={12} className="animate-spin" />}
                Submit report
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
