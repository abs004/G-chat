import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronLeft, UserPlus, Check, X } from "lucide-react";
import useChat from "../hooks/useChat.js";
import useBot from "../hooks/useBot.js";
import useQuestionGame from "../hooks/useQuestionGame.js";
import MatchingScreen from "../components/chat/MatchingScreen.jsx";
import ChatSidebar from "../components/chat/ChatSidebar.jsx";
import MessageList from "../components/chat/MessageList.jsx";
import ChatInputBar from "../components/chat/ChatInputBar.jsx";
import QuestionGameSheet from "../components/chat/QuestionGame.jsx";
import GifPickerSheet from "../components/chat/GifPickerSheet.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";

/**
 * Brief confirmation shown when a real match interrupts a Umesh chat.
 * Styled like the existing Settings toast.
 */
function BotMatchToast() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-24 left-1/2 z-[60] -translate-x-1/2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-[#04110C] shadow-xl sm:bottom-6"
    >
      A real student just joined, you&apos;re connected.
    </div>
  );
}

/**
 * Report modal for submitting user reports.
 */
function ReportModal({ onCancel, onSubmit, isLoading, error, success }) {
  const [reason, setReason] = useState("");
  const [description, setDescription] = useState("");

  if (success) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm animate-[fadeIn_0.15s_ease]">
        <div className="bg-[#111418] border border-emerald-500/30 rounded-2xl p-6 w-full max-w-sm flex flex-col items-center justify-center gap-3 shadow-2xl">
          <div className="w-12 h-12 rounded-full bg-emerald-500/10 flex items-center justify-center text-emerald-500">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <p className="text-emerald-400 font-semibold">{success}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm animate-[fadeIn_0.15s_ease]">
      <div className="bg-[#111418] border border-white/[0.08] rounded-2xl p-6 w-full max-w-md shadow-2xl" style={{ fontFamily: "'Sora', sans-serif" }}>
        <h2 className="text-white font-semibold text-lg mb-1">Report this user</h2>
        <p className="text-[#6B7280] text-xs leading-relaxed mb-5">
          This will be reviewed by our team. False reports may result in action against your account.
        </p>

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
            {error}
          </div>
        )}

        <div className="flex flex-col gap-4 mb-6">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-[#9CA3AF]">Reason</label>
            <select
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-white outline-none focus:border-emerald-500/50"
            >
              <option value="" disabled className="bg-[#111418] text-white">Select a reason...</option>
              <option value="harassment" className="bg-[#111418] text-white">Harassment</option>
              <option value="impersonation" className="bg-[#111418] text-white">Impersonation</option>
              <option value="spam" className="bg-[#111418] text-white">Spam</option>
              <option value="inappropriate" className="bg-[#111418] text-white">Inappropriate content</option>
              <option value="other" className="bg-[#111418] text-white">Other</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex justify-between items-end">
              <label className="text-xs font-semibold text-[#9CA3AF]">Description (Optional)</label>
              <span className="text-[0.65rem] text-[#6B7280]">{description.length}/500</span>
            </div>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value.slice(0, 500))}
              rows={3}
              placeholder="Provide any additional details..."
              className="bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-white outline-none focus:border-emerald-500/50 resize-none"
            />
          </div>
        </div>

        <div className="flex justify-end gap-3">
          <button
            onClick={onCancel}
            disabled={isLoading}
            className="px-4 py-2 bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] rounded-xl text-sm font-semibold hover:bg-white/[0.09] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={() => onSubmit({ reason, description })}
            disabled={!reason || isLoading}
            className="px-4 py-2 bg-red-500 text-white rounded-xl text-sm font-semibold hover:bg-red-600 disabled:opacity-50 flex items-center gap-2"
          >
            {isLoading && (
              <svg className="animate-spin h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
              </svg>
            )}
            Submit Report
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Confirmation modal shown when useBlocker intercepts an in-app navigation.
 * Styled to match the app's dark design system.
 */
function LeaveConfirmModal({ onConfirm, onCancel }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: "rgba(0,0,0,0.7)", backdropFilter: "blur(4px)", animation: "fadeIn 0.15s ease" }}
    >
      <div
        className="bg-[#111418] border border-white/[0.08] rounded-2xl p-8 w-full max-w-sm flex flex-col gap-5 shadow-2xl"
        style={{ fontFamily: "'Sora', sans-serif" }}
      >
        {/* Icon */}
        <div className="w-11 h-11 rounded-xl bg-red-500/10 border border-red-500/20 flex items-center justify-center mx-auto">
          <svg className="w-5 h-5 text-red-400" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
          </svg>
        </div>

        {/* Text */}
        <div className="text-center">
          <h2 className="text-white font-semibold text-lg mb-1.5">Leave this chat?</h2>
          <p className="text-[#6B7280] text-sm leading-relaxed">
            Your partner will be notified and the conversation will end.
          </p>
        </div>

        {/* Actions */}
        <div className="flex gap-3">
          <button
            id="leave-modal-stay"
            onClick={onCancel}
            className="flex-1 bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] rounded-xl py-2.5 text-sm font-semibold transition-all duration-200 hover:bg-white/[0.09] hover:border-white/[0.14]"
          >
            Stay
          </button>
          <button
            id="leave-modal-confirm"
            onClick={onConfirm}
            className="flex-1 bg-red-500/10 border border-red-500/30 text-red-400 rounded-xl py-2.5 text-sm font-semibold transition-all duration-200 hover:bg-red-500/20 hover:border-red-500/50"
          >
            Leave
          </button>
        </div>
      </div>

      <style>{`
        @keyframes fadeIn {
          from { opacity: 0; transform: scale(0.97); }
          to   { opacity: 1; transform: scale(1); }
        }
      `}</style>
    </div>
  );
}

export default function Chat() {
  const {
    messages, input, handleInputChange,
    isMatching, isActive, localEnded, isTyping,
    userId, partnerUserId, partnerAvatarSeed, partnerAvatarOptions, partnerNickname, conversationId, sendMessage, sendGif, handleEnd, handleNext, handleCancelMatch, handleKeyDown,
    insertEmoji, isBlocking, confirmBlocker, cancelBlocker,
    replyingTo, handleReply, cancelReply,
    connectionStatus, setConnectionStatus, socket, socketRef,
    unsendMessage, reactToMessage,
    friendStatus, friendNotice, friendNoticeType, canFriendAction,
    isSendingFriendRequest, isCancellingFriendRequest,
    sendFriendRequest, respondFriendRequest, cancelFriendRequest,
  } = useChat();

  // Umesh is only offered while the user is still in the matchmaking queue.
  const bot = useBot({ waiting: isMatching });
  const [showBotMatchToast, setShowBotMatchToast] = useState(false);

  useEffect(() => {
    // "match" is the normal bot interruption. A real match that arrives while
    // the signed-off transcript is still showing ("limit") gets the same toast.
    const isMatch = bot.endedReason === "match";
    const isMatchAfterLimit = bot.endedReason === "limit" && Boolean(conversationId);
    if (!isMatch && !isMatchAfterLimit) return undefined;

    setShowBotMatchToast(true);
    const timer = setTimeout(() => setShowBotMatchToast(false), 3000);
    return () => clearTimeout(timer);
  }, [bot.endedReason, conversationId]);

  const navigate = useNavigate();
  const { authenticatedFetch } = useAuth();

  const questionGame = useQuestionGame({
    conversationId,
    isActive,
    localEnded,
    socket,
    socketRef,
  });

  const [gameSheetOpen, setGameSheetOpen] = useState(false);
  const [gifSheetOpen, setGifSheetOpen] = useState(false);

  useEffect(() => {
    if (!isActive || localEnded) {
      setGameSheetOpen(false);
      setGifSheetOpen(false);
    }
  }, [isActive, localEnded]);

  const canPlayGame = isActive && !localEnded && !questionGame.game;

  // Matching-screen mini game
  const [gameOpen, setGameOpen] = useState(false);
  const [holdMatched, setHoldMatched] = useState(false);
  const [prevIsMatching, setPrevIsMatching] = useState(isMatching);

  // Runs during render on purpose: the match-found render must NOT unmount
  // the matching screen while someone is playing.
  if (isMatching !== prevIsMatching) {
    setPrevIsMatching(isMatching);
    if (isMatching) {
      setGameOpen(false); // every new search starts with the game closed
    } else if (gameOpen && conversationId) {
      setHoldMatched(true); // matched while playing: show "Match found" first
    }
  }

  useEffect(() => {
    if (!holdMatched) return undefined;
    const t = setTimeout(() => {
      setHoldMatched(false);
      setGameOpen(false);
    }, 1800);
    return () => clearTimeout(t);
  }, [holdMatched]);

  useEffect(() => {
    if (!isMatching && !conversationId && !localEnded) {
      const timer = setTimeout(() => {
        navigate("/chat-landing");
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [isMatching, conversationId, localEnded, navigate]);

  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [isEndModalOpen, setIsEndModalOpen] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState("");
  const [reportSuccess, setReportSuccess] = useState("");

  const handleFriendAction = () => {
    if (!canFriendAction || isSendingFriendRequest) return;
    if (friendStatus === "none") sendFriendRequest();
  };

  const handleCancelFriendRequest = () => {
    if (!canFriendAction || isCancellingFriendRequest) return;
    cancelFriendRequest();
  };

  const handleReportSubmit = async ({ reason, description }) => {
    setReportLoading(true);
    setReportError("");
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({
          reportedUserId: partnerUserId,
          conversationId,
          reason,
          description,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to submit report");

      setReportSuccess("Report submitted. We'll review it shortly.");
      setTimeout(() => {
        setIsReportModalOpen(false);
        setReportSuccess("");
      }, 2000);
    } catch (err) {
      setReportError(err.message);
    } finally {
      setReportLoading(false);
    }
  };

  const handleCancelMatchAndBot = () => {
    // Leaving the queue also ends an open bot chat; the server drops the
    // memory-only session and the local transcript is cleared immediately.
    bot.leave();
    handleCancelMatch();
  };

  if (isMatching || holdMatched) {
    return (
      <>
        <MatchingScreen
          onCancel={handleCancelMatchAndBot}
          matched={holdMatched && !isMatching}
          gameOpen={gameOpen}
          onGameOpenChange={setGameOpen}
          botOffer={bot.offerAvailable}
          botSession={bot.session}
          botMessages={bot.messages}
          botTyping={bot.botTyping}
          botReplyCount={bot.replyCount}
          botEnded={bot.endedReason === "limit" && Boolean(bot.session)}
          botNotice={
            bot.limitNotice
              ? "Umesh needs a break. You're still in the queue."
              : ""
          }
          onBotStart={bot.start}
          onBotDismiss={bot.dismissOffer}
          onBotSend={bot.send}
          onBotLeave={bot.leave}
          onBotBackToWaiting={bot.backToWaiting}
          userId={userId}
        />
        {showBotMatchToast && <BotMatchToast />}
      </>
    );
  }
  if (!isMatching && !conversationId && !localEnded) return null;
  return (
    <div className="fixed inset-0 flex flex-col bg-[#0D0F12] text-white" style={{ fontFamily: "'Sora', sans-serif" }}>
      {/* Desktop sidebar + main content row */}
      <div className="flex flex-1 min-h-0">
        <ChatSidebar
          userId={userId}
          canReport={conversationId !== null}
          friendStatus={friendStatus}
          canFriendAction={canFriendAction}
          isSendingFriendRequest={isSendingFriendRequest}
          isCancellingFriendRequest={isCancellingFriendRequest}
          onFriendClick={handleFriendAction}
          onCancelFriendClick={handleCancelFriendRequest}
          onReportClick={() => {
            setReportError("");
            setReportSuccess("");
            setIsReportModalOpen(true);
          }}
        />

        <main className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
          {/* Desktop Back Button (absolute) */}
          <button
            onClick={() => navigate("/chat-landing")}
            className="hidden md:flex absolute top-3 left-4 items-center gap-1 bg-transparent text-[#6B7280] hover:text-white border-none transition-colors duration-200 z-10 text-sm font-medium"
          >
            <ChevronLeft size={18} />
            Back
          </button>

          {/* Mobile top bar */}
          <div className="shrink-0 flex md:hidden items-center justify-between bg-[#111418] border-b border-white/[0.06] px-4 py-3">
            <button
              onClick={() => navigate("/chat-landing")}
              className="flex items-center gap-1 bg-transparent text-[#6B7280] hover:text-white border-none transition-colors duration-200 text-sm font-medium"
            >
              <ChevronLeft size={18} />
              Back
            </button>
            <div className="flex md:hidden items-center gap-0">
              <img src="/logo.png" alt="G-Chat" className="h-14 w-auto -mr-3" />
              <span className="text-white font-semibold text-lg tracking-tight leading-tight" style={{ fontFamily: "'Sora', sans-serif" }}>G-Chat</span>
            </div>
            <div className="flex items-center gap-0">
              {friendStatus !== "received" && (
                <>
                  <button
                    onClick={handleFriendAction}
                    disabled={
                      !canFriendAction ||
                      friendStatus === "friends" ||
                      friendStatus === "sent" ||
                      isSendingFriendRequest
                    }
                    aria-busy={isSendingFriendRequest}
                    aria-label={
                      isSendingFriendRequest
                        ? "Sending friend request"
                        : friendStatus === "sent"
                          ? "Request sent"
                          : friendStatus === "friends"
                            ? "Already friends"
                            : "Send friend request"
                    }
                    title={
                      isSendingFriendRequest
                        ? "Sending friend request"
                        : friendStatus === "sent"
                          ? "Request sent"
                          : friendStatus === "friends"
                            ? "Already friends"
                            : "Send friend request"
                    }
                    className={`flex items-center justify-center gap-1 p-3 rounded-xl transition-colors duration-200 ${!canFriendAction || friendStatus === "friends" || friendStatus === "sent"
                      ? "text-[#4B5563] cursor-not-allowed"
                      : isSendingFriendRequest
                        ? "text-emerald-400 cursor-wait"
                        : "text-emerald-400 hover:bg-white/[0.05]"
                      }`}
                  >
                    {isSendingFriendRequest ? (
                      <span className="flex h-5 w-5 items-center justify-center">
                        <span
                          className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin"
                          aria-hidden="true"
                        />
                      </span>
                    ) : friendStatus === "none" ? (
                      <UserPlus size={20} />
                    ) : friendStatus === "sent" ? (
                      <>
                        <Check size={17} />
                        <span className="text-[10px] font-semibold">Sent</span>
                      </>
                    ) : (
                      <>
                        <Check size={17} />
                        <span className="text-[10px] font-semibold">Friends</span>
                      </>
                    )}
                  </button>
                  {friendStatus === "sent" && (
                    <button
                      type="button"
                      onClick={handleCancelFriendRequest}
                      disabled={!canFriendAction || isCancellingFriendRequest}
                      aria-busy={isCancellingFriendRequest}
                      aria-label={
                        isCancellingFriendRequest
                          ? "Cancelling friend request"
                          : "Cancel friend request"
                      }
                      title="Cancel friend request"
                      className={`ml-1 flex h-11 w-11 items-center justify-center rounded-xl transition-colors duration-200 ${
                        !canFriendAction || isCancellingFriendRequest
                          ? "text-[#4B5563] cursor-not-allowed"
                          : "text-[#9CA3AF] hover:bg-white/[0.05] hover:text-white"
                      }`}
                    >
                      {isCancellingFriendRequest ? (
                        <span
                          className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <X size={18} />
                      )}
                    </button>
                  )}
                </>
              )}
              <button
                onClick={() => {
                  setReportError("");
                  setReportSuccess("");
                  setIsReportModalOpen(true);
                }}
                disabled={conversationId === null}
                className={`flex items-center justify-center p-3 rounded-xl transition-colors duration-200 ${conversationId !== null ? "text-red-400 hover:bg-white/[0.05]" : "text-[#4B5563] cursor-not-allowed"
                  }`}
              >
                <svg fill="currentColor" viewBox="0 0 20 20" className="w-5 h-5">
                  <path fillRule="evenodd" d="M3 6a3 3 0 013-3h10a1 1 0 01.8 1.6L14.25 8l2.55 3.4A1 1 0 0116 13H6a1 1 0 00-1 1v3a1 1 0 11-2 0V6z" clipRule="evenodd" />
                </svg>
              </button>
            </div>
          </div>

          {/* Network Status Banners */}
          {connectionStatus === "reconnecting" && (
            <div className="shrink-0 bg-yellow-500/10 border-b border-yellow-500/20 text-yellow-400 text-xs text-center py-2 flex items-center justify-center gap-2">
              <svg className="animate-spin h-3.5 w-3.5 text-yellow-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
              </svg>
              Reconnecting...
            </div>
          )}
          {connectionStatus === "disconnected" && (
            <div className="shrink-0 bg-red-500/10 border-b border-red-500/20 text-red-400 text-xs text-center py-2 flex items-center justify-center gap-2">
              Connection lost.
              <button
                onClick={() => {
                  setConnectionStatus("reconnecting");
                  socketRef.current?.connect();
                }}
                className="ml-1 underline font-semibold hover:text-red-300"
              >
                Retry
              </button>
            </div>
          )}

          <div className={`shrink-0 flex items-center justify-center gap-2 px-6 py-2.5 border-b text-xs font-semibold tracking-widest uppercase transition-colors duration-300 min-h-[36px]
          ${!localEnded && isActive
              ? "bg-emerald-500/5 border-emerald-500/10 text-emerald-500"
              : "bg-red-500/5 border-red-500/10 text-red-400"}`}>
            <span className={`w-1.5 h-1.5 rounded-full inline-block ${!localEnded && isActive ? "bg-emerald-500 animate-pulse" : "bg-red-400"}`} />
            {localEnded ? "You ended the chat" : (isActive ? `Connected to ${partnerNickname || "a stranger"}` : "Partner disconnected")}
          </div>

          {/* Incoming friend request */}
          {friendStatus === "received" && isActive && !localEnded && (
            <div className="shrink-0 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 px-3 sm:px-6 py-2.5 bg-emerald-500/[0.06] border-b border-emerald-500/15">
              <p className="flex-1 text-xs text-[#9CA3AF] leading-snug">
                <span className="font-semibold text-white">{partnerNickname || "Your partner"}</span> wants to be friends
              </p>
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <button
                  onClick={() => respondFriendRequest(false)}
                  className="flex-1 sm:flex-none min-h-[44px] px-4 py-3 rounded-xl bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] text-xs font-semibold hover:bg-white/[0.09] transition-colors duration-200"
                >
                  Decline
                </button>
                <button
                  onClick={() => respondFriendRequest(true)}
                  className="flex-1 sm:flex-none min-h-[44px] px-4 py-3 rounded-xl bg-emerald-500 text-[#04110C] text-xs font-semibold hover:bg-emerald-400 transition-colors duration-200"
                >
                  Accept
                </button>
              </div>
            </div>
          )}

          <MessageList messages={messages} userId={userId} isActive={isActive} isTyping={isTyping} partnerAvatarSeed={partnerAvatarSeed} partnerAvatarOptions={partnerAvatarOptions} partnerNickname={partnerNickname} onReply={handleReply} unsendMessage={unsendMessage} onReact={reactToMessage} gameCards={questionGame.cards} gameSecondsLeft={questionGame.secondsLeft} onAcceptInvite={questionGame.acceptInvite} onDeclineInvite={questionGame.declineInvite} onNextQuestion={questionGame.nextQuestion} onEndGame={questionGame.endGame} />

          {/* Typing indicator / friend notice (fixed-height slot, no layout jump) */}
          <div className="shrink-0 px-3 sm:px-6 pb-2 min-h-[32px] flex items-center">
            {friendNotice ? (
              <div
                role="status"
                title={friendNotice}
                className={`max-w-full truncate rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors duration-200 ${friendNoticeType === "error"
                  ? "bg-red-500/10 border-red-500/20 text-red-400"
                  : friendNoticeType === "success"
                    ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400"
                    : "bg-white/[0.04] border-white/[0.08] text-[#9CA3AF]"
                  }`}
              >
                {friendNotice}
              </div>
            ) : (
              isTyping && isActive && (
                <div className="flex items-center gap-2 text-emerald-500/80 text-sm font-medium transition-all duration-300">
                  <span>Partner is typing</span>
                  <div className="flex gap-1">
                    <span className="w-1.5 h-1.5 bg-emerald-500/80 rounded-full animate-bounce" style={{ animationDelay: "0ms" }}></span>
                    <span className="w-1.5 h-1.5 bg-emerald-500/80 rounded-full animate-bounce" style={{ animationDelay: "150ms" }}></span>
                    <span className="w-1.5 h-1.5 bg-emerald-500/80 rounded-full animate-bounce" style={{ animationDelay: "300ms" }}></span>
                  </div>
                </div>
              )
            )}
          </div>

          {questionGame.notice && (
            <div className="shrink-0 px-3 sm:px-5 pb-1">
              <button
                type="button"
                onClick={questionGame.dismissNotice}
                className="w-full min-h-[44px] rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-left text-xs font-medium text-red-400 transition-colors hover:bg-red-500/15"
              >
                {questionGame.notice.message}
              </button>
            </div>
          )}

          <ChatInputBar
            input={input}
            onInputChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onSend={sendMessage}
            onEnd={() => setIsEndModalOpen(true)}
            onNext={handleNext}
            onOpenGame={() => setGameSheetOpen(true)}
            onOpenGifs={() => setGifSheetOpen(true)}
            canPlayGame={canPlayGame}
            isActive={isActive}
            localEnded={localEnded}
            insertEmoji={insertEmoji}
            replyingTo={replyingTo}
            cancelReply={cancelReply}
          />
        </main>
      </div>{/* end flex row */}

      <QuestionGameSheet
        open={gameSheetOpen && isActive && !localEnded}
        onClose={() => setGameSheetOpen(false)}
        topics={questionGame.topics}
        onSend={questionGame.play}
        partnerNickname={partnerNickname}
      />

      <GifPickerSheet
        open={gifSheetOpen && isActive && !localEnded}
        onClose={() => setGifSheetOpen(false)}
        onSelect={sendGif}
        authenticatedFetch={authenticatedFetch}
      />

      {/* Blocker confirmation modal (for navigation via Back button) */}
      {isBlocking && (
        <LeaveConfirmModal onConfirm={confirmBlocker} onCancel={cancelBlocker} />
      )}

      {/* End button confirmation modal */}
      {isEndModalOpen && (
        <LeaveConfirmModal
          onConfirm={() => {
            setIsEndModalOpen(false);
            handleEnd();
          }}
          onCancel={() => setIsEndModalOpen(false)}
        />
      )}

      {/* Report modal */}
      {isReportModalOpen && (
        <ReportModal
          onCancel={() => setIsReportModalOpen(false)}
          onSubmit={handleReportSubmit}
          isLoading={reportLoading}
          error={reportError}
          success={reportSuccess}
        />
      )}

      {showBotMatchToast && <BotMatchToast />}

      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link href="https://fonts.googleapis.com/css2?family=Sora:wght@400;600;700&display=swap" rel="stylesheet" />
    </div>
  );
}