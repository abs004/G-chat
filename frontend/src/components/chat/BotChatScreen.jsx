import { useState } from "react";
import { Gamepad2 } from "lucide-react";
import BotAvatar from "./BotAvatar.jsx";
import MessageList from "./MessageList.jsx";
import ChatInputBar from "./ChatInputBar.jsx";

const MAX_MESSAGE_LENGTH = 1000;

/**
 * The Umesh chat, rendered inside the matchmaking flow. It reuses the existing
 * message list/bubble and input bar, but with a `botMode` switch that removes
 * every real-user action (report, block, friend, game, GIF, reactions, reply,
 * unsend, online status).
 */
const BotChatScreen = ({
  session,
  messages,
  botTyping,
  replyCount = 0,
  userId,
  ended = false,
  onSend,
  onLeave,
  onOpenGame,
  onBackToWaiting,
}) => {
  const [input, setInput] = useState("");

  const name = session?.name || "Umesh";
  const maxReplies = Number(session?.maxReplies) || 0;
  const remaining =
    maxReplies > 0 ? Math.max(0, maxReplies - replyCount) : null;
  const showLimitHint = !ended && remaining !== null && remaining <= 3;

  // MessageList/MessageBubble already understand this shape; no bot document
  // is ever created and no extra fields are persisted.
  const chatMessages = messages.map((message) => ({
    _id: message.id,
    sender: message.from === "user" ? userId : "bot",
    content: message.text,
    type: "text",
    createdAt: message.createdAt,
  }));

  const latestBotMessage =
    [...messages].reverse().find((message) => message.from === "bot")?.text ||
    "";

  const handleChange = (event) => {
    setInput(event.target.value.slice(0, MAX_MESSAGE_LENGTH));
  };

  const handleSend = () => {
    if (ended) return;
    const text = input.trim();
    if (!text) return;
    const sent = onSend?.(text);
    if (sent !== false) setInput("");
  };

  const handleKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSend();
    }
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col text-white"
      style={{ fontFamily: "'Sora', sans-serif" }}
    >
      <header className="flex shrink-0 items-center justify-between gap-2 px-3 pb-2 pt-[max(12px,env(safe-area-inset-top))]">
        <div className="flex min-w-0 items-center gap-2.5">
          <BotAvatar size="lg" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-base font-bold leading-tight text-white">
                {name}
              </h1>
              <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[0.6rem] font-bold uppercase tracking-wider text-emerald-400">
                Bot
              </span>
            </div>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[#6B7280]">
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  ended ? "bg-[#6B7280]" : "animate-pulse bg-emerald-500"
                }`}
              />
              {ended ? "Signed off" : "Still matching..."}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onOpenGame && (
            <button
              type="button"
              onClick={onOpenGame}
              aria-label="Play Brick Breaker while you wait"
              title="Play Brick Breaker"
              className="flex h-11 w-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-400 transition-colors duration-200 hover:bg-emerald-500/20"
            >
              <Gamepad2 size={18} />
            </button>
          )}
          <button
            type="button"
            onClick={onLeave}
            aria-label="Leave chat with Umesh"
            className="min-h-[44px] rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-semibold text-[#9CA3AF] transition-colors duration-200 hover:border-red-500/50 hover:bg-red-500/5 hover:text-red-400"
          >
            Leave
          </button>
        </div>
      </header>

      {session?.disclosure && (
        <div className="shrink-0 px-3 pb-2">
          <p className="rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-2 text-[0.7rem] leading-relaxed text-[#9CA3AF]">
            {session.disclosure}
          </p>
        </div>
      )}

      <MessageList
        messages={chatMessages}
        userId={userId}
        isActive
        isTyping={false}
        partnerNickname={name}
        botMode
      />

      {/* The live region announces only new bot text, never user text. */}
      <div className="sr-only" role="status" aria-live="polite">
        {latestBotMessage}
      </div>

      {ended ? (
        // The ended state replaces the typing slot, so the input does not move
        // when the chat closes. The note is announced once when it appears.
        <div className="shrink-0 border-t border-white/[0.06] px-3 pb-3 pt-3 sm:px-6">
          <p
            role="status"
            aria-live="polite"
            className="rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-2 text-xs leading-relaxed text-[#9CA3AF]"
          >
            {name} has signed off. You&apos;re still in the queue, and
            you&apos;ll be connected automatically when a real student joins.
          </p>
          <button
            type="button"
            onClick={onBackToWaiting}
            className="mt-2 flex min-h-[44px] w-full items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 text-xs font-semibold text-emerald-400 transition-colors duration-200 hover:bg-emerald-500/20"
          >
            Back to waiting
          </button>
        </div>
      ) : (
        // Fixed-height slot so the typing indicator cannot shift the input.
        <div className="flex min-h-[32px] shrink-0 items-center px-3 pb-2 sm:px-6">
          {botTyping ? (
            <div className="flex items-center gap-2 text-sm font-medium text-emerald-500/80">
              <span>{name} is typing</span>
              <div className="flex gap-1" aria-hidden="true">
                <span
                  className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-500/80"
                  style={{ animationDelay: "0ms" }}
                />
                <span
                  className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-500/80"
                  style={{ animationDelay: "150ms" }}
                />
                <span
                  className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-500/80"
                  style={{ animationDelay: "300ms" }}
                />
              </div>
            </div>
          ) : showLimitHint ? (
            <p className="text-xs text-[#9CA3AF]" role="status">
              {remaining > 0
                ? `${name} has ${remaining} ${
                    remaining === 1 ? "reply" : "replies"
                  } left in this chat.`
                : `${name} will wrap up this chat after your next message.`}
            </p>
          ) : null}
        </div>
      )}

      <ChatInputBar
        botMode
        input={input}
        onInputChange={handleChange}
        onKeyDown={handleKeyDown}
        onSend={handleSend}
        isActive={!ended}
        localEnded={false}
      />
    </div>
  );
};

export default BotChatScreen;
