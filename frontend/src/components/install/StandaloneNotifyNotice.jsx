import { useEffect, useState } from "react";
import { Bell, X } from "lucide-react";
import {
  hasSeenStandaloneNotifyNotice,
  isStandaloneMode,
  markStandaloneNotifyNoticeSeen,
} from "../../services/install/pwaInstall.js";

/**
 * One-time, in-flow notice shown after the app is opened from its Home Screen
 * icon. It only calls the existing notification permission flow passed in by
 * the landing page; the push/notification code itself is untouched.
 */
export default function StandaloneNotifyNotice({
  permission,
  supported,
  enabling,
  onEnable,
}) {
  const [hidden, setHidden] = useState(
    () =>
      !isStandaloneMode() ||
      hasSeenStandaloneNotifyNotice() ||
      !supported ||
      permission !== "default"
  );

  useEffect(() => {
    if (!supported || permission !== "default") setHidden(true);
  }, [permission, supported]);

  if (hidden) return null;

  const markHandled = () => {
    markStandaloneNotifyNoticeSeen();
    setHidden(true);
  };

  const handleEnable = async () => {
    await onEnable?.();
    markHandled();
  };

  return (
    <div className="relative z-10 w-full max-w-3xl mx-auto px-4 sm:px-6 pt-3">
      <div className="flex items-start gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] px-3.5 py-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
          <Bell size={16} aria-hidden="true" />
        </div>

        <div className="min-w-0 flex-1">
          <p className="text-[0.8rem] font-medium leading-snug text-white">
            Want a nudge when someone is waiting?
          </p>
          <p className="mt-0.5 text-[0.7rem] leading-relaxed text-[#6B7280]">
            Turn on notifications so you don’t miss a match.
          </p>
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={handleEnable}
              disabled={enabling}
              className="min-h-[36px] rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-white transition-colors hover:bg-emerald-400 disabled:cursor-wait disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
            >
              {enabling ? "Enabling…" : "Enable notifications"}
            </button>
            <button
              type="button"
              onClick={markHandled}
              disabled={enabling}
              className="min-h-[36px] rounded-lg px-2.5 text-xs font-medium text-[#9CA3AF] transition-colors hover:bg-white/[0.05] hover:text-white disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
            >
              Not now
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={markHandled}
          aria-label="Dismiss notification hint"
          className="-mr-1 -mt-1 shrink-0 rounded-lg p-2 text-[#6B7280] transition-colors hover:bg-white/[0.05] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
