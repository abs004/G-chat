import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext.jsx";
import { useSocket } from "../../context/SocketContext.jsx";
import { useMaintenance } from "../../context/maintenanceContext.js";
import { getAvatarUrl } from "../../utils/avatarUtils.js";

const INVITE_BLOCKED_ROUTES = new Set([
  "/login",
  "/signup",
  "/terms",
  "/avatar-setup",
  "/verify-pending",
  "/verify-email",
  "/forgot-password",
  "/reset-password",
]);

/**
 * App-wide receiver for direct chat invites. Mounted once inside the auth and
 * socket providers so an invite can arrive on any eligible page.
 */
const FriendInviteLayer = () => {
  const { authReady, token, nickname, isAdmin } = useAuth();
  const { socket } = useSocket();
  const { enabled: maintenanceEnabled } = useMaintenance();
  const navigate = useNavigate();
  const location = useLocation();
  const pathnameRef = useRef(location.pathname);
  pathnameRef.current = location.pathname;

  const [invite, setInvite] = useState(null);
  const [remaining, setRemaining] = useState(30);
  const [responding, setResponding] = useState(false);
  const activeInviteRef = useRef(null);

  const maintenanceMode = maintenanceEnabled && !isAdmin;
  const allowed =
    Boolean(authReady && token && nickname) &&
    !INVITE_BLOCKED_ROUTES.has(location.pathname) &&
    !maintenanceMode;

  const closeInvite = useCallback(() => {
    activeInviteRef.current = null;
    setInvite(null);
    setRemaining(30);
    setResponding(false);
  }, []);

  // Clear any stale modal when the layer becomes inactive (logout, onboarding,
  // maintenance mode, or a route where invites must not be shown).
  useEffect(() => {
    if (!allowed) closeInvite();
  }, [allowed, closeInvite]);

  // Countdown is local; the server is still the authority on expiry.
  useEffect(() => {
    if (!invite) return;

    const tick = () => {
      const left = Math.max(
        0,
        Math.ceil((invite.expiresAt - Date.now()) / 1000)
      );
      setRemaining(left);
      if (left <= 0) closeInvite();
    };

    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [invite, closeInvite]);

  const respond = (accept) => {
    const current = activeInviteRef.current;
    if (!current || responding) return;

    socket?.emit("respond-friend-chat-invite", {
      inviteId: current.inviteId,
      accept,
    });

    if (!accept) {
      closeInvite();
      return;
    }

    setResponding(true);
  };

  useEffect(() => {
    if (!allowed || !socket) return;

    const matchesActiveInvite = (inviteId) =>
      activeInviteRef.current?.inviteId === inviteId;

    const handleInvite = ({ inviteId, friend, expiresAt: serverExpiresAt } = {}) => {
      // Never stack invites: the first one stays until it is resolved.
      if (!inviteId || activeInviteRef.current) return;

      const expiresAt =
        Number(serverExpiresAt) > Date.now()
          ? Number(serverExpiresAt)
          : Date.now() + 30_000;

      const next = {
        inviteId,
        friend: {
          nickname: friend?.nickname || "A friend",
          avatarSeed: friend?.avatarSeed || "default",
        },
        expiresAt,
      };
      activeInviteRef.current = next;
      setInvite(next);
      setRemaining(
        Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
      );
      setResponding(false);
    };

    const handleDeclined = ({ inviteId } = {}) => {
      if (matchesActiveInvite(inviteId)) closeInvite();
    };
    const handleExpired = ({ inviteId } = {}) => {
      if (matchesActiveInvite(inviteId)) closeInvite();
    };
    const handleCancelled = ({ inviteId } = {}) => {
      if (matchesActiveInvite(inviteId)) closeInvite();
    };
    const handleFriendRemoved = () => {
      if (activeInviteRef.current) closeInvite();
    };
    const handleFriendError = () => {
      if (activeInviteRef.current) closeInvite();
    };
    const handleReady = () => {
      closeInvite();
      const alreadyInChat = pathnameRef.current === "/chat";
      navigate("/chat", {
        state: { friendChatReadyAt: Date.now() },
        replace: alreadyInChat,
      });
    };

    socket.on("friend-chat-invite", handleInvite);
    socket.on("friend-chat-invite-declined", handleDeclined);
    socket.on("friend-chat-invite-expired", handleExpired);
    socket.on("friend-chat-invite-cancelled", handleCancelled);
    socket.on("friend-removed", handleFriendRemoved);
    socket.on("friend-error", handleFriendError);
    socket.on("friend-chat-ready", handleReady);

    // Ask for any invite that was created while this user was offline. Only
    // do this after the listener above is attached, and again after reconnects.
    const requestPendingInvites = () => {
      socket.emit("request-pending-invites");
    };
    socket.on("connect", requestPendingInvites);
    if (socket.connected) requestPendingInvites();

    return () => {
      socket.off("friend-chat-invite", handleInvite);
      socket.off("friend-chat-invite-declined", handleDeclined);
      socket.off("friend-chat-invite-expired", handleExpired);
      socket.off("friend-chat-invite-cancelled", handleCancelled);
      socket.off("friend-removed", handleFriendRemoved);
      socket.off("friend-error", handleFriendError);
      socket.off("friend-chat-ready", handleReady);
      socket.off("connect", requestPendingInvites);
    };
  }, [allowed, socket, navigate, closeInvite]);

  if (!allowed || !invite) return null;

  const name = invite.friend.nickname;

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="friend-invite-title"
        aria-describedby="friend-invite-description"
        className="w-full max-w-sm bg-[#111418] border border-white/[0.08] rounded-2xl p-6 shadow-2xl flex flex-col items-center gap-4"
        style={{ fontFamily: "'Sora', sans-serif" }}
      >
        <img
          src={getAvatarUrl(invite.friend.avatarSeed)}
          alt=""
          className="w-16 h-16 rounded-2xl object-cover bg-white/[0.04]"
        />

        <div className="text-center">
          <h2
            id="friend-invite-title"
            className="text-white font-semibold text-lg tracking-tight"
          >
            {name} wants to chat
          </h2>
          <p
            id="friend-invite-description"
            className="text-[#6B7280] text-xs leading-relaxed mt-1.5"
          >
            You have {remaining}s to respond before the invite expires.
          </p>
        </div>

        <div className="flex gap-3 w-full">
          <button
            onClick={() => respond(false)}
            disabled={responding}
            className="flex-1 min-h-[44px] px-4 py-3 rounded-xl bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] text-sm font-semibold hover:bg-white/[0.09] disabled:opacity-50 transition-colors duration-200"
          >
            Decline
          </button>
          <button
            onClick={() => respond(true)}
            disabled={responding}
            className="flex-1 min-h-[44px] px-4 py-3 rounded-xl bg-emerald-500 text-[#04110C] text-sm font-semibold hover:bg-emerald-400 disabled:opacity-60 disabled:cursor-wait transition-colors duration-200"
          >
            {responding ? "Connecting…" : "Accept"}
          </button>
        </div>
      </div>
    </div>
  );
};

export default FriendInviteLayer;
