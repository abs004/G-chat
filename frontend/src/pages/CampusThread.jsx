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
import IncomingFriendRequest from "../components/chat/IncomingFriendRequest.jsx";
import MessageList from "../components/chat/MessageList.jsx";

// Low-end phones: cap how many rows stay in the DOM. Older rows are dropped
// from the top (the "load older" button lets the user fetch them again).
const MAX_RENDERED_MESSAGES = 200;

// Receiving a flood of thread requests must never bury the screen. Extra
// requests remain in the Friends tab and are not queued here.
const MAX_THREAD_REQUEST_POPUPS = 5;

const REPORT_REASONS = [
  { value: "harassment", label: "Harassment or bullying" },
  { value: "inappropriate", label: "Inappropriate content" },
  { value: "spam", label: "Spam or advertising" },
  { value: "impersonation", label: "Impersonation" },
  { value: "other", label: "Something else" },
];

// A report must never leave the dialog stuck in the submitting state. The
// request is small, so anything beyond this is treated as a retryable timeout.
const REPORT_TIMEOUT_MS = 12000;

const threadErrorText = (code, message) => {
  switch (code) {
    case "THREAD_RATE_LIMITED":
      return message || "You're sending messages too fast.";
    case "THREAD_MUTED":
      return message || "You're muted in Campus Thread right now.";
    case "THREAD_ADMIN_ONLY":
      return message || "Only admins can post right now.";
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
    message.relationship,
    message.friendshipId,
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
  const relationship = message.relationship || "none";
  const friendshipId = message.friendshipId || null;

  let actionArea;
  if (isModerated) {
    actionArea = (
      <p className="text-center text-[0.68rem] text-[#6B7280]">
        {message.autoHidden
          ? "This message is hidden pending review."
          : "This message was removed by a moderator."}
      </p>
    );
  } else if (relationship === "friend") {
    actionArea = (
      <div className="w-full rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-3 py-2.5 text-center text-xs font-semibold text-emerald-400">
        You&apos;re friends
      </div>
    );
  } else if (relationship === "pending_sent") {
    actionArea = (
      <div className="flex flex-col gap-2">
        <div className="w-full rounded-xl border border-white/[0.07] bg-white/[0.04] px-3 py-2.5 text-center text-xs font-semibold text-[#9CA3AF]">
          Request sent
        </div>
        {friendshipId && (
          <button
            type="button"
            onClick={() => onCancelRequest(messageId, friendshipId)}
            disabled={cancelling}
            className="w-full rounded-xl border border-white/[0.08] bg-transparent px-3 py-2 text-xs font-semibold text-[#9CA3AF] transition-colors hover:border-red-500/25 hover:text-red-400 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cancelling ? "Cancelling…" : "Cancel request"}
          </button>
        )}
      </div>
    );
  } else if (relationship === "pending_received") {
    // Deliberately a note rather than a second accept/decline surface: the
    // Friends tab already owns that flow and remains the single place where
    // pending requests can be answered.
    actionArea = (
      <div className="w-full rounded-xl border border-amber-500/20 bg-amber-500/10 px-3 py-2.5 text-center text-[0.7rem] font-medium leading-relaxed text-amber-300">
        They sent you a friend request. Accept it from the Friends tab.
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
  const [adminOnly, setAdminOnly] = useState(false);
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
  const [reportError, setReportError] = useState("");
  const [reporting, setReporting] = useState(false);
  const [requestingId, setRequestingId] = useState(null);
  const [cancellingId, setCancellingId] = useState(null);
  const [canModerate, setCanModerate] = useState(Boolean(isAdmin));
  const [removeTarget, setRemoveTarget] = useState(null);
  const [removeReason, setRemoveReason] = useState("");
  const [removing, setRemoving] = useState(false);
  const [profileCard, setProfileCard] = useState(null);
  const [profileError, setProfileError] = useState("");
  const [threadRequestQueue, setThreadRequestQueue] = useState([]);
  const [respondingRequestId, setRespondingRequestId] = useState(null);
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const [menuCloseSignal, setMenuCloseSignal] = useState(0);

  // A non-admin is locked out of posting only while the admin-only switch is
  // on; mute/ban state stays in `canPost`, exactly as before.
  const postingBlockedByAdminOnly = adminOnly && !canModerate;
  const canSend = canPost && !postingBlockedByAdminOnly;

  const listRef = useRef(null);
  const noticeTimerRef = useRef(null);
  const historyLoadedRef = useRef(false);
  const loadingOlderRef = useRef(false);
  const requestTimerRef = useRef(null);
  const responseTimerRef = useRef(null);
  // Synchronous guard: two taps can land before React re-renders `reporting`.
  const reportingRef = useRef(false);
  // A ref mirror of `messages` so socket callbacks can read the rows the user
  // currently holds without re-subscribing on every message change.
  const messagesRef = useRef([]);

  const showNotice = useCallback((message, type = "info") => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setNotice({ message, type });
    noticeTimerRef.current = setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 5000);
  }, []);

  const removeThreadRequest = useCallback((friendshipId) => {
    if (!friendshipId) return;
    const key = String(friendshipId);
    setThreadRequestQueue((prev) =>
      prev.filter((item) => String(item.friendshipId) !== key)
    );
    setRespondingRequestId((current) => (current === key ? null : current));
    if (responseTimerRef.current) {
      clearTimeout(responseTimerRef.current);
      responseTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const applyRelationships = useCallback((relationships) => {
    if (!relationships) return;
    setMessages((prev) =>
      prev.map((message) => {
        const update = relationships[String(message._id)];
        if (!update) return message;
        return {
          ...message,
          relationship: update.relationship || "none",
          friendshipId: update.friendshipId || null,
          relationshipExpiresAt: update.expiresAt || null,
        };
      })
    );
  }, []);

  // Asks the server to recompute the relationship for every row the user
  // currently holds. The server resolves senders itself, so the client never
  // needs (or receives) a user id. One batched Friendship query per call.
  const refreshRelationships = useCallback(() => {
    if (!socket) return;
    const messageIds = [];
    for (const message of messagesRef.current) {
      if (!message?._id || message.mine || message.moderated) continue;
      messageIds.push(String(message._id));
    }
    if (messageIds.length === 0) return;
    socket.emit("get-thread-relationships", { messageIds }, (res) => {
      if (res?.ok) applyRelationships(res.relationships);
    });
  }, [socket, applyRelationships]);

  const updateMessageRelationship = useCallback((messageId, patch) => {
    setMessages((prev) =>
      prev.map((message) =>
        String(message._id) === String(messageId)
          ? { ...message, ...patch }
          : message
      )
    );
  }, []);

  // Pending thread requests expire after 72 hours. The TTL deletion itself is
  // silent, so this timer flips the local card at the same instant the server
  // would start reporting the pair as "none".
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const timers = [];
    const now = Date.now();
    for (const message of messages) {
      if (
        message?.relationship !== "pending_sent" &&
        message?.relationship !== "pending_received"
      ) {
        continue;
      }
      if (!message.relationshipExpiresAt) continue;
      const expiresAt = new Date(message.relationshipExpiresAt).getTime();
      if (!Number.isFinite(expiresAt)) continue;
      const delay = expiresAt - now;
      if (delay <= 0 || delay > 2147483647) continue;
      timers.push(
        setTimeout(() => {
          const marker = Date.now();
          setMessages((prev) =>
            prev.map((row) => {
              if (row.relationship !== "pending_sent" && row.relationship !== "pending_received") {
                return row;
              }
              if (!row.relationshipExpiresAt) return row;
              const rowExpiry = new Date(row.relationshipExpiresAt).getTime();
              if (!Number.isFinite(rowExpiry) || rowExpiry > marker) return row;
              return {
                ...row,
                relationship: "none",
                friendshipId: null,
                relationshipExpiresAt: null,
              };
            })
          );
        }, delay + 250)
      );
    }
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, [messages]);

  // Close queued thread popups when their 72-hour request expiry passes. The
  // server cleanup also emits a close event, but the TTL index can delete the
  // row silently, so the client keeps its own timer as a backstop.
  useEffect(() => {
    if (threadRequestQueue.length === 0) return undefined;
    const timers = [];
    const now = Date.now();
    for (const request of threadRequestQueue) {
      if (!request.expiresAt) continue;
      const expiresAt = new Date(request.expiresAt).getTime();
      if (!Number.isFinite(expiresAt)) continue;
      const delay = expiresAt - now;
      if (delay <= 0) {
        removeThreadRequest(request.friendshipId);
        continue;
      }
      if (delay > 2147483647) continue;
      timers.push(
        setTimeout(
          () => removeThreadRequest(request.friendshipId),
          delay + 500
        )
      );
    }
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, [threadRequestQueue, removeThreadRequest]);

  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (requestTimerRef.current) clearTimeout(requestTimerRef.current);
      if (responseTimerRef.current) clearTimeout(responseTimerRef.current);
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
        // History also carries the current switches, so a reconnect or an
        // older-page fetch self-heals any missed live broadcast.
        if (typeof res.slowMode === "boolean") setSlowMode(res.slowMode);
        if (res.slowModeSeconds) setSlowModeSeconds(res.slowModeSeconds);
        if (typeof res.adminOnly === "boolean") setAdminOnly(res.adminOnly);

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
        setAdminOnly(Boolean(res.adminOnly));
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
          if (String(existing._id) === moderatedId) {
            // Keep the viewer's own report flag: a moderation broadcast has no
            // per-viewer report lookup and must not make Report reappear.
            return existing.reportedByMe
              ? { ...message, reportedByMe: true }
              : message;
          }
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

    // One batched event can carry several removed messages. Apply the
    // server-shaped rows and scrub all quoted snapshots in a single pass.
    const onThreadMessagesModerated = ({ messages } = {}) => {
      if (!Array.isArray(messages) || messages.length === 0) return;
      const byId = new Map(
        messages
          .filter((message) => message?._id)
          .map((message) => [String(message._id), message])
      );
      if (byId.size === 0) return;

      setMessages((prev) =>
        prev.map((existing) => {
          const replacement = byId.get(String(existing._id));
          if (replacement) {
            return existing.reportedByMe
              ? { ...replacement, reportedByMe: true }
              : replacement;
          }
          if (
            existing.replyTo?.messageId &&
            byId.has(String(existing.replyTo.messageId))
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

    // A moderator restored an auto-hidden message. The server sends the full
    // original shape again, so simply replace the local placeholder.
    const onThreadMessageRestored = (message) => {
      if (!message?._id) return;
      const restoredId = String(message._id);
      setMessages((prev) =>
        prev.map((existing) =>
          String(existing._id) === restoredId
            ? existing.reportedByMe
              ? { ...message, reportedByMe: true }
              : message
            : existing
        )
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

    // Live switch broadcast from the admin dashboard. Flipping this never
    // touches `input`, so a non-admin's in-progress draft survives the lock.
    const onThreadSettingsUpdated = (payload = {}) => {
      if (typeof payload.slowMode === "boolean") {
        setSlowMode(payload.slowMode);
      }
      if (payload.slowModeSeconds) {
        setSlowModeSeconds(payload.slowModeSeconds);
      }
      if (typeof payload.adminOnly === "boolean") {
        setAdminOnly(payload.adminOnly);
      }
    };

    // All friend events that can change a viewer's relationship with a thread
    // sender funnel into one lightweight refresh. The server recomputes the
    // state for the rows this client holds; we never try to correlate senders
    // locally (which would require an account identifier).
    const onThreadFriendRequestReceived = (payload = {}) => {
      const friendshipId = payload?.friendshipId;
      if (!friendshipId) return;
      const key = String(friendshipId);
      setThreadRequestQueue((prev) => {
        if (prev.some((item) => String(item.friendshipId) === key)) return prev;
        if (prev.length >= MAX_THREAD_REQUEST_POPUPS) return prev;
        return [
          ...prev,
          {
            friendshipId: key,
            nickname: payload.nickname || "Someone",
            avatarSeed: payload.avatarSeed || "default",
            avatarOptions:
              payload.avatarOptions && typeof payload.avatarOptions === "object"
                ? payload.avatarOptions
                : {},
            expiresAt: payload.expiresAt || null,
          },
        ];
      });
    };

    const onThreadFriendRequestClosed = ({ friendshipId } = {}) => {
      removeThreadRequest(friendshipId);
    };

    const onFriendRelationshipChanged = (payload = {}) => {
      // Accepted/declined/cancelled events may also close a popup when the
      // request was already queued on this client.
      if (payload?.friendshipId) removeThreadRequest(payload.friendshipId);
      refreshRelationships();
    };

    const onFriendAccepted = ({ friendshipId, friend } = {}) => {
      removeThreadRequest(friendshipId);
      showNotice(
        `You and ${friend?.nickname || "they"} are now friends`,
        "success"
      );
      refreshRelationships();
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
    socket.on("thread-messages-moderated", onThreadMessagesModerated);
    socket.on("thread-message-restored", onThreadMessageRestored);
    socket.on("thread-error", onThreadError);
    socket.on("thread-restriction-updated", onRestriction);
    socket.on("thread-settings-updated", onThreadSettingsUpdated);
    socket.on("thread-friend-request-received", onThreadFriendRequestReceived);
    socket.on("thread-friend-request-closed", onThreadFriendRequestClosed);
    socket.on("friend-request-sent", onFriendRelationshipChanged);
    socket.on("friend-request-received", onFriendRelationshipChanged);
    socket.on("friend-request-accepted", onFriendAccepted);
    socket.on("friend-request-cancelled", onFriendRelationshipChanged);
    socket.on("friend-request-declined", onFriendRelationshipChanged);
    socket.on("connect", onConnect);

    join();

    return () => {
      active = false;
      socket.off("thread-message", onThreadMessage);
      socket.off("thread-message-reaction", onThreadMessageReaction);
      socket.off("thread-message-unsent", onThreadMessageUnsent);
      socket.off("thread-message-moderated", onThreadMessageModerated);
      socket.off("thread-messages-moderated", onThreadMessagesModerated);
      socket.off("thread-message-restored", onThreadMessageRestored);
      socket.off("thread-error", onThreadError);
      socket.off("thread-restriction-updated", onRestriction);
      socket.off("thread-settings-updated", onThreadSettingsUpdated);
      socket.off("thread-friend-request-received", onThreadFriendRequestReceived);
      socket.off("thread-friend-request-closed", onThreadFriendRequestClosed);
      socket.off("friend-request-sent", onFriendRelationshipChanged);
      socket.off("friend-request-received", onFriendRelationshipChanged);
      socket.off("friend-request-accepted", onFriendAccepted);
      socket.off("friend-request-cancelled", onFriendRelationshipChanged);
      socket.off("friend-request-declined", onFriendRelationshipChanged);
      socket.off("connect", onConnect);
      socket.emit("leave-thread");
    };
  }, [
    socket,
    loadHistory,
    scrollToBottom,
    showNotice,
    refreshRelationships,
    removeThreadRequest,
  ]);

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
    if (!text || !socket || sending || !canSend) return;

    setSending(true);

    const replyTo = buildReplyPayload();
    socket.emit("send-thread-message", { content: text, ...(replyTo ? { replyTo } : {}) }, (res) => {
      setSending(false);
      if (!res?.ok) {
        if (res?.code === "THREAD_BANNED") setStatus("banned");
        if (res?.code === "THREAD_MUTED") setCanPost(false);
        if (res?.code === "THREAD_ADMIN_ONLY") setAdminOnly(true);
        showNotice(threadErrorText(res?.code, res?.message), "error");
        return;
      }
      setInput("");
      setReplyTarget(null);
    });
  };

  const sendGif = useCallback(
    (gif) => {
      if (!socket || !canSend) return;

      const replyTo = buildReplyPayload();
      socket.emit(
        "send-thread-message",
        { type: "gif", gif, ...(replyTo ? { replyTo } : {}) },
        (res) => {
          if (!res?.ok) {
            if (res?.code === "THREAD_BANNED") setStatus("banned");
            if (res?.code === "THREAD_MUTED") setCanPost(false);
            if (res?.code === "THREAD_ADMIN_ONLY") setAdminOnly(true);
            showNotice(threadErrorText(res?.code, res?.message), "error");
            return;
          }
          setReplyTarget(null);
        }
      );
    },
    // buildReplyPayload only reads refs/state included here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [socket, canSend, showNotice, replyTarget]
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
        updateMessageRelationship(key, {
          relationship: res.accepted ? "friend" : "pending_sent",
          friendshipId: res.friendshipId ? String(res.friendshipId) : null,
          relationshipExpiresAt: null,
        });
        showNotice(
          res.accepted
            ? "You're now friends."
            : "Friend request sent. Check the Friends tab.",
          "success"
        );
        // Sync every other row from the same sender (the server resolves the
        // sender; the client never learns an id).
        refreshRelationships();
        return;
      }

      // A duplicate request is not a failure from the user's point of view:
      // show "Request sent" + Cancel, exactly like a fresh request.
      if (res?.code === "REQUEST_ALREADY_SENT") {
        updateMessageRelationship(key, {
          relationship: "pending_sent",
          friendshipId: res.friendshipId ? String(res.friendshipId) : null,
        });
        setProfileError("");
        refreshRelationships();
        return;
      }

      if (res?.code === "ALREADY_FRIENDS") {
        updateMessageRelationship(key, {
          relationship: "friend",
          friendshipId: null,
          relationshipExpiresAt: null,
        });
        setProfileError("");
        refreshRelationships();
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
        updateMessageRelationship(key, {
          relationship: "none",
          friendshipId: null,
          relationshipExpiresAt: null,
        });
        setProfileError("");
        showNotice("Friend request cancelled.", "info");
        refreshRelationships();
        return;
      }
      const errorText = threadErrorText(res?.code, res?.message);
      setProfileError(errorText);
      showNotice(errorText, "error");
    });
  };

  const closeReportDialog = useCallback(() => {
    setReportTarget(null);
    setReportReason("harassment");
    setReportDescription("");
    setReportError("");
  }, []);

  const submitReport = async () => {
    if (!reportTarget || reportingRef.current) return;

    const messageId = String(reportTarget._id);
    reportingRef.current = true;
    setReporting(true);
    setReportError("");

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REPORT_TIMEOUT_MS);

    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({
          threadMessageId: messageId,
          reason: reportReason,
          description: reportDescription.trim() || undefined,
        }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Failed to submit report");

      // A fresh report and an "already reported" no-op are both success. Flag
      // the row locally right away so Report disappears before the next refresh;
      // history/reconnect will carry the same flag from the server.
      setMessages((prev) =>
        prev.map((message) =>
          String(message._id) === messageId
            ? { ...message, reportedByMe: true }
            : message
        )
      );
      closeReportDialog();
      setActionMenuOpen(false);
      // Closes any row menu that might still be mounted behind the dialog, and
      // lets the friend-request queue resume immediately.
      setMenuCloseSignal((value) => value + 1);
      showNotice("Report sent. We will review it shortly.", "success");
    } catch (err) {
      setReportError(
        err?.name === "AbortError"
          ? "Report timed out. Please try again."
          : err?.message || "Failed to submit report"
      );
    } finally {
      clearTimeout(timeout);
      reportingRef.current = false;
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

  // Queueing choice: one popup at a time, oldest first, with a "+N more"
  // counter. While the profile card or a message action menu is open, keep the
  // queue paused so the popup cannot cover those surfaces.
  const activeThreadRequest =
    !profileCard &&
    !actionMenuOpen &&
    !reportTarget &&
    threadRequestQueue.length > 0
      ? threadRequestQueue[0]
      : null;

  const respondToThreadRequest = (accept) => {
    if (!socket || !activeThreadRequest || respondingRequestId) return;
    const friendshipId = String(activeThreadRequest.friendshipId);

    if (!accept) {
      // Matches the 1v1 banner: clear immediately and show the same text.
      removeThreadRequest(friendshipId);
      showNotice("Friend request declined.");
      socket.emit("respond-friend-request", { friendshipId, accept: false });
      return;
    }

    setRespondingRequestId(friendshipId);
    if (responseTimerRef.current) clearTimeout(responseTimerRef.current);
    responseTimerRef.current = setTimeout(() => {
      responseTimerRef.current = null;
      setRespondingRequestId(null);
    }, 10000);
    socket.emit("respond-friend-request", { friendshipId, accept: true });
  };

  // Thread-specific actions appended to the shared long-press/context menu.
  // Add friend no longer lives here: it is offered from the sender profile card
  // so it can also expose the pending/cancel state.
  const getThreadMenuActions = (message, { isOwn } = {}) => {
    if (isOwn || message.moderated) return [];

    const actions = [];

    // Once this viewer has a pending report on the row, the option is removed.
    // Someone else's report never hides it: `reportedByMe` is viewer-specific.
    if (!message.reportedByMe) {
      actions.push({
        key: "report",
        label: "Report",
        icon: <Flag size={16} />,
        onSelect: () => {
          setReportTarget(message);
          setReportReason("harassment");
          setReportDescription("");
          setReportError("");
        },
      });
    }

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
              {adminOnly && (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[0.58rem] font-semibold text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-full px-2.5 py-1">
                  Admin-only posting
                </span>
              )}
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
                onMenuOpenChange={setActionMenuOpen}
                menuCloseSignal={menuCloseSignal}
                replyDisabled={postingBlockedByAdminOnly}
                onReply={(target) => {
                  if (postingBlockedByAdminOnly) return;
                  setReplyTarget({
                    messageId: target._id,
                    content: target.type === "gif" ? "GIF" : target.content || "",
                    isOwn: Boolean(target.mine),
                  });
                }}
                unsendMessage={handleUnsend}
                onReact={handleReact}
              />

              {mutedUntil && !canPost && !postingBlockedByAdminOnly ? (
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
                  isActive={canSend && status === "ready"}
                  localEnded={false}
                  botMode={true}
                  showChatControls={true}
                  insertEmoji={(emoji) =>
                    setInput((prev) => prev + (emoji.native || ""))
                  }
                  replyingTo={replyTarget}
                  cancelReply={() => setReplyTarget(null)}
                  placeholder="Message Campus Thread…"
                  notice={
                    postingBlockedByAdminOnly
                      ? "Only admins can post right now."
                      : null
                  }
                />
              )}
            </>
          )}
        </main>
      </div>

      <GifPickerSheet
        open={gifOpen && canSend && status === "ready"}
        onClose={() => setGifOpen(false)}
        onSelect={sendGif}
        authenticatedFetch={authenticatedFetch}
      />

      {activeThreadRequest && (
        <IncomingFriendRequest
          variant="popup"
          nickname={activeThreadRequest.nickname}
          avatarSeed={activeThreadRequest.avatarSeed}
          avatarOptions={activeThreadRequest.avatarOptions}
          moreCount={Math.max(0, threadRequestQueue.length - 1)}
          busy={
            respondingRequestId ===
            String(activeThreadRequest.friendshipId)
          }
          onAccept={() => respondToThreadRequest(true)}
          onDecline={() => respondToThreadRequest(false)}
          onDismiss={() =>
            removeThreadRequest(activeThreadRequest.friendshipId)
          }
        />
      )}

      {profileCard && profileMessage && (
        <ThreadProfileCard
          message={profileMessage}
          desktop={profileCard.desktop}
          anchor={profileCard.anchor}
          requesting={requestingId === String(profileMessage._id)}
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
                onClick={() => !reporting && closeReportDialog()}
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

            {reportError && (
              <p role="alert" className="text-[0.7rem] leading-relaxed text-red-400">
                {reportError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                onClick={closeReportDialog}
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
