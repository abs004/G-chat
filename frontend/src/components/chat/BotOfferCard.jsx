import BotAvatar from "./BotAvatar.jsx";

/**
 * Small opt-in card shown on the waiting screen after the server offers the
 * bot. It never replaces the existing waiting UI or the Brick Breaker button.
 */
const BotOfferCard = ({ name = "Umesh", onStart, onDismiss }) => (
  <section
    aria-labelledby="bot-offer-title"
    className="mb-6 w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.06] p-4 text-left shadow-[0_8px_30px_rgba(0,0,0,0.25)]"
  >
    <div className="flex items-start gap-3">
      <BotAvatar size="lg" />
      <div className="min-w-0">
        <h3
          id="bot-offer-title"
          className="text-sm font-semibold leading-snug text-white"
        >
          Chat with {name} while you wait?
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-[#9CA3AF]">
          {name} is a bot. You&apos;ll be connected to a real student
          automatically as soon as one is available.
        </p>
      </div>
    </div>

    <div className="mt-3 flex gap-2">
      <button
        type="button"
        onClick={onDismiss}
        aria-label={`No thanks, do not chat with ${name}`}
        className="min-h-[44px] flex-1 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 text-xs font-semibold text-[#D1D5DB] transition-colors duration-200 hover:bg-white/[0.08] hover:text-white"
      >
        No thanks
      </button>
      <button
        type="button"
        onClick={onStart}
        aria-label={`Chat with ${name}`}
        className="min-h-[44px] flex-1 rounded-xl bg-emerald-500 px-3 text-xs font-semibold text-[#04110C] transition-colors duration-200 hover:bg-emerald-400"
      >
        Chat with {name}
      </button>
    </div>
  </section>
);

export default BotOfferCard;
