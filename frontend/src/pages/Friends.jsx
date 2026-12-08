import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Bell,
  ChevronLeft,
  Globe,
  MessageSquare,
  RefreshCw,
  UserMinus,
  Users,
} from "lucide-react";
import useFriends from "../hooks/useFriends.js";
import useThreadFriendRequests from "../hooks/useThreadFriendRequests.js";
import usePushNotifications from "../hooks/usePushNotifications.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useSocket } from "../context/SocketContext.jsx";
import { API_BASE_URL } from "../constants/config.js";
import { getAvatarUrl } from "../utils/avatarUtils.js";
import { getToken } from "../utils/token.js";

const INVITE_SECONDS = 30;
const OFFLINE_INVITE_SECONDS = 120;

const friendErrorText = (message, code) => {
  if (code === "FRIEND_UNREACHABLE") {
    return message || "Couldn't reach this friend right now";
  }
  if (code === "PARTNER_UNAVAILABLE") {
    return message || "This friend is no longer available.";
  }
  if (code === "RATE_LIMITED") {
    return message || "Too many invites. Please try again later.";
  }
  if (code === "FRIEND_LIMIT") {
    return message || "Your friend list is full.";
  }
  return message || "Something went wrong. Please try again.";
};

function UnfriendConfirmModal({ friend, loading, onCancel, onConfirm }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-4"
      style={{
        background: "rgba(0,0,0,0.7)",
        backdropFilter: "blur(4px)",
        animation: "fadeIn 0.15s ease",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="unfriend-modal-title"
        className="w-full max-w-sm bg-[#111418] border border-white/[0.08] rounded-2xl p-8 flex flex-col gap-5 shadow-2xl"
        style={{ fontFamily: "'Sora', sans-serif" }}
      >
        <div className="w-11 h-11 rounded-xl bg-red-500/10 border border-red-500/20 flex items-center justify-center mx-auto">
          <UserMinus size={20} className="text-red-400" />
        </div>

        <div className="text-center">
          <h2
            id="unfriend-modal-title"
            className="text-white font-semibold text-lg mb-1.5"
          >
            Remove {friend.nickname}?
          </h2>
          <p className="text-[#6B7280] text-sm leading-relaxed">
            They will be removed from your friends list. You can send a new
            request during a chat.
          </p>
        </div>

        <div className="flex gap-3">
          <button
            onClick={onCancel}
            disabled={loading}
            className="flex-1 min-h-[44px] bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] rounded-xl py-3 text-sm font-semibold transition-all duration-200 hover:bg-white/[0.09] hover:border-white/[0.14] disabled:opacity-50"
          >
            Keep
          </button>
          <button
            onClick={onConfirm}
            disabled={loading}
            className="flex-1 min-h-[44px] bg-red-500/10 border border-red-500/30 text-red-400 rounded-xl py-3 text-sm font-semibold transition-all duration-200 hover:bg-red-500/20 hover:border-red-500/50 disabled:opacity-50 disabled:cursor-wait"
          >
            {loading ? "Removing…" : "Remove friend"}
          </button>
        </div>
      </div>
    </div>
  );
}

function InviteWaitingModal({ waiting, remaining, onCancel }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-waiting-title"
        className="w-full max-w-sm bg-[#111418] border border-white/[0.08] rounded-2xl p-6 shadow-2xl flex flex-col items-center gap-4"
        style={{ fontFamily: "'Sora', sans-serif" }}
      >
        <img
          src={getAvatarUrl(waiting.avatarSeed)}
          alt=""
          className="w-16 h-16 rounded-2xl object-cover bg-white/[0.04]"
        />
        <div className="text-center">
          <h2
            id="invite-waiting-title"
            className="text-white font-semibold text-lg tracking-tight"
          >
            Waiting for {waiting.nickname}…
          </h2>
          <p className="text-[#6B7280] text-xs leading-relaxed mt-1.5">
            {waiting.offline
              ? `they're offline, so this can take up to 2 minutes. Invite expires in ${remaining}s.`
              : `Invite expires in ${remaining}s.`}
          </p>
        </div>
        <button
          onClick={onCancel}
          className="w-full min-h-[44px] px-4 py-3 rounded-xl bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] text-sm font-semibold hover:bg-white/[0.09] transition-colors duration-200"
        >
          Cancel invite
        </button>
      </div>
    </div>
  );
}

function FriendSkeleton() {
  return (
    <div className="bg-white/[0.03] border border-white/[0.07] rounded-2xl p-4 animate-pulse">
      <div className="flex items-center gap-3">
        <div className="w-12 h-12 rounded-2xl bg-white/[0.06]" />
        <div className="flex-1 flex flex-col gap-2">
          <div className="h-3.5 w-28 rounded bg-white/[0.06]" />
          <div className="h-2.5 w-16 rounded bg-white/[0.04]" />
        </div>
      </div>
      <div className="mt-3 flex gap-2">
        <div className="h-11 flex-1 rounded-xl bg-white/[0.04]" />
        <div className="h-11 w-24 rounded-xl bg-white/[0.04]" />
      </div>
    </div>
  );
}

export default function Friends() {
  const navigate = useNavigate();
  const { authenticatedFetch, token, nickname } = useAuth();
  const { socket } = useSocket();
  const {
    friends,
    loading,
    error,
    refresh,
    removeFriendLocally,
    patchFriendLocally,
  } = useFriends();

  const {
    requests: threadRequests,
    respondingId: threadRespondingId,
    respond: respondThreadRequest,
  } = useThreadFriendRequests();

  const { permission, requestPermission } = usePushNotifications(
    authenticatedFetch,
    {
      authenticated: Boolean(token),
      hasNickname: Boolean(nickname),
    }
  );

  const [notice, setNotice] = useState(null);
  const noticeTimerRef = useRef(null);
  const [confirmTarget, setConfirmTarget] = useState(null);
  const [removing, setRemoving] = useState(false);
  const [notifySavingId, setNotifySavingId] = useState(null);
  const [friendOnlineNotifications, setFriendOnlineNotifications] =
    useState(true);

  // The master switch lives in Settings. While it is off the per-friend bells
  // stay visible but inactive, and the hint points users to Settings.
  useEffect(() => {
    let active = true;

    const loadNotificationSetting = async () => {
      try {
        const res = await authenticatedFetch(`${API_BASE_URL}/profile`, {
          method: "GET",
          headers: { Authorization: `Bearer ${getToken()}` },
        });
        const data = await res.json().catch(() => ({}));
        const value =
          data?.data?.friendOnlineNotifications ??
          data?.friendOnlineNotifications;
        if (active && res.ok && typeof value === "boolean") {
          setFriendOnlineNotifications(value);
        }
      } catch {
        // Keep the last known value; the per-friend bells still work.
      }
    };

    loadNotificationSetting();
    window.addEventListener("focus", loadNotificationSetting);

    return () => {
      active = false;
      window.removeEventListener("focus", loadNotificationSetting);
    };
  }, [authenticatedFetch]);

  const friendOnlineEnabled = friendOnlineNotifications !== false;

  const [waiting, setWaiting] = useState(null);
  const [remaining, setRemaining] = useState(INVITE_SECONDS);
  const waitingRef = useRef(null);
  const cancelRequestedRef = useRef(false);

  const showNotice = useCallback((message, type = "info", code = null) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setNotice({ message, type, code });
    noticeTimerRef.current = setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const finishWaiting = useCallback(() => {
    waitingRef.current = null;
    cancelRequestedRef.current = false;
    setWaiting(null);
    setRemaining(INVITE_SECONDS);
  }, []);

  // Cancel any invite that is still ringing when the page goes away or the
  // shared socket instance is replaced.
  useEffect(() => {
    return () => {
      const current = waitingRef.current;
      if (current?.inviteId) {
        socket?.emit("cancel-friend-chat-invite", {
          inviteId: current.inviteId,
        });
      }
    };
  }, [socket]);

  // Invite lifecycle for the person who initiated it.
  useEffect(() => {
    if (!socket) return;

    const matchesWaiting = (inviteId) => {
      const current = waitingRef.current;
      if (!current) return false;
      return !current.inviteId || current.inviteId === inviteId;
    };

    const handleInviteSent = ({ inviteId, expiresAt, offline } = {}) => {
      const current = waitingRef.current;
      if (!current || !inviteId) return;

      if (cancelRequestedRef.current) {
        socket.emit("cancel-friend-chat-invite", { inviteId });
        finishWaiting();
        return;
      }

      const serverExpiresAt = Number(expiresAt);
      const next = {
        ...current,
        inviteId,
        offline: Boolean(offline),
        expiresAt:
          serverExpiresAt > Date.now() ? serverExpiresAt : current.expiresAt,
      };
      waitingRef.current = next;
      setWaiting(next);
      setRemaining(
        Math.max(0, Math.ceil((next.expiresAt - Date.now()) / 1000))
      );
    };

    const handleDeclined = ({ inviteId } = {}) => {
      if (!matchesWaiting(inviteId)) return;
      finishWaiting();
      showNotice("Invite declined.", "info");
    };
    const handleExpired = ({ inviteId } = {}) => {
      if (!matchesWaiting(inviteId)) return;
      finishWaiting();
      showNotice("Invite expired.", "info");
    };
    const handleCancelled = ({ inviteId } = {}) => {
      if (!matchesWaiting(inviteId)) return;
      finishWaiting();
      showNotice("Invite cancelled.", "info");
    };
    const handleReady = () => {
      // The global invite layer performs the actual /chat navigation.
      finishWaiting();
    };
    const handleFriendError = ({ message, code } = {}) => {
      const wasWaiting = Boolean(waitingRef.current);
      if (wasWaiting) finishWaiting();
      showNotice(friendErrorText(message, code), "error", code);
    };

    socket.on("friend-chat-invite-sent", handleInviteSent);
    socket.on("friend-chat-invite-declined", handleDeclined);
    socket.on("friend-chat-invite-expired", handleExpired);
    socket.on("friend-chat-invite-cancelled", handleCancelled);
    socket.on("friend-chat-ready", handleReady);
    socket.on("friend-error", handleFriendError);

    return () => {
      socket.off("friend-chat-invite-sent", handleInviteSent);
      socket.off("friend-chat-invite-declined", handleDeclined);
      socket.off("friend-chat-invite-expired", handleExpired);
      socket.off("friend-chat-invite-cancelled", handleCancelled);
      socket.off("friend-chat-ready", handleReady);
      socket.off("friend-error", handleFriendError);
    };
  }, [socket, finishWaiting, showNotice]);

  // Local countdown. The backend still expires the invite at the same time.
  useEffect(() => {
    if (!waiting) return;

    const tick = () => {
      const left = Math.max(
        0,
        Math.ceil((waiting.expiresAt - Date.now()) / 1000)
      );
      setRemaining(left);
      if (left <= 0) {
        finishWaiting();
        showNotice("Invite expired.", "info");
      }
    };

    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [waiting, finishWaiting, showNotice]);

  const startInvite = (friend) => {
    if (friend.inChat || waitingRef.current) return;

    if (!socket?.connected) {
      showNotice("You are offline. Reconnect and try again.", "error");
      return;
    }

    const offline = !friend.online;
    const seconds = offline ? OFFLINE_INVITE_SECONDS : INVITE_SECONDS;
    const next = {
      nickname: friend.nickname,
      avatarSeed: friend.avatarSeed,
      inviteId: null,
      offline,
      expiresAt: Date.now() + seconds * 1000,
    };

    cancelRequestedRef.current = false;
    waitingRef.current = next;
    setWaiting(next);
    setRemaining(seconds);
    setNotice(null);

    socket.emit("invite-friend-chat", {
      friendshipId: friend.friendshipId,
    });
  };

  const cancelInvite = () => {
    const current = waitingRef.current;
    if (!current) return;

    if (current.inviteId) {
      socket?.emit("cancel-friend-chat-invite", {
        inviteId: current.inviteId,
      });
      waitingRef.current = null;
    } else {
      // The invite-sent acknowledgement has not arrived yet. Remember the
      // intent so the acknowledgement can cancel it immediately.
      cancelRequestedRef.current = true;
    }

    setWaiting(null);
    setRemaining(INVITE_SECONDS);
    showNotice("Invite cancelled.", "info");
  };

  const handleRemoveFriend = async () => {
    if (!confirmTarget || removing) return;

    setRemoving(true);
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/friends/${confirmTarget.friendshipId}`,
        {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${getToken()}`,
          },
        }
      );

      if (!res.ok && res.status !== 404) {
        const payload = await res.json().catch(() => ({}));
        throw new Error(payload.message || "Failed to remove friend");
      }

      removeFriendLocally(confirmTarget.friendshipId);
      setConfirmTarget(null);
      showNotice("Friend removed.", "info");
    } catch (err) {
      showNotice(err.message || "Failed to remove friend", "error");
      refresh();
    } finally {
      setRemoving(false);
    }
  };

  const handleToggleNotifyOnline = async (friend) => {
    if (notifySavingId) return;

    if (!friendOnlineEnabled) {
      navigate("/settings");
      return;
    }

    const nextEnabled = !friend.notifyOnline;

    // Turning alerts on requires a usable browser push subscription. Reuse the
    // existing permission + subscribe flow and explain why it is needed.
    if (nextEnabled && permission !== "granted") {
      showNotice(
        "Allow notifications so G-Chat can tell you when this friend comes online.",
        "info"
      );

      const granted = await requestPermission();
      if (!granted) {
        showNotice(
          "Notifications aren't enabled. Allow them in your browser settings, then try again.",
          "error"
        );
        return;
      }
    }

    setNotifySavingId(friend.friendshipId);
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/friends/${friend.friendshipId}/notify`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getToken()}`,
          },
          body: JSON.stringify({ enabled: nextEnabled }),
        }
      );

      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload.message || "Failed to update notifications");
      }

      const saved =
        payload?.data?.notifyOnline ?? payload?.notifyOnline ?? nextEnabled;
      patchFriendLocally(friend.friendshipId, {
        notifyOnline: Boolean(saved),
      });

      showNotice(
        saved
          ? `Online alerts on for ${friend.nickname}.`
          : `Online alerts off for ${friend.nickname}.`,
        "info"
      );
    } catch (err) {
      showNotice(err.message || "Failed to update notifications", "error");
    } finally {
      setNotifySavingId(null);
    }
  };

  const onlineCount = friends.filter((friend) => friend.online).length;

  return (
    <div
      className="min-h-[100dvh] bg-[#0D0F12] text-white"
      style={{ fontFamily: "'Sora', sans-serif" }}
    >
      <header className="sticky top-0 z-20 bg-[#0D0F12]/95 backdrop-blur border-b border-white/[0.06] px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
        <div className="max-w-2xl mx-auto flex items-center gap-2">
          <button
            onClick={() => navigate("/chat-landing")}
            aria-label="Back to home"
            className="flex items-center justify-center p-3 -ml-3 rounded-xl text-[#9CA3AF] hover:text-white hover:bg-white/[0.05] transition-colors"
          >
            <ChevronLeft size={20} />
          </button>

          <div className="flex-1 min-w-0">
            <h1 className="text-white font-semibold text-lg tracking-tight">
              Friends
            </h1>
            <p className="text-[#6B7280] text-xs mt-0.5">
              {loading && friends.length === 0
                ? "Loading…"
                : `${friends.length} ${friends.length === 1 ? "friend" : "friends"} · ${onlineCount} online`}
            </p>
          </div>

          <button
            onClick={refresh}
            disabled={loading}
            aria-label="Refresh friends"
            className="flex items-center justify-center p-3 rounded-xl text-[#9CA3AF] hover:text-white hover:bg-white/[0.05] disabled:opacity-50 transition-colors"
          >
            <RefreshCw size={19} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        {notice && (
          <div
            role={notice.type === "error" ? "alert" : "status"}
            data-code={notice.code || undefined}
            className={`mb-4 rounded-xl border px-4 py-3 text-sm font-medium ${
              notice.type === "error"
                ? "bg-red-500/10 border-red-500/20 text-red-400"
                : "bg-white/[0.04] border-white/[0.08] text-[#9CA3AF]"
            }`}
          >
            {notice.message}
          </div>
        )}

        {threadRequests.length > 0 && (
          <section
            aria-label="Campus Thread friend requests"
            className="mb-4 rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.04] p-4"
          >
            <div className="flex items-center gap-2 mb-3">
              <div className="w-8 h-8 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center shrink-0">
                <Globe size={16} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-white text-sm font-semibold">
                  Campus Thread requests
                </p>
                <p className="text-[#6B7280] text-[0.68rem]">
                  From public thread messages
                </p>
              </div>
              <span className="min-w-5 h-5 px-1.5 rounded-full bg-emerald-500/15 text-emerald-400 text-[0.65rem] font-semibold flex items-center justify-center">
                {threadRequests.length}
              </span>
            </div>

            <ul className="flex flex-col gap-2">
              {threadRequests.map((request) => {
                const busy =
                  String(threadRespondingId) === String(request.friendshipId);

                return (
                  <li
                    key={request.friendshipId}
                    className="rounded-xl bg-[#111418]/80 border border-white/[0.07] px-3.5 py-3"
                  >
                    <div className="flex items-start gap-3">
                      <img
                        src={getAvatarUrl(
                          request.avatarSeed || "default",
                          request.avatarOptions || {}
                        )}
                        alt=""
                        className="w-9 h-9 rounded-xl object-cover shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-white text-xs font-semibold truncate">
                          {request.nickname || "Someone"}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 mt-2.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          respondThreadRequest(request.friendshipId, false)
                        }
                        className="min-h-[36px] px-3 rounded-lg border border-white/[0.08] text-[#9CA3AF] text-[0.7rem] font-semibold hover:bg-white/[0.06] transition-colors disabled:opacity-50"
                      >
                        Decline
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          respondThreadRequest(request.friendshipId, true)
                        }
                        className="min-h-[36px] px-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 text-[0.7rem] font-semibold hover:bg-emerald-500/20 transition-colors disabled:opacity-50"
                      >
                        {busy ? "…" : "Accept"}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {loading && friends.length === 0 && (
          <div className="flex flex-col gap-3" aria-label="Loading friends">
            {[0, 1, 2, 3].map((index) => (
              <FriendSkeleton key={index} />
            ))}
          </div>
        )}

        {!loading && error && friends.length === 0 && (
          <div className="bg-red-500/[0.07] border border-red-500/20 rounded-2xl p-6 text-center flex flex-col items-center gap-3">
            <p className="text-sm text-red-400">{error}</p>
            <button
              onClick={refresh}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] text-sm font-semibold hover:bg-white/[0.09] transition-colors"
            >
              Retry
            </button>
          </div>
        )}

        {!loading && !error && friends.length === 0 && (
          <div className="mt-16 flex flex-col items-center text-center gap-3">
            <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
              <Users size={26} />
            </div>
            <p className="text-sm text-[#9CA3AF] max-w-xs leading-relaxed">
              No friends yet. Send a request during a chat or from a Campus
              Thread message.
            </p>
          </div>
        )}

        {error && friends.length > 0 && (
          <div className="mb-3 rounded-xl bg-red-500/10 border border-red-500/20 px-4 py-3 text-xs text-red-400 flex items-center gap-3">
            <span className="flex-1">{error}</span>
            <button
              onClick={refresh}
              className="shrink-0 min-h-[44px] px-3 rounded-lg border border-red-500/30 font-semibold hover:bg-red-500/10 transition-colors"
            >
              Retry
            </button>
          </div>
        )}

        {!friendOnlineEnabled && (
          <div className="mb-3 flex items-center gap-3 rounded-xl border border-white/[0.08] bg-white/[0.04] px-4 py-3 text-xs text-[#9CA3AF]">
            <Bell
              size={16}
              className="shrink-0 text-[#6B7280]"
              aria-hidden="true"
            />
            <span className="flex-1">
              Friend online notifications are off. Turn them on in Settings to
              use these bells.
            </span>
            <button
              type="button"
              onClick={() => navigate("/settings")}
              className="shrink-0 min-h-[44px] px-3 rounded-lg border border-emerald-500/30 text-emerald-400 font-semibold hover:bg-emerald-500/10 transition-colors"
            >
              Settings
            </button>
          </div>
        )}

        {friends.length > 0 && (
          <ul className="flex flex-col gap-3">
            {friends.map((friend) => {
              const unavailable = friend.inChat;
              return (
                <li
                  key={friend.friendshipId}
                  className="bg-white/[0.03] border border-white/[0.07] rounded-2xl p-4"
                >
                  <div className="flex items-center gap-3">
                    <div className="relative shrink-0">
                      <img
                        src={getAvatarUrl(friend.avatarSeed)}
                        alt=""
                        className="w-12 h-12 rounded-2xl object-cover bg-white/[0.04]"
                      />
                      <span
                        aria-label={friend.online ? "Online" : "Offline"}
                        className={`absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full border-2 border-[#0D0F12] ${
                          friend.online ? "bg-emerald-500" : "bg-[#4B5563]"
                        }`}
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="text-white font-semibold text-sm truncate">
                        {friend.nickname}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 mt-1">
                        <span
                          className={`text-[0.68rem] font-medium ${
                            friend.online
                              ? "text-emerald-400"
                              : "text-[#6B7280]"
                          }`}
                        >
                          {friend.online ? "Online" : "Offline"}
                        </span>
                        {friend.inChat && (
                          <span className="text-[0.65rem] text-[#9CA3AF] bg-white/[0.06] border border-white/[0.08] rounded-full px-2 py-0.5">
                            In a chat
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleToggleNotifyOnline(friend)}
                      disabled={
                        !friendOnlineEnabled ||
                        notifySavingId === friend.friendshipId
                      }
                      aria-label={
                        friendOnlineEnabled
                          ? "Notify me when this friend comes online"
                          : "Friend online notifications are off. Open Settings to turn them on."
                      }
                      aria-pressed={
                        friendOnlineEnabled && Boolean(friend.notifyOnline)
                      }
                      title={
                        friendOnlineEnabled
                          ? "Notify me when this friend comes online"
                          : "Friend online notifications are off in Settings"
                      }
                      className={`shrink-0 w-11 h-11 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl border transition-colors duration-200 disabled:opacity-50 ${
                        friendOnlineEnabled && friend.notifyOnline
                          ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/20"
                          : "bg-white/[0.04] border-white/[0.08] text-[#6B7280] hover:text-white hover:bg-white/[0.07]"
                      } ${!friendOnlineEnabled ? "cursor-not-allowed" : ""}`}
                    >
                      <Bell
                        size={18}
                        fill={
                          friendOnlineEnabled && friend.notifyOnline
                            ? "currentColor"
                            : "none"
                        }
                        aria-hidden="true"
                      />
                    </button>
                  </div>

                  <div className="mt-3 flex gap-2">
                    <button
                      onClick={() => startInvite(friend)}
                      disabled={unavailable || Boolean(waiting)}
                      className="flex-1 min-h-[44px] flex items-center justify-center gap-2 rounded-xl bg-emerald-500 text-[#04110C] text-sm font-semibold hover:bg-emerald-400 disabled:bg-white/[0.04] disabled:text-[#4B5563] disabled:cursor-not-allowed transition-colors duration-200"
                    >
                      <MessageSquare size={16} />
                      Chat
                    </button>
                    <button
                      onClick={() => setConfirmTarget(friend)}
                      className="min-h-[44px] flex items-center justify-center gap-2 px-4 rounded-xl bg-transparent border border-red-500/20 text-red-400 text-sm font-semibold hover:bg-red-500/10 hover:border-red-500/40 transition-colors duration-200"
                    >
                      <UserMinus size={16} />
                      Unfriend
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </main>

      {waiting && (
        <InviteWaitingModal
          waiting={waiting}
          remaining={remaining}
          onCancel={cancelInvite}
        />
      )}

      {confirmTarget && (
        <UnfriendConfirmModal
          friend={confirmTarget}
          loading={removing}
          onCancel={() => setConfirmTarget(null)}
          onConfirm={handleRemoveFriend}
        />
      )}

      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link
        href="https://fonts.googleapis.com/css2?family=Sora:wght@400;600;700&display=swap"
        rel="stylesheet"
      />
    </div>
  );
}
