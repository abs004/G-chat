import { lazy, Suspense } from "react";
import { Gamepad2 } from "lucide-react";
import BotChatScreen from "./BotChatScreen.jsx";
import BotOfferCard from "./BotOfferCard.jsx";

const GameUnavailable = () => (
  <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-[#6B7280]">
    Couldn't load the game. You're still in the queue.
  </div>
);

// Loaded only when the user opts in. If the chunk fails to load (offline, or a
// new deploy replaced it), fall back to a message instead of crashing the app.
const BrickBreaker = lazy(() =>
  import("./BrickBreaker.jsx").catch(() => ({ default: GameUnavailable }))
);

const GameLoading = () => (
  <div className="flex flex-1 items-center justify-center text-sm text-[#6B7280]">
    Loading game…
  </div>
);

/**
 * Full-screen overlay displayed while waiting for a match.
 * Optional mini game: gameOpen / onGameOpenChange are controlled by the parent.
 * `matched` shows a "Match found" overlay while the parent holds this screen briefly.
 */
const MatchingScreen = ({
  onCancel,
  matched = false,
  gameOpen = false,
  onGameOpenChange,
  botOffer = null,
  botSession = null,
  botMessages = [],
  botTyping = false,
  botReplyCount = 0,
  botEnded = false,
  botNotice = "",
  onBotStart,
  onBotDismiss,
  onBotSend,
  onBotLeave,
  onBotBackToWaiting,
  userId,
}) => {
  const canPlay = typeof onGameOpenChange === "function";
  const playing = canPlay && gameOpen;

  return (
    <div
      className="relative flex h-[100dvh] flex-col overflow-hidden bg-[#0D0F12] text-white"
      style={{ fontFamily: "'Sora', sans-serif" }}
    >
      {playing ? (
        <>
          <header className="flex shrink-0 items-center justify-between gap-3 px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))]">
            <div className="flex min-w-0 items-center gap-2">
              <span className="relative flex h-2.5 w-2.5 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
              </span>
              <span className="truncate text-sm font-semibold">Finding someone…</span>
            </div>
            <button
              onClick={onCancel}
              disabled={matched}
              className="rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-medium text-[#9CA3AF] transition-all duration-200 hover:border-red-500/50 hover:bg-red-500/5 hover:text-red-400 disabled:opacity-40"
            >
              Cancel
            </button>
          </header>

          <main className="flex min-h-0 flex-1 flex-col px-3">
            <Suspense fallback={<GameLoading />}>
              <BrickBreaker frozen={matched} />
            </Suspense>
          </main>

          <footer className="flex shrink-0 justify-center pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
            <button
              onClick={() => onGameOpenChange(false)}
              disabled={matched}
              className="rounded-xl px-4 py-2 text-xs font-medium text-[#6B7280] transition-colors hover:text-white disabled:opacity-40"
            >
              Close game
            </button>
          </footer>
        </>
      ) : botSession ? (
        <BotChatScreen
          session={botSession}
          messages={botMessages}
          botTyping={botTyping}
          replyCount={botReplyCount}
          ended={botEnded}
          userId={userId}
          onSend={onBotSend}
          onLeave={onBotLeave}
          onOpenGame={canPlay ? () => onGameOpenChange(true) : undefined}
          onBackToWaiting={onBotBackToWaiting}
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center">
          {/* Animated rings */}
          <div className="relative mb-10 flex items-center justify-center">
            <span
              className="absolute h-28 w-28 animate-ping rounded-full border border-emerald-500/10"
              style={{ animationDuration: "2s" }}
            />
            <span
              className="absolute h-20 w-20 animate-ping rounded-full border border-emerald-500/20"
              style={{ animationDuration: "2s", animationDelay: "0.3s" }}
            />
            <img
              src="/logo.png"
              alt="G-Chat"
              className="h-20 w-auto object-contain drop-shadow-[0_0_16px_rgba(16,185,129,0.6)]"
            />
          </div>

          <h2 className="mb-2 text-2xl font-bold text-white">Finding someone…</h2>
          <p className="mb-10 text-sm text-[#6B7280]">Looking for a student to connect you with</p>

          {/* Animated dots */}
          <div className="mb-8 flex items-center gap-1.5">
            {[0, 1, 2, 3, 4].map((i) => (
              <span
                key={i}
                className="h-1.5 w-1.5 rounded-full bg-emerald-500"
                style={{
                  animation: "matchDot 1.4s ease-in-out infinite",
                  animationDelay: `${i * 0.15}s`,
                  opacity: 0.3,
                }}
              />
            ))}
          </div>

          {botNotice && (
            <div
              role="status"
              className="mb-6 w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.06] px-4 py-3 text-center text-sm leading-relaxed text-emerald-300"
            >
              {botNotice}
            </div>
          )}

          {!matched && botOffer && onBotStart && onBotDismiss && (
            <BotOfferCard
              name={botOffer.name}
              onStart={onBotStart}
              onDismiss={onBotDismiss}
            />
          )}

          {canPlay && (
            <button
              onClick={() => onGameOpenChange(true)}
              aria-label="Play Brick Breaker while you wait"
              className="mb-4 flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-5 py-2.5 text-sm font-semibold text-emerald-400 transition-all duration-200 hover:bg-emerald-500/20"
            >
              <Gamepad2 size={16} />
              Play Brick Breaker while you wait
            </button>
          )}

          <button
            onClick={onCancel}
            aria-label="Cancel matchmaking"
            className="cursor-pointer rounded-xl border border-white/10 bg-white/5 px-6 py-2.5 text-sm font-medium text-[#9CA3AF] transition-all duration-200 hover:border-red-500/50 hover:bg-red-500/5 hover:text-red-400"
          >
            Cancel
          </button>
        </div>
      )}

      {matched && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#0D0F12]/85 backdrop-blur-sm">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">
            <svg className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <p className="text-lg font-bold">Match found!</p>
          <p className="text-sm text-[#9CA3AF]">Joining the chat…</p>
        </div>
      )}

      <style>{`
        @keyframes matchDot {
          0%, 60%, 100% { opacity: 0.2; transform: scaleY(1); }
          30% { opacity: 1; transform: scaleY(1.6); }
        }
      `}</style>

      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link href="https://fonts.googleapis.com/css2?family=Sora:wght@400;600;700&display=swap" rel="stylesheet" />
    </div>
  );
};

export default MatchingScreen;