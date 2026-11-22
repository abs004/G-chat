import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download } from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";
import {
  areAvatarOptionsEqual,
  normalizeAvatarOptions,
} from "../constants/avatarOptions.js";
import AvatarCreator from "../components/avatar/AvatarCreator.jsx";
import useInstallPrompt from "../hooks/useInstallPrompt.js";
import useMessageSoundSetting from "../hooks/useMessageSoundSetting.js";
import InstallInstructionsSheet from "../components/install/InstallInstructionsSheet.jsx";

function Toast({ message, type }) {
  if (!message) return null;
  return (
    <div className={`fixed bottom-24 sm:bottom-6 left-1/2 -translate-x-1/2 px-4 py-2 rounded-xl text-sm font-medium text-white shadow-xl flex items-center gap-2 z-50 ${type === "error" ? "bg-red-500" : "bg-emerald-500"
      }`}>
      {type === "success" && (
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
        </svg>
      )}
      {message}
    </div>
  );
}

export default function Settings() {
  const navigate = useNavigate();
  const {
    avatarSeed,
    avatarOptions,
    updateAvatarSeed,
    updateAvatarOptions,
    nickname: savedNickname,
    updateNickname,
    authenticatedFetch,
  } = useAuth();

  // ── Avatar state ─────────────────────────────────────────────────────────────
  const [draftSeed, setDraftSeed] = useState(avatarSeed || "default");
  const [draftOptions, setDraftOptions] = useState(() =>
    normalizeAvatarOptions(avatarOptions)
  );
  const [isSaving, setIsSaving] = useState(false);
  const [toast, setToast] = useState({ message: "", type: "" });
  const [installSheetOpen, setInstallSheetOpen] = useState(false);
  const {
    menuVisible: installMenuVisible,
    mode: installMode,
    promptInstall,
  } = useInstallPrompt();
  const { enabled: messageSoundsEnabled, setEnabled: setMessageSoundsEnabled } =
    useMessageSoundSetting();

  // ── Privacy: appear offline ────────────────────────────────────────────────
  const [appearOffline, setAppearOffline] = useState(false);
  const [appearOfflineLoading, setAppearOfflineLoading] = useState(true);
  const [appearOfflineSaving, setAppearOfflineSaving] = useState(false);

  // ── Notifications: friend-online master switch ─────────────────────────────
  const [friendOnlineNotifications, setFriendOnlineNotifications] =
    useState(true);
  const [friendOnlineLoading, setFriendOnlineLoading] = useState(true);
  const [friendOnlineSaving, setFriendOnlineSaving] = useState(false);

  useEffect(() => {
    let active = true;

    (async () => {
      try {
        const res = await authenticatedFetch(`${API_BASE_URL}/profile`, {
          method: "GET",
          headers: { Authorization: `Bearer ${getToken()}` },
        });
        const data = await res.json().catch(() => ({}));
        const value = data?.data?.appearOffline ?? data?.appearOffline;
        const friendValue =
          data?.data?.friendOnlineNotifications ??
          data?.friendOnlineNotifications;
        if (active && res.ok) {
          if (typeof value === "boolean") setAppearOffline(value);
          if (typeof friendValue === "boolean") {
            setFriendOnlineNotifications(friendValue);
          }
        }
      } catch {
        // Keep the defaults; the toggles still work if this read failed.
      } finally {
        if (active) {
          setAppearOfflineLoading(false);
          setFriendOnlineLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [authenticatedFetch]);

  const handleToggleAppearOffline = async () => {
    if (appearOfflineSaving || appearOfflineLoading) return;

    const next = !appearOffline;
    setAppearOfflineSaving(true);
    setAppearOffline(next);

    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/profile`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ appearOffline: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || "Failed to update privacy setting");
      }

      const saved = data?.data?.appearOffline ?? data?.appearOffline ?? next;
      setAppearOffline(Boolean(saved));
      showToast(
        saved
          ? "You're appearing offline."
          : "You're visible to friends again."
      );
    } catch (err) {
      setAppearOffline(!next);
      showToast(err.message || "Failed to update privacy setting", "error");
    } finally {
      setAppearOfflineSaving(false);
    }
  };

  const handleToggleFriendOnlineNotifications = async () => {
    if (friendOnlineSaving || friendOnlineLoading) return;

    const next = !friendOnlineNotifications;
    setFriendOnlineSaving(true);
    setFriendOnlineNotifications(next);

    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/profile`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ friendOnlineNotifications: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          data.message || "Failed to update notification setting"
        );
      }

      const saved =
        data?.data?.friendOnlineNotifications ??
        data?.friendOnlineNotifications ??
        next;
      setFriendOnlineNotifications(saved !== false);
      showToast(
        saved
          ? "Friend online notifications on."
          : "Friend online notifications off."
      );
    } catch (err) {
      setFriendOnlineNotifications(!next);
      showToast(
        err.message || "Failed to update notification setting",
        "error"
      );
    } finally {
      setFriendOnlineSaving(false);
    }
  };

  const isAvatarDirty =
    draftSeed !== avatarSeed || !areAvatarOptionsEqual(draftOptions, avatarOptions);

  // ── Nickname state ───────────────────────────────────────────────────────────
  const [nicknameInput, setNicknameInput] = useState(savedNickname || "");
  const [nicknameError, setNicknameError] = useState("");
  const [isSavingNickname, setIsSavingNickname] = useState(false);

  const validateNicknameLocal = (val) => {
    if (!val || val.trim().length === 0) return "Nickname is required";
    if (val.trim().length < 3) return "At least 3 characters";
    if (val.trim().length > 20) return "Max 20 characters";
    if (!/^[a-zA-Z0-9_]+$/.test(val.trim())) return "Only letters, numbers and underscores";
    return null;
  };

  const nicknameValidationError = validateNicknameLocal(nicknameInput);
  const isNicknameSaveDisabled = isSavingNickname || Boolean(nicknameValidationError) || nicknameInput.trim() === (savedNickname || "");

  const handleNicknameChange = (e) => {
    const val = e.target.value;
    setNicknameInput(val);
    setNicknameError(validateNicknameLocal(val) || "");
  };

  const showToast = (message, type = "success") => {
    setToast({ message, type });
    setTimeout(() => setToast({ message: "", type: "" }), 3000);
  };

  const handleSaveNickname = async () => {
    const localError = validateNicknameLocal(nicknameInput);
    if (localError) { setNicknameError(localError); return; }

    setIsSavingNickname(true);
    setNicknameError("");
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/nickname`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ nickname: nicknameInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setNicknameError(data.message || "Failed to update nickname");
        return;
      }
      updateNickname(data.nickname);
      showToast("Nickname updated!");
    } catch (err) {
      setNicknameError(err.message);
    } finally {
      setIsSavingNickname(false);
    }
  };

  /** Restores the last saved avatar (seed + options). */
  const handleResetAvatar = () => {
    setDraftSeed(avatarSeed || "default");
    setDraftOptions(normalizeAvatarOptions(avatarOptions));
  };

  const handleSaveAvatar = async () => {
    if (!isAvatarDirty || isSaving) return;

    setIsSaving(true);
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/avatar`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ avatarSeed: draftSeed, avatarOptions: draftOptions }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to update avatar");

      updateAvatarSeed(data.avatarSeed ?? draftSeed);
      updateAvatarOptions(data.avatarOptions ?? draftOptions);
      showToast("Avatar updated!");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setIsSaving(false);
    }
  };

  const handleInstall = async () => {
    if (installMode === "ios") {
      setInstallSheetOpen(true);
      return;
    }
    await promptInstall();
  };

  return (
    <div className="min-h-screen bg-[#0D0F12] text-white flex flex-col" style={{ fontFamily: "'Sora', sans-serif" }}>
      {/* Header */}
      <header className="flex items-center px-4 sm:px-6 py-5 border-b border-white/[0.06] bg-[#0D0F12] shrink-0 lg:sticky lg:top-0 lg:z-10">
        <button
          onClick={() => navigate("/chat-landing")}
          className="mr-4 p-2 -ml-2 rounded-xl hover:bg-white/[0.06] text-[#6B7280] hover:text-white transition-colors cursor-pointer bg-transparent border-none"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
          </svg>
        </button>
        <div>
          <h1 className="text-white font-bold text-lg tracking-tight">Settings</h1>
          <p className="text-[#4B5563] text-xs">Customize your profile</p>
        </div>
      </header>

      {/* Content */}
      <main className="flex-1 max-w-4xl w-full mx-auto p-4 sm:p-6 md:p-8 flex flex-col gap-8 md:gap-10">

        {/* ── Nickname section ───────────────────────────────────────────── */}
        <section className="flex flex-col gap-4">
          <div>
            <h2 className="text-white font-semibold text-base">Your Nickname</h2>
            <p className="text-[#6B7280] text-xs mt-0.5">This is what your chat partner will see</p>
          </div>

          <div className="relative">
            <input
              id="settings-nickname-input"
              type="text"
              maxLength={20}
              placeholder={savedNickname ? savedNickname : "No nickname set yet"}
              value={nicknameInput}
              onChange={handleNicknameChange}
              disabled={isSavingNickname}
              className={`w-full px-4 py-3 text-sm text-white bg-white/[0.04] border rounded-xl outline-none transition-all duration-150 placeholder-[#4B5563] pr-14
                ${
                  nicknameError
                    ? "border-red-500/50 focus:border-red-400 focus:ring-2 focus:ring-red-500/20"
                    : "border-white/[0.08] focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                } disabled:opacity-50`}
            />
            <span className={`absolute right-4 top-1/2 -translate-y-1/2 text-xs tabular-nums
              ${nicknameInput.length >= 20 ? "text-red-400" : "text-[#6B7280]"}`}>
              {nicknameInput.length}/20
            </span>
          </div>

          {nicknameError && (
            <p className="-mt-2 text-xs text-red-400">{nicknameError}</p>
          )}

          <button
            onClick={handleSaveNickname}
            disabled={isNicknameSaveDisabled}
            className="flex items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 disabled:hover:bg-emerald-500 disabled:cursor-not-allowed text-white font-semibold py-3.5 px-6 rounded-xl transition-all duration-200 border-none shadow-[0_4px_14px_rgba(16,185,129,0.25)] hover:shadow-[0_6px_20px_rgba(16,185,129,0.35)] disabled:shadow-none"
          >
            {isSavingNickname ? (
              <>
                <svg className="animate-spin w-5 h-5" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
                Saving...
              </>
            ) : "Save Nickname"}
          </button>
        </section>

        {/* ── Avatar section ────────────────────────────────────────────── */}
        <section className="flex flex-col gap-4">
          <div>
            <h2 className="text-white font-semibold text-base">Your Avatar</h2>
            <p className="text-[#9CA3AF] text-xs mt-0.5">
              Choose a category, then fine-tune the details
            </p>
          </div>

          <AvatarCreator
            seed={draftSeed}
            options={draftOptions}
            onChange={setDraftOptions}
            onReset={handleResetAvatar}
            disabled={isSaving}
            isDirty={isAvatarDirty}
            stickyTop="max(0.75rem, env(safe-area-inset-top))"
            saveButton={
              <button
                type="button"
                onClick={handleSaveAvatar}
                disabled={!isAvatarDirty || isSaving}
                aria-busy={isSaving}
                className="flex min-h-11 w-full sm:w-auto items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 disabled:hover:bg-emerald-500 disabled:cursor-not-allowed text-white font-semibold px-5 py-2.5 rounded-xl transition-all duration-200 cursor-pointer border-none shadow-[0_4px_14px_rgba(16,185,129,0.25)] hover:shadow-[0_6px_20px_rgba(16,185,129,0.35)] disabled:shadow-none text-sm"
              >
                {isSaving ? (
                  <>
                    <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                    </svg>
                    Saving...
                  </>
                ) : toast.message === "Avatar updated!" ? (
                  "Saved!"
                ) : (
                  "Save Avatar"
                )}
              </button>
            }
          />
        </section>

        {/* ── Sound preferences ─────────────────────────────────────────── */}
        <section className="flex flex-col gap-4">
          <div>
            <h2 className="text-white font-semibold text-base">Sounds</h2>
            <p className="text-[#6B7280] text-xs mt-0.5">
              Choose whether new messages play a sound
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={messageSoundsEnabled}
            aria-label="Message sounds"
            onClick={() => setMessageSoundsEnabled(!messageSoundsEnabled)}
            className="flex min-h-[56px] w-full items-center justify-between gap-3 px-4 py-3 rounded-xl bg-white/[0.04] border border-white/[0.08] hover:bg-white/[0.06] transition-colors text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
          >
            <span className="flex flex-col">
              <span className="text-sm font-semibold text-white">Message sounds</span>
              <span className="text-[0.7rem] text-[#6B7280]">
                Play a short sound when a new message arrives
              </span>
            </span>
            <span
              className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
                messageSoundsEnabled ? "bg-emerald-500" : "bg-white/[0.12]"
              }`}
            >
              <span
                className={`absolute top-1 w-5 h-5 rounded-full bg-white transition-transform ${
                  messageSoundsEnabled ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </span>
          </button>
        </section>

        {/* ── Privacy ───────────────────────────────────────────────────── */}
        <section className="flex flex-col gap-4">
          <div>
            <h2 className="text-white font-semibold text-base">Privacy</h2>
            <p className="text-[#6B7280] text-xs mt-0.5">
              Control what your friends can see
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={appearOffline}
            aria-label="Appear offline"
            disabled={appearOfflineLoading || appearOfflineSaving}
            onClick={handleToggleAppearOffline}
            className="flex min-h-[56px] w-full items-center justify-between gap-3 px-4 py-3 rounded-xl bg-white/[0.04] border border-white/[0.08] hover:bg-white/[0.06] transition-colors text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 disabled:opacity-50 disabled:cursor-wait"
          >
            <span className="flex flex-col">
              <span className="text-sm font-semibold text-white">
                Appear offline
              </span>
              <span className="text-[0.7rem] text-[#6B7280]">
                Hide your online status from friends and pause "friend is
                online" alerts about you.
              </span>
            </span>
            <span
              className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
                appearOffline ? "bg-emerald-500" : "bg-white/[0.12]"
              }`}
            >
              <span
                className={`absolute top-1 w-5 h-5 rounded-full bg-white transition-transform ${
                  appearOffline ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={friendOnlineNotifications}
            aria-label="Friend online notifications"
            disabled={friendOnlineLoading || friendOnlineSaving}
            onClick={handleToggleFriendOnlineNotifications}
            className="flex min-h-[56px] w-full items-center justify-between gap-3 px-4 py-3 rounded-xl bg-white/[0.04] border border-white/[0.08] hover:bg-white/[0.06] transition-colors text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 disabled:opacity-50 disabled:cursor-wait"
          >
            <span className="flex flex-col">
              <span className="text-sm font-semibold text-white">
                Friend online notifications
              </span>
              <span className="text-[0.7rem] text-[#6B7280]">
                Get a notification when a friend comes online. You can also
                turn this off for individual friends.
              </span>
            </span>
            <span
              className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
                friendOnlineNotifications
                  ? "bg-emerald-500"
                  : "bg-white/[0.12]"
              }`}
            >
              <span
                className={`absolute top-1 w-5 h-5 rounded-full bg-white transition-transform ${
                  friendOnlineNotifications
                    ? "translate-x-6"
                    : "translate-x-1"
                }`}
              />
            </span>
          </button>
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

      <Toast message={toast.message} type={toast.type} />
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link href="https://fonts.googleapis.com/css2?family=Sora:wght@400;500;600;700&display=swap" rel="stylesheet" />
    </div>
  );
}
