import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";
import useInstallPrompt from "../../hooks/useInstallPrompt.js";
import {
  hasShownInstallBannerThisSession,
  markInstallBannerShown,
} from "../../services/install/pwaInstall.js";

/**
 * Compact install banner for the home/matchmaking screen only.
 *
 * It lives in normal document flow (never fixed), so it cannot cover the Play
 * button or a chat input. The banner is shown at most once per browser
 * session; dismissing it suppresses it for 24 hours but keeps the menu item.
 */
export default function InstallBanner({ onIosInstall }) {
  const { shouldOfferBanner, mode, promptInstall, dismissBanner } =
    useInstallPrompt();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!shouldOfferBanner) return;
    if (hasShownInstallBannerThisSession()) return;

    markInstallBannerShown();
    setVisible(true);
  }, [shouldOfferBanner]);

  if (!visible || !shouldOfferBanner || !mode) return null;

  const handleInstall = () => {
    if (mode === "ios") {
      onIosInstall?.();
      return;
    }
    setVisible(false);
    promptInstall();
  };

  const handleDismiss = () => {
    setVisible(false);
    dismissBanner(mode);
  };

  // ── In-app browser hint (Instagram, WhatsApp, Facebook, …) ────────────────
  if (mode === "inapp") {
    return (
      <div className="relative z-10 w-full max-w-3xl mx-auto px-4 sm:px-6 pt-3">
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-white/[0.08] bg-[#111418]/95 px-3.5 py-3 shadow-lg backdrop-blur-sm"
        >
          <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-400 flex items-center justify-center shrink-0">
            <Download size={16} aria-hidden="true" />
          </div>

          <div className="min-w-0 flex-1">
            <p className="text-[0.8rem] font-medium leading-snug text-white">
              For the best experience, open G-Chat in Chrome
            </p>
            <p className="mt-0.5 text-[0.7rem] leading-relaxed text-[#6B7280]">
              Tap the ⋮ or ... menu, then choose “Open in browser”.
            </p>
          </div>

          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss browser hint"
            className="-mr-1 -mt-1 shrink-0 rounded-lg p-2 text-[#6B7280] transition-colors hover:bg-white/[0.05] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  // ── Install banner (Chromium native prompt or iOS manual instructions) ────
  return (
    <div className="relative z-10 w-full max-w-3xl mx-auto px-4 sm:px-6 pt-3">
      <div
        role="region"
        aria-label="Install G-Chat"
        className="flex items-center gap-2.5 rounded-xl border border-emerald-500/20 bg-[#111418]/95 px-3 py-2.5 shadow-lg backdrop-blur-sm sm:px-3.5"
      >
        <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-400 flex items-center justify-center shrink-0">
          <Download size={16} aria-hidden="true" />
        </div>

        <p className="min-w-0 flex-1 text-[0.78rem] font-medium leading-snug text-white sm:text-[0.8rem]">
          Install G-Chat for quick access and notifications
        </p>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={handleInstall}
            className="min-h-[36px] rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-white transition-colors hover:bg-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
          >
            Install
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss install banner"
            className="rounded-lg p-2 text-[#6B7280] transition-colors hover:bg-white/[0.05] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
