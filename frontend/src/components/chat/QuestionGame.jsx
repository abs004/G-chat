import { useEffect, useRef, useState } from "react";
import { Gamepad2, Sparkles, X } from "lucide-react";
import { QUESTION_GAME_RULES } from "../../constants/questionGame.js";

const formatSeconds = (seconds) => {
  if (seconds == null) return "";
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
};

function TopicChip({ active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`min-h-[44px] shrink-0 px-3.5 rounded-full text-xs font-semibold border transition-colors duration-200 ${active
        ? "bg-emerald-500 text-[#04110C] border-emerald-500"
        : "bg-white/[0.04] text-[#D1D5DB] border-white/[0.08] hover:bg-white/[0.08] hover:border-white/[0.14]"
        }`}
    >
      {children}
    </button>
  );
}

function SystemLine({ text }) {
  return (
    <div className="flex items-center gap-3 my-1">
      <div className="flex-1 h-px bg-white/[0.06]" />
      <span className="text-[0.7rem] text-[#6B7280] font-medium text-center">{text}</span>
      <div className="flex-1 h-px bg-white/[0.06]" />
    </div>
  );
}

function RulesBlock({ includeDeep = false }) {
  return (
    <div className="rounded-xl border-l-2 border-emerald-500/50 bg-white/[0.03] px-3 py-2 flex flex-col gap-1.5">
      <p className="text-xs font-semibold text-emerald-400/90">
        {QUESTION_GAME_RULES.title}
      </p>
      <ol className="flex flex-col gap-0.5 text-xs leading-snug text-[#9CA3AF]">
        {QUESTION_GAME_RULES.steps.map((step, index) => (
          <li key={step} className="flex gap-1.5">
            <span className="tabular-nums text-[#6B7280] shrink-0">{index + 1}.</span>
            <span className="min-w-0">{step}</span>
          </li>
        ))}
      </ol>
      {includeDeep && (
        <p className="text-xs leading-snug text-[#6B7280]">
          {QUESTION_GAME_RULES.deepNote}
        </p>
      )}
    </div>
  );
}

function InviteCard({ card, partnerNickname, secondsLeft, onAccept, onDecline, onEnd }) {
  const pending = card.status === "pending" || card.status === "accepting";
  const isInvitee = !card.isInviter;

  const statusText = (() => {
    if (card.status === "accepted") return "Game started.";
    if (card.status === "declined") return "Invite declined.";
    if (card.status === "expired") return "Invite expired.";
    if (card.status === "closed") return "Invite closed.";
    return null;
  })();

  return (
    <div className="w-full max-w-md mx-auto rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.06] px-4 py-3.5 flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <div className="w-7 h-7 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
          <Sparkles size={15} />
        </div>
        <span className="text-[0.65rem] uppercase tracking-widest text-emerald-400 font-semibold">
          Question game
        </span>
      </div>

      <p className="text-sm text-[#E5E7EB] leading-relaxed">
        {isInvitee ? (
          <>
            <span className="font-semibold text-white">{card.fromName}</span> wants to play a
            question game.
          </>
        ) : (
          <>
            Invite sent to{" "}
            <span className="font-semibold text-white">{partnerNickname || "your partner"}</span>.
          </>
        )}
      </p>

      <div className="rounded-xl bg-black/20 border border-white/[0.06] px-3 py-2 flex flex-col gap-0.5 text-xs text-[#9CA3AF]">
        <span>
          Topic: <span className="text-white font-medium">{card.topicLabel}</span>
        </span>
        <span>
          Deep questions:{" "}
          <span className="text-white font-medium">{card.includeDeep ? "on" : "off"}</span>
        </span>
      </div>

      <RulesBlock includeDeep={!!card.includeDeep} />

      {isInvitee && pending ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onDecline}
            disabled={card.status === "accepting"}
            className="flex-1 min-h-[44px] px-4 rounded-xl bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] text-sm font-semibold hover:bg-white/[0.09] disabled:opacity-50 transition-colors"
          >
            Decline
          </button>
          <button
            type="button"
            onClick={onAccept}
            disabled={card.status === "accepting"}
            className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-500 text-[#04110C] text-sm font-semibold hover:bg-emerald-400 disabled:opacity-60 transition-colors"
          >
            {card.status === "accepting" ? "Accepting…" : "Accept"}
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <p className="text-[0.7rem] text-[#6B7280] leading-snug">
            {pending
              ? `Waiting for ${partnerNickname || "your partner"} to accept${secondsLeft != null
                ? ` · expires in ${formatSeconds(secondsLeft)}`
                : ""
              }…`
              : statusText}
          </p>
          {pending && (
            <button
              type="button"
              onClick={onEnd}
              className="min-h-[44px] px-2 rounded-xl text-xs font-semibold text-[#6B7280] hover:text-red-400 transition-colors shrink-0"
            >
              End game
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function QuestionCard({ card, userId, partnerNickname, onNext, onEnd }) {
  const isMyTurn = card.askedToUserId?.toString() === userId?.toString();
  const active = !!card.active;

  return (
    <div
      className={`w-full max-w-md mx-auto rounded-2xl border px-4 py-3.5 flex flex-col gap-2.5 transition-colors ${active
        ? "bg-white/[0.05] border-emerald-500/20"
        : "bg-white/[0.025] border-white/[0.06]"
        }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[0.65rem] uppercase tracking-widest text-emerald-400 font-semibold truncate">
          {card.topicLabel}
        </span>
        <span className="text-[0.65rem] text-[#6B7280] shrink-0">Round {card.round}</span>
      </div>

      <p className={`text-base font-semibold leading-snug ${active ? "text-white" : "text-[#D1D5DB]"}`}>
        {card.text}
      </p>

      <p className="text-xs text-[#9CA3AF]">
        {isMyTurn
          ? "Your turn to answer"
          : `${partnerNickname || "Your partner"}'s turn to answer`}
      </p>

      {active && (
        <div className="flex items-center gap-3 pt-0.5">
          <button
            type="button"
            onClick={onNext}
            className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-500 text-[#04110C] text-sm font-semibold hover:bg-emerald-400 transition-colors"
          >
            Next question
          </button>
          <button
            type="button"
            onClick={onEnd}
            className="min-h-[44px] px-2 rounded-xl text-xs font-semibold text-[#6B7280] hover:text-red-400 transition-colors shrink-0"
          >
            End game
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Renders one game card (invite, question, or system line) inside the normal
 * message stream. Only the latest question card keeps its buttons active.
 */
export function QuestionGameCard({
  card,
  userId,
  partnerNickname,
  secondsLeft,
  onAccept,
  onDecline,
  onNext,
  onEnd,
}) {
  if (!card) return null;

  if (card.type === "system") return <SystemLine text={card.text} />;
  if (card.type === "invite") {
    return (
      <InviteCard
        card={card}
        partnerNickname={partnerNickname}
        secondsLeft={secondsLeft}
        onAccept={onAccept}
        onDecline={onDecline}
        onEnd={onEnd}
      />
    );
  }
  if (card.type === "question") {
    return (
      <QuestionCard
        card={card}
        userId={userId}
        partnerNickname={partnerNickname}
        onNext={onNext}
        onEnd={onEnd}
      />
    );
  }

  return null;
}

/**
 * Compact bottom sheet for starting a game. The inviter picks the topic and
 * whether deep questions are allowed; the invitee only accepts or declines.
 */
export function QuestionGameSheet({ open, onClose, topics = [], onSend, partnerNickname }) {
  const [selectedTopic, setSelectedTopic] = useState(null);
  const [includeDeep, setIncludeDeep] = useState(false);

  // Keep the latest close handler without resetting the form on every parent
  // render (Chat passes a fresh arrow function each time).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;

    setSelectedTopic(null);
    setIncludeDeep(false);

    const onKeyDown = (event) => {
      if (event.key === "Escape") onCloseRef.current?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!open) return null;

  const handleSend = () => {
    onSend?.({ topic: selectedTopic, includeDeep });
    onClose?.();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-label="Start a question game"
    >
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        className="relative w-full sm:max-w-md bg-[#111418] border-t sm:border border-white/[0.08] sm:rounded-2xl rounded-t-2xl px-4 pt-4 pb-[max(16px,env(safe-area-inset-bottom))] flex flex-col gap-4 shadow-2xl max-h-[85vh] overflow-y-auto"
        style={{ fontFamily: "'Sora', sans-serif" }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
              <Gamepad2 size={18} />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">Question game</p>
              <p className="text-[0.7rem] text-[#6B7280] truncate">
                {partnerNickname ? `Invite ${partnerNickname}` : "Invite your partner"} — answers
                happen in chat.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close question game"
            className="flex items-center justify-center min-h-[44px] min-w-[44px] -mr-1 rounded-xl text-[#6B7280] hover:text-white hover:bg-white/[0.05] transition-colors shrink-0"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-xs font-semibold text-[#9CA3AF]">Topic</p>
          <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 sm:flex-wrap sm:overflow-visible sm:mx-0 sm:px-0 sm:pb-0">
            <TopicChip active={selectedTopic === null} onClick={() => setSelectedTopic(null)}>
              Surprise me
            </TopicChip>
            {topics.map((topic) => (
              <TopicChip
                key={topic.id}
                active={selectedTopic === topic.id}
                onClick={() => setSelectedTopic(topic.id)}
              >
                {topic.label}
              </TopicChip>
            ))}
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={includeDeep}
          onClick={() => setIncludeDeep((value) => !value)}
          className="flex items-center justify-between gap-3 min-h-[52px] px-3.5 rounded-xl bg-white/[0.04] border border-white/[0.08] hover:bg-white/[0.06] transition-colors text-left"
        >
          <span className="flex flex-col">
            <span className="text-sm font-semibold text-white">Include deep questions</span>
            <span className="text-[0.7rem] text-[#6B7280]">
              Starts light and gets deeper after a few rounds.
            </span>
          </span>
          <span
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${includeDeep ? "bg-emerald-500" : "bg-white/[0.12]"
              }`}
          >
            <span
              className={`absolute top-1 w-5 h-5 rounded-full bg-white transition-transform ${includeDeep ? "translate-x-6" : "translate-x-1"
                }`}
            />
          </span>
        </button>

        <RulesBlock includeDeep={includeDeep} />

        <button
          type="button"
          onClick={handleSend}
          className="w-full min-h-[48px] px-4 rounded-xl bg-emerald-500 text-[#04110C] text-sm font-semibold hover:bg-emerald-400 active:scale-[0.99] transition-all"
        >
          Send invite
        </button>
      </div>
    </div>
  );
}

export default QuestionGameSheet;
