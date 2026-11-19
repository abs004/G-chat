import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import AvatarCreator from "../components/avatar/AvatarCreator.jsx";
import {
  areAvatarOptionsEqual,
  normalizeAvatarOptions,
} from "../constants/avatarOptions.js";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";

const generateRandomSeed = () => {
  return Math.random().toString(36).substring(2, 10);
};

/** Client-side nickname validation — mirrors the backend rules for instant UX feedback. */
const validateNicknameLocal = (value) => {
  if (!value || value.trim().length === 0) return "Nickname is required";
  if (value.trim().length < 3) return "At least 3 characters";
  if (value.trim().length > 20) return "Max 20 characters";
  if (!/^[a-zA-Z0-9_]+$/.test(value.trim())) return "Only letters, numbers and underscores";
  return null; // valid
};

export default function AvatarSetup() {
  const {
    avatarSeed,
    avatarOptions,
    updateAvatarSeed,
    updateAvatarOptions,
    updateNickname,
    nickname: savedNickname,
    authenticatedFetch,
  } = useAuth();
  const navigate = useNavigate();

  // Initialize preview with the current seed or a random one if default.
  const [draftSeed, setDraftSeed] = useState(() =>
    avatarSeed && avatarSeed !== "default" ? avatarSeed : generateRandomSeed()
  );
  const [draftOptions, setDraftOptions] = useState(() =>
    normalizeAvatarOptions(avatarOptions)
  );

  // Initialize with existing nickname so returning users see their current value
  const [nickname, setNickname] = useState(() => savedNickname || "");
  const [nicknameError, setNicknameError] = useState("");
  const [nicknameNeedsChange] = useState(
    () => sessionStorage.getItem("nicknameNeedsChange") === "true"
  );

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const nicknameValidationError = validateNicknameLocal(nickname);
  const isSaveDisabled = loading || Boolean(nicknameValidationError);
  const isAvatarDirty =
    draftSeed !== avatarSeed || !areAvatarOptionsEqual(draftOptions, avatarOptions);

  const handleNicknameChange = (e) => {
    const val = e.target.value;
    setNickname(val);
    // Validate on every keystroke so the error clears as soon as the user fixes it
    const err = validateNicknameLocal(val);
    setNicknameError(err || "");
  };

  /** Restores the last saved avatar (seed + options). */
  const handleResetAvatar = () => {
    setDraftSeed(avatarSeed && avatarSeed !== "default" ? avatarSeed : "default");
    setDraftOptions(normalizeAvatarOptions(avatarOptions));
  };

  const handleSaveAndContinue = async () => {
    // Final client-side check before hitting the network
    const localError = validateNicknameLocal(nickname);
    if (localError) {
      setNicknameError(localError);
      return;
    }

    if (loading) return;
    setLoading(true);
    setError("");

    try {
      // ── 1. Save avatar ────────────────────────────────────────────────────
      const avatarRes = await authenticatedFetch(`${API_BASE_URL}/avatar`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ avatarSeed: draftSeed, avatarOptions: draftOptions }),
      });
      const avatarData = await avatarRes.json();
      if (!avatarRes.ok) throw new Error(avatarData.message || "Failed to update avatar");
      updateAvatarSeed(avatarData.avatarSeed ?? draftSeed);
      updateAvatarOptions(avatarData.avatarOptions ?? draftOptions);

      // ── 2. Save nickname ──────────────────────────────────────────────────
      const nickRes = await authenticatedFetch(`${API_BASE_URL}/nickname`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ nickname: nickname.trim() }),
      });
      const nickData = await nickRes.json();
      if (!nickRes.ok) {
        // Surface the server's message (e.g. profanity or taken)
        setNicknameError(nickData.message || "Nickname unavailable");
        return;
      }
      updateNickname(nickData.nickname);
      sessionStorage.removeItem("nicknameNeedsChange");

      navigate("/chat-landing");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="min-h-screen bg-[#0D0F12] flex items-start justify-center p-4 py-8"
      style={{ fontFamily: "'Sora', sans-serif" }}
    >
      <div className="w-full max-w-[980px] my-auto bg-[#111418] border border-white/[0.08] rounded-3xl p-5 sm:p-8 shadow-2xl">

        <header className="text-center mb-7">
          <h1 className="text-2xl font-bold text-white mb-2">Set up your profile</h1>
          <p className="text-[#9CA3AF] text-sm max-w-lg mx-auto leading-relaxed">
            Pick a nickname and build your character. Your chat partner will see both.
          </p>
        </header>

        {nicknameNeedsChange && (
          <div className="w-full mb-6 p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-300 text-sm">
            Your previous nickname is no longer allowed. Please choose a new one.
          </div>
        )}

        {error && (
          <div className="w-full mb-6 p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
            {error}
          </div>
        )}

        {/* ── Nickname input ─────────────────────────────────────────────── */}
        <div className="w-full max-w-xl mx-auto mb-7 text-left">
          <label className="block text-xs font-semibold text-[#9CA3AF] mb-1.5 uppercase tracking-wide">
            Choose a nickname
          </label>
          <p className="text-[#6B7280] text-xs mb-3 leading-relaxed">
            This is what your chat partner will see
          </p>
          <div className="relative">
            <input
              id="nickname-input"
              type="text"
              maxLength={20}
              placeholder="e.g. BlueTiger"
              value={nickname}
              onChange={handleNicknameChange}
              disabled={loading}
              className={`w-full px-4 py-3 text-sm text-white bg-white/[0.04] border rounded-xl outline-none transition-all duration-150 placeholder-[#4B5563] pr-14
                ${
                  nicknameError
                    ? "border-red-500/50 focus:border-red-400 focus:ring-2 focus:ring-red-500/20"
                    : "border-white/[0.08] focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                }
                disabled:opacity-50`}
            />
            {/* Character counter */}
            <span className={`absolute right-4 top-1/2 -translate-y-1/2 text-xs tabular-nums
              ${nickname.length >= 20 ? "text-red-400" : "text-[#6B7280]"}`}>
              {nickname.length}/20
            </span>
          </div>
          {nicknameError && (
            <p className="mt-1.5 text-xs text-red-400">{nicknameError}</p>
          )}
        </div>

        {/* ── Character creator ──────────────────────────────────────────── */}
        <div className="mb-3 text-left">
          <label className="block text-xs font-semibold text-[#9CA3AF] mb-1.5 uppercase tracking-wide">
            Build your avatar
          </label>
        </div>

        <AvatarCreator
          seed={draftSeed}
          options={draftOptions}
          onChange={setDraftOptions}
          onReset={handleResetAvatar}
          disabled={loading}
          isDirty={isAvatarDirty}
          stickyTop="max(0.75rem, env(safe-area-inset-top))"
          saveButton={
            <button
              type="button"
              onClick={handleSaveAndContinue}
              disabled={isSaveDisabled}
              aria-busy={loading}
              className="min-h-11 w-full sm:w-auto bg-emerald-500 text-white rounded-xl px-5 py-2.5 text-sm font-semibold hover:bg-emerald-600 transition-colors active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed shadow-[0_4px_14px_rgba(16,185,129,0.35)] hover:shadow-[0_6px_20px_rgba(16,185,129,0.45)] flex items-center justify-center gap-2"
            >
              {loading && (
                <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
              )}
              {loading ? "Saving..." : "Save & Continue"}
            </button>
          }
        />

      </div>
    </div>
  );
}
