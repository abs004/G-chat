import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronLeft } from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";
import {
  areAvatarOptionsEqual,
  normalizeAvatarOptions,
} from "../constants/avatarOptions.js";
import AvatarCreator from "../components/avatar/AvatarCreator.jsx";
import PageToast from "../components/settings/PageToast.jsx";

/**
 * Profile page: nickname editing and avatar customization only.
 * Behavior, validation and API calls are the same as the previous combined
 * Settings page; only the page/location changed.
 */
export default function Profile() {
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

  const isAvatarDirty =
    draftSeed !== avatarSeed ||
    !areAvatarOptionsEqual(draftOptions, avatarOptions);

  // ── Nickname state ───────────────────────────────────────────────────────────
  const [nicknameInput, setNicknameInput] = useState(savedNickname || "");
  const [nicknameError, setNicknameError] = useState("");
  const [isSavingNickname, setIsSavingNickname] = useState(false);

  const validateNicknameLocal = (val) => {
    if (!val || val.trim().length === 0) return "Nickname is required";
    if (val.trim().length < 3) return "At least 3 characters";
    if (val.trim().length > 20) return "Max 20 characters";
    if (!/^[a-zA-Z0-9_]+$/.test(val.trim()))
      return "Only letters, numbers and underscores";
    return null;
  };

  const nicknameValidationError = validateNicknameLocal(nicknameInput);
  const isNicknameSaveDisabled =
    isSavingNickname ||
    Boolean(nicknameValidationError) ||
    nicknameInput.trim() === (savedNickname || "");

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
    if (localError) {
      setNicknameError(localError);
      return;
    }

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
        body: JSON.stringify({
          avatarSeed: draftSeed,
          avatarOptions: draftOptions,
        }),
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

  return (
    <div
      className="min-h-[100dvh] bg-[#0D0F12] text-white flex flex-col"
      style={{ fontFamily: "'Sora', sans-serif" }}
    >
      {/* Header */}
      <header className="sticky top-0 z-20 bg-[#0D0F12]/95 backdrop-blur border-b border-white/[0.06] px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 shrink-0">
        <div className="max-w-2xl lg:max-w-4xl mx-auto flex items-center gap-2">
          <button
            onClick={() => navigate("/chat-landing")}
            aria-label="Back to home"
            className="flex items-center justify-center p-3 -ml-3 rounded-xl text-[#9CA3AF] hover:text-white hover:bg-white/[0.05] transition-colors cursor-pointer bg-transparent border-none"
          >
            <ChevronLeft size={20} />
          </button>
          <div className="flex-1 min-w-0">
            <h1 className="text-white font-semibold text-lg tracking-tight">
              Profile
            </h1>
            <p className="text-[#6B7280] text-xs mt-0.5">
              Edit your nickname and avatar
            </p>
          </div>
        </div>
      </header>

      {/* Content */}
      {/* Below lg this stays at the Friends/Settings 2xl width (mobile and
          tablet layout unchanged). From lg up it widens so AvatarCreator's
          340px preview + customize panel fit side by side. */}
      <main className="flex-1 max-w-2xl lg:max-w-4xl w-full mx-auto px-4 py-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] flex flex-col gap-8 md:gap-10">
        {/* ── Nickname section ───────────────────────────────────────────── */}
        <section className="flex w-full max-w-2xl flex-col gap-4">
          <div>
            <h2 className="text-white font-semibold text-base">Your Nickname</h2>
            <p className="text-[#6B7280] text-xs mt-0.5">
              This is what your chat partner will see
            </p>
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
            <span
              className={`absolute right-4 top-1/2 -translate-y-1/2 text-xs tabular-nums
              ${nicknameInput.length >= 20 ? "text-red-400" : "text-[#6B7280]"}`}
            >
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
                <svg
                  className="animate-spin w-5 h-5"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  />
                </svg>
                Saving...
              </>
            ) : (
              "Save Nickname"
            )}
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
                    <svg
                      className="animate-spin w-4 h-4"
                      fill="none"
                      viewBox="0 0 24 24"
                    >
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                      />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                      />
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
          <p className="text-[11px] leading-relaxed text-[#6B7280]">
            Avatars: 'Adventurer' by Lisa Wischofsky, licensed under{" "}
            <a
              href="https://creativecommons.org/licenses/by/4.0/"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-[#9CA3AF]"
            >
              CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)
            </a>
            {", rendered with "}
            <a
              href="https://www.dicebear.com"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-[#9CA3AF]"
            >
              DiceBear (https://www.dicebear.com)
            </a>
          </p>
        </section>
      </main>

      <PageToast message={toast.message} type={toast.type} />
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link
        href="https://fonts.googleapis.com/css2?family=Sora:wght@400;500;600;700&display=swap"
        rel="stylesheet"
      />
    </div>
  );
}
