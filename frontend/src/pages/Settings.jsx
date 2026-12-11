import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, ChevronLeft } from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import useInstallPrompt from "../hooks/useInstallPrompt.js";
import {
  MessageSoundToggle,
  PrivacyToggles,
} from "../components/settings/PreferenceControls.jsx";
import InstallInstructionsSheet from "../components/install/InstallInstructionsSheet.jsx";
import PageToast from "../components/settings/PageToast.jsx";

/**
 * Settings page: sounds, privacy and install app.
 * Nickname and avatar editing live on /profile.
 */
export default function Settings() {
  const navigate = useNavigate();
  const { authenticatedFetch } = useAuth();

  const [toast, setToast] = useState({ message: "", type: "" });
  const [installSheetOpen, setInstallSheetOpen] = useState(false);
  const {
    menuVisible: installMenuVisible,
    mode: installMode,
    promptInstall,
  } = useInstallPrompt();

  const showToast = (message, type = "success") => {
    setToast({ message, type });
    setTimeout(() => setToast({ message: "", type: "" }), 3000);
  };

  const handleInstall = async () => {
    if (installMode === "ios") {
      setInstallSheetOpen(true);
      return;
    }
    await promptInstall();
  };

  return (
    <div
      className="min-h-[100dvh] bg-[#0D0F12] text-white flex flex-col"
      style={{ fontFamily: "'Sora', sans-serif" }}
    >
      {/* Header */}
      <header className="sticky top-0 z-20 bg-[#0D0F12]/95 backdrop-blur border-b border-white/[0.06] px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 shrink-0">
        <div className="max-w-2xl mx-auto flex items-center gap-2">
          <button
            onClick={() => navigate("/chat-landing")}
            aria-label="Back to home"
            className="flex items-center justify-center p-3 -ml-3 rounded-xl text-[#9CA3AF] hover:text-white hover:bg-white/[0.05] transition-colors cursor-pointer bg-transparent border-none"
          >
            <ChevronLeft size={20} />
          </button>
          <div className="flex-1 min-w-0">
            <h1 className="text-white font-semibold text-lg tracking-tight">
              Settings
            </h1>
            <p className="text-[#6B7280] text-xs mt-0.5">
              Sounds, privacy and app preferences
            </p>
          </div>
        </div>
      </header>

      {/* Content */}
      <main className="flex-1 max-w-2xl w-full mx-auto px-4 py-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] flex flex-col gap-8 md:gap-10">
        {/* ── Sound preferences ─────────────────────────────────────────── */}
        <section className="flex flex-col gap-4">
          <div>
            <h2 className="text-white font-semibold text-base">Sounds</h2>
            <p className="text-[#6B7280] text-xs mt-0.5">
              Choose whether new messages play a sound
            </p>
          </div>

          <MessageSoundToggle />
        </section>

        {/* ── Privacy ───────────────────────────────────────────────────── */}
        <section className="flex flex-col gap-4">
          <div>
            <h2 className="text-white font-semibold text-base">Privacy</h2>
            <p className="text-[#6B7280] text-xs mt-0.5">
              Control what your friends can see
            </p>
          </div>

          <PrivacyToggles
            authenticatedFetch={authenticatedFetch}
            onNotify={showToast}
          />
        </section>

        {/* ── Install app ───────────────────────────────────────────────── */}
        {installMenuVisible && (
          <section className="flex flex-col gap-4">
            <div>
              <h2 className="text-white font-semibold text-base">Install app</h2>
              <p className="text-[#6B7280] text-xs mt-0.5">
                Add G-Chat to your home screen for quick access and notifications
              </p>
            </div>

            <button
              type="button"
              onClick={handleInstall}
              className="flex w-full sm:w-auto items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-white font-semibold text-sm px-5 py-3 rounded-xl transition-all duration-200 border-none cursor-pointer shadow-[0_4px_14px_rgba(16,185,129,0.25)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
            >
              <Download size={18} aria-hidden="true" />
              Install app
            </button>
          </section>
        )}
      </main>

      <InstallInstructionsSheet
        open={installSheetOpen}
        onClose={() => setInstallSheetOpen(false)}
      />

      <PageToast message={toast.message} type={toast.type} />
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link
        href="https://fonts.googleapis.com/css2?family=Sora:wght@400;500;600;700&display=swap"
        rel="stylesheet"
      />
    </div>
  );
}
