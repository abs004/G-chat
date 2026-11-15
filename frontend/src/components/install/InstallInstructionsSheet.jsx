import { useEffect } from "react";
import { Check, Plus, Share, X } from "lucide-react";

const STEPS = [
  {
    icon: Share,
    label: "Tap the Share button in Safari.",
  },
  {
    icon: Plus,
    label: "Scroll down and tap “Add to Home Screen”.",
  },
  {
    icon: Check,
    label: "Tap “Add”.",
  },
];

/**
 * iOS Safari has no beforeinstallprompt event, so we show three short manual
 * steps instead. Rendered as a bottom sheet that follows the app's dark theme.
 */
export default function InstallInstructionsSheet({ open, onClose }) {
  useEffect(() => {
    if (!open) return undefined;

    const handleKeyDown = (event) => {
      if (event.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", handleKeyDown);

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="install-sheet-title"
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-md rounded-t-2xl border border-white/[0.08] bg-[#111418] px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3 shadow-2xl sm:rounded-2xl sm:pb-6"
        style={{ fontFamily: "'Sora', sans-serif" }}
      >
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-white/15 sm:hidden" />

        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="install-sheet-title"
              className="text-base font-semibold tracking-tight text-white"
            >
              Add G-Chat to your Home Screen
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#6B7280]">
              It takes a few seconds in Safari.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close install instructions"
            className="-mr-1 -mt-1 flex h-9 w-9 items-center justify-center rounded-lg text-[#6B7280] transition-colors hover:bg-white/[0.05] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <ol className="mt-5 flex flex-col gap-3">
          {STEPS.map((step, index) => {
            const Icon = step.icon;
            return (
              <li key={step.label} className="flex items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-emerald-500/20 bg-emerald-500/10 text-emerald-400">
                  <Icon size={17} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-[0.65rem] font-semibold uppercase tracking-widest text-[#4B5563]">
                    Step {index + 1}
                  </p>
                  <p className="text-sm leading-snug text-white">{step.label}</p>
                </div>
              </li>
            );
          })}
        </ol>

        <button
          type="button"
          onClick={onClose}
          className="mt-5 flex min-h-[44px] w-full items-center justify-center rounded-xl bg-emerald-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
        >
          Got it
        </button>
      </div>
    </div>
  );
}
