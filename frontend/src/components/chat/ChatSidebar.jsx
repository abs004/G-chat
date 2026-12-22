import { UserPlus, Check, X, Globe } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext.jsx";
import { getAvatarUrl } from "../../utils/avatarUtils.js";
import useThreadUnread from "../../hooks/useThreadUnread.js";
import ThreadUnreadDot from "../common/ThreadUnreadDot.jsx";

/**
 * Sidebar for the 1v1 chat and the public Campus Thread.
 *
 * Both surfaces share the same desktop rail (logo, current profile, safety
 * reminder). `variant="thread"` only changes the active nav label and hides
 * the per-conversation friend/report actions, which have no single partner to
 * act on in the public thread.
 */
const ChatSidebar = ({
  userId,
  onReportClick,
  canReport,
  friendStatus,
  canFriendAction,
  isSendingFriendRequest,
  isCancellingFriendRequest,
  onFriendClick,
  onCancelFriendClick,
  variant = "chat",
}) => {
  const { avatarSeed, avatarOptions } = useAuth();
  const navigate = useNavigate();
  const threadUnread = useThreadUnread();
  const isThread = variant === "thread";

  return (
  <aside
    className="hidden md:flex w-[240px] min-w-[240px] bg-[#111418] border-r border-white/[0.06] flex-col p-5 gap-4 overflow-y-auto"
    style={{ fontFamily: "'Sora', sans-serif" }}
  >
    {/* Logo */}
    <div className="flex items-center gap-0">
  <img src="/logo.png" alt="G-Chat" className="h-14 w-auto -mr-3" />
  <span className="text-white font-semibold text-base tracking-tight">G-Chat</span>
</div>
    {/* User Profile */}
    <div className="flex items-center gap-3 bg-white/[0.03] border border-white/[0.06] rounded-xl px-3 py-2.5 mt-1">
      <img
        className="w-9 h-9 rounded-full object-cover border-2 border-emerald-500/40 shrink-0"
        src={getAvatarUrl(avatarSeed || userId, avatarOptions)}
        alt="Your avatar"
      />
      <div>
        <p className="font-semibold text-sm text-white leading-tight">You</p>
        <p className="flex items-center gap-1.5 text-xs text-emerald-400 mt-0.5">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse inline-block" />
          Online
        </p>
      </div>
    </div>

    {/* Nav label */}
    <p className="text-[0.65rem] font-semibold tracking-widest text-[#4B5563] pl-1 uppercase mt-1">
      Menu
    </p>

    {/* Nav */}
    <nav className="flex flex-col gap-0.5">
      <button
        type="button"
        aria-current={isThread ? "page" : undefined}
        className="flex items-center gap-2.5 bg-emerald-500/10 border-none rounded-xl px-3 py-2.5 text-emerald-400 font-semibold text-sm cursor-default text-left w-full transition-all duration-200"
      >
        {isThread ? (
          <Globe size={16} className="shrink-0" />
        ) : (
          <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4 shrink-0">
            <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-3 3-3-3z" />
          </svg>
        )}
        {isThread ? "Campus Thread" : "1v1 Chat"}
      </button>
      {!isThread && (
        <button
          type="button"
          onClick={() => navigate("/campus-thread")}
          className="relative flex items-center gap-2.5 bg-transparent border-none rounded-xl px-3 py-2.5 text-[#9CA3AF] hover:text-white hover:bg-white/[0.06] font-semibold text-sm cursor-pointer text-left w-full transition-all duration-200"
        >
          <Globe size={16} className="shrink-0" />
          Campus Thread
          <ThreadUnreadDot
            show={threadUnread}
            className="absolute right-3 top-1/2 -translate-y-1/2"
          />
        </button>
      )}
    </nav>

    {/* Spacer */}
    <div className="flex-1" />

    {/* Safety Card */}
    <div className="bg-white/[0.03] border border-white/[0.06] rounded-xl p-3.5">
      <div className="flex items-center gap-2 mb-2">
        <svg className="w-3.5 h-3.5 text-emerald-400 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
        </svg>
        <p className="font-semibold text-xs text-white">Safety reminder</p>
      </div>
      <p className="text-[0.72rem] text-[#6B7280] leading-snug mb-3">
        Never share personal info — your phone, address, or full name.
      </p>
      {!isThread && friendStatus !== "received" && (
        friendStatus === "sent" ? (
          <div className="-mx-3 flex w-[calc(100%+1.5rem)] items-center gap-1">
            <button
              type="button"
              disabled
              aria-label="Request sent"
              className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border-none bg-transparent p-3 text-left text-xs font-semibold text-[#4B5563] cursor-not-allowed"
            >
              <Check size={14} className="shrink-0" />
              <span className="truncate">Request sent</span>
            </button>
            <button
              type="button"
              onClick={onCancelFriendClick}
              disabled={!canFriendAction || isCancellingFriendRequest}
              aria-busy={isCancellingFriendRequest}
              aria-label={
                isCancellingFriendRequest
                  ? "Cancelling friend request"
                  : "Cancel friend request"
              }
              title="Cancel friend request"
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-none bg-transparent transition-colors duration-200 ${
                !canFriendAction || isCancellingFriendRequest
                  ? "text-[#4B5563] cursor-not-allowed"
                  : "text-[#9CA3AF] cursor-pointer hover:bg-white/[0.05] hover:text-white"
              }`}
            >
              {isCancellingFriendRequest ? (
                <span
                  className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <X size={14} />
              )}
            </button>
          </div>
        ) : (
          <button
            onClick={onFriendClick}
            disabled={
              !canFriendAction ||
              friendStatus === "friends" ||
              isSendingFriendRequest
            }
            aria-busy={isSendingFriendRequest}
            aria-label={
              isSendingFriendRequest
                ? "Sending friend request"
                : friendStatus === "friends"
                  ? "Already friends"
                  : "Send friend request"
            }
            title={
              isSendingFriendRequest
                ? "Sending friend request"
                : friendStatus === "friends"
                  ? "Already friends"
                  : "Send friend request"
            }
            className={`flex items-center gap-2 p-3 -mx-3 w-[calc(100%+1.5rem)] bg-transparent border-none rounded-xl text-xs font-semibold text-left transition-colors duration-200 ${
              !canFriendAction || friendStatus === "friends"
                ? "text-[#4B5563] cursor-not-allowed"
                : isSendingFriendRequest
                  ? "text-emerald-400 cursor-wait"
                  : "text-emerald-400 cursor-pointer hover:bg-emerald-500/10"
            }`}
          >
            {isSendingFriendRequest ? (
              <span
                className="h-4 w-4 shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin"
                aria-hidden="true"
              />
            ) : friendStatus === "friends" ? (
              <>
                <Check size={14} className="shrink-0" />
                <span>Friends</span>
              </>
            ) : (
              <>
                <UserPlus size={14} className="shrink-0" />
                <span>Add friend</span>
              </>
            )}
          </button>
        )
      )}
      {!isThread && (
        <button
          onClick={onReportClick}
          disabled={!canReport}
          className={`flex items-center gap-1.5 bg-transparent border-none text-xs font-semibold p-0 transition-opacity duration-200 ${
            canReport ? "text-red-400 cursor-pointer hover:opacity-70" : "text-[#4B5563] cursor-not-allowed"
          }`}
        >
          <svg fill="currentColor" viewBox="0 0 20 20" className="w-3.5 h-3.5">
            <path fillRule="evenodd" d="M3 6a3 3 0 013-3h10a1 1 0 01.8 1.6L14.25 8l2.55 3.4A1 1 0 0116 13H6a1 1 0 00-1 1v3a1 1 0 11-2 0V6z" clipRule="evenodd" />
          </svg>
          Report this user
        </button>
      )}
    </div>
  </aside>
  );
};

export default ChatSidebar;