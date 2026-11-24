import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import { getAvatarUrl } from "../utils/avatarUtils.js";
import { Menu, X, User, Users, LayoutDashboard, LogOut, MessageSquare, Bell, BellOff, Check, Download, ChevronDown, SlidersHorizontal } from "lucide-react";
import { getToken } from "../utils/token.js";
import { API_BASE_URL } from "../constants/config.js";
import { usePeopleOnline } from "../hooks/usePeopleOnline.js";
import useFriends from "../hooks/useFriends.js";
import usePushNotifications from "../hooks/usePushNotifications.js";
import useRsvpStatus from "../hooks/useRsvpStatus.js";
import useInstallPrompt from "../hooks/useInstallPrompt.js";
import InstallBanner from "../components/install/InstallBanner.jsx";
import InstallInstructionsSheet from "../components/install/InstallInstructionsSheet.jsx";
import StandaloneNotifyNotice from "../components/install/StandaloneNotifyNotice.jsx";
import {
  MessageSoundToggle,
  PrivacyToggles,
} from "../components/settings/PreferenceControls.jsx";

function AmbientDots() {

  const dots = [
    { cx: "8%", cy: "15%", r: 3, delay: 0, dur: 5 },
    { cx: "88%", cy: "12%", r: 2, delay: 1.5, dur: 4.5 },
    { cx: "20%", cy: "60%", r: 4, delay: 0.8, dur: 6 },
    { cx: "70%", cy: "75%", r: 2.5, delay: 2, dur: 5 },
    { cx: "92%", cy: "45%", r: 3, delay: 0.3, dur: 5.5 },
    { cx: "50%", cy: "88%", r: 2, delay: 1.2, dur: 4 },
    { cx: "5%", cy: "80%", r: 3.5, delay: 2.5, dur: 6 },
    { cx: "78%", cy: "28%", r: 2, delay: 0.6, dur: 5 },
    { cx: "35%", cy: "8%", r: 2.5, delay: 1.8, dur: 4.5 },
    { cx: "60%", cy: "50%", r: 3, delay: 0.4, dur: 5.5 },
    { cx: "15%", cy: "40%", r: 2, delay: 2.2, dur: 4 },
    { cx: "45%", cy: "30%", r: 2, delay: 1, dur: 6.5 },
    { cx: "82%", cy: "62%", r: 3, delay: 0.9, dur: 5 },
    { cx: "28%", cy: "82%", r: 2.5, delay: 1.6, dur: 4.5 },
  ];

  const lines = [
    ["8%", "15%", "20%", "60%"],
    ["20%", "60%", "50%", "88%"],
    ["88%", "12%", "78%", "28%"],
    ["78%", "28%", "92%", "45%"],
    ["70%", "75%", "82%", "62%"],
    ["35%", "8%", "45%", "30%"],
    ["60%", "50%", "70%", "75%"],
  ];

  return (
    <svg className="absolute inset-0 w-full h-full pointer-events-none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id="dotGradL" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#10B981" stopOpacity="0.8" />
          <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
        </radialGradient>
      </defs>
      {lines.map(([x1, y1, x2, y2], i) => (
        <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#10B981" strokeWidth="0.6" strokeOpacity="0.1" />
      ))}
      {dots.map((d, i) => (
        <circle key={i} cx={d.cx} cy={d.cy} r={d.r} fill="url(#dotGradL)">
          <animate attributeName="opacity" values="0.15;0.8;0.15" dur={`${d.dur}s`} begin={`${d.delay}s`} repeatCount="indefinite" />
          <animate attributeName="r" values={`${d.r};${d.r * 2};${d.r}`} dur={`${d.dur}s`} begin={`${d.delay}s`} repeatCount="indefinite" />
        </circle>
      ))}
    </svg>
  );
}

const FEATURES = [
  {
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-3 3-3-3z" />
      </svg>
    ),
    title: "Anonymous by default",
    desc: "No usernames shown. Just two people talking.",
  },
  {
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
      </svg>
    ),
    title: "Campus-only",
    desc: "Only verified students from your college can join.",
  },
  {
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M13 10V3L4 14h7v7l9-11h-7z" />
      </svg>
    ),
    title: "Instant match",
    desc: "Get paired with a random student in seconds.",
  },
];

// ── Feedback Modal ────────────────────────────────────────────────────────────

function FeedbackModal({ authenticatedFetch, onClose }) {
  const [comment, setComment] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  const handleSubmit = async () => {
    if (!comment.trim() || loading) return;
    setLoading(true); setError("");
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/feedback`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ comment: comment.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to send feedback");
      setSuccess(true);
      setTimeout(() => { setSuccess(false); onClose(); }, 2000);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="bg-[#111418] border border-white/[0.08] rounded-2xl p-6 max-w-sm w-full mx-4 flex flex-col gap-4 shadow-2xl" style={{ fontFamily: "'Sora', sans-serif" }}>
        <div className="flex items-center justify-between">
          <div>
            <p className="text-white font-semibold text-sm">Share your feedback</p>
            <p className="text-[#6B7280] text-xs mt-0.5">Help us improve G-Chat</p>
          </div>
          <button
            onClick={onClose}
            className="text-[#6B7280] hover:text-white p-1.5 rounded-lg hover:bg-white/[0.05] border-none bg-transparent cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {success ? (
          <div className="flex flex-col items-center gap-3 py-6">
            <div className="w-12 h-12 rounded-full bg-emerald-500/10 flex items-center justify-center">
              <svg className="w-6 h-6 text-emerald-400" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <p className="text-white font-semibold text-sm">Thank you for your feedback!</p>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <textarea
                rows={4}
                maxLength={1000}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Tell us what you think..."
                className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-4 py-3 text-sm text-white placeholder-[#4B5563] resize-none outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/30 transition-all"
              />
              <span className="text-[#4B5563] text-[0.65rem] text-right">{comment.length}/1000</span>
            </div>

            {error && <p className="text-red-400 text-xs">{error}</p>}

            <button
              onClick={handleSubmit}
              disabled={!comment.trim() || loading}
              className="flex items-center justify-center gap-2 w-full bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-sm py-2.5 rounded-xl transition-all border-none cursor-pointer shadow-[0_4px_14px_rgba(16,185,129,0.25)]"
            >
              {loading ? (
                <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
              ) : null}
              {loading ? "Sending..." : "Send Feedback"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ── Notification Modal ────────────────────────────────────────────────────────

const Spinner = () => (
  <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
  </svg>
);

const formatPausedUntil = (value) => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
};

function NotificationModal({
  permission,
  supported,
  enabling,
  subscribed,
  syncing,
  syncFailed,
  pauseStatus,
  loading,
  error,
  pendingAction,
  rsvpHint = false,
  onEnable,
  onPause,
  onResume,
  onRetrySync,
  onClose,
}) {
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKeyDown);

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  const paused = pauseStatus?.paused === true;
  const pausedUntilLabel =
    !pauseStatus?.pausedForever && pauseStatus?.pausedUntil
      ? formatPausedUntil(pauseStatus.pausedUntil)
      : null;
  const pausedMessage = pausedUntilLabel
    ? `Notifications paused until ${pausedUntilLabel}`
    : "Notifications paused until you resume";

  const pauseButtons = [
    { duration: "1d", label: "Pause for 1 day", pendingLabel: "Pausing…" },
    { duration: "7d", label: "Pause for 1 week", pendingLabel: "Pausing…" },
    {
      duration: "forever",
      label: "Pause until I resume",
      pendingLabel: "Pausing…",
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm px-4 py-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="notification-modal-title"
        aria-describedby="notification-modal-description"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm max-h-[calc(100dvh-3rem)] overflow-y-auto bg-[#111418]/95 border border-white/[0.08] rounded-2xl p-5 sm:p-6 shadow-2xl backdrop-blur-xl flex flex-col gap-5"
        style={{ fontFamily: "'Sora', sans-serif" }}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="w-11 h-11 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center shrink-0">
            {paused ? <BellOff size={20} /> : <Bell size={20} />}
          </div>
          <button
            onClick={onClose}
            aria-label="Close notification settings"
            className="w-11 h-11 flex items-center justify-center text-[#6B7280] hover:text-white rounded-lg hover:bg-white/[0.05] border-none bg-transparent cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-col gap-2">
          <h2 id="notification-modal-title" className="text-white font-semibold text-lg tracking-tight">
            Stay in the loop
          </h2>
          <p id="notification-modal-description" className="text-[#6B7280] text-xs leading-relaxed">
            Get notified when someone is waiting to chat with you, even when G-Chat isn't open.
          </p>
        </div>

        {rsvpHint && (
          <p className="text-xs text-emerald-400/90 leading-relaxed rounded-xl bg-emerald-500/[0.07] border border-emerald-500/20 px-3.5 py-3">
            Your RSVP is saved. Notifications are how we'll remind you 10 minutes
            before 8 PM.
          </p>
        )}

        {!supported ? (
          <div className="flex items-start gap-3 rounded-xl bg-white/[0.03] border border-white/[0.07] p-3.5">
            <BellOff size={16} className="text-[#9CA3AF] shrink-0 mt-0.5" />
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium text-white">Not supported in this browser</p>
              <p className="text-xs text-[#6B7280] leading-relaxed">
                Push notifications aren't available here. Try the latest version of Chrome, Firefox, Edge, or Safari.
              </p>
            </div>
          </div>
        ) : permission === "granted" ? (
          syncing || (!subscribed && !syncFailed) ? (
            <div className="flex items-start gap-3 rounded-xl bg-white/[0.03] border border-white/[0.07] p-3.5">
              <div className="w-5 h-5 flex items-center justify-center shrink-0 mt-0.5 text-emerald-400">
                <Spinner />
              </div>
              <div className="flex flex-col gap-1">
                <p className="text-sm font-semibold text-white">Finishing setup…</p>
                <p className="text-xs text-[#6B7280] leading-relaxed">
                  Saving this browser for push notifications.
                </p>
              </div>
            </div>
          ) : syncFailed ? (
            <>
              <div className="flex items-start gap-3 rounded-xl bg-white/[0.03] border border-white/[0.07] p-3.5">
                <BellOff size={16} className="text-[#9CA3AF] shrink-0 mt-0.5" />
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-semibold text-white">
                    Couldn't finish enabling notifications
                  </p>
                  <p className="text-xs text-[#6B7280] leading-relaxed">
                    Your browser is allowed, but G-Chat couldn't save this device for push notifications.
                  </p>
                </div>
              </div>
              <button
                onClick={onRetrySync}
                disabled={syncing}
                className="flex items-center justify-center gap-2 w-full min-h-[44px] bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm px-3 rounded-xl transition-all border-none cursor-pointer shadow-[0_4px_14px_rgba(16,185,129,0.25)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
              >
                {syncing ? <Spinner /> : null}
                Retry
              </button>
            </>
          ) : (
            <>
              <div
                className={`flex items-start gap-3 rounded-xl border p-3.5 ${
                  paused
                    ? "bg-white/[0.03] border-white/[0.07]"
                    : "bg-emerald-500/[0.07] border-emerald-500/20"
                }`}
              >
                <div
                  className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
                    paused
                      ? "bg-white/[0.06] text-[#9CA3AF]"
                      : "bg-emerald-500/15 text-emerald-400"
                  }`}
                >
                  {paused ? <BellOff size={13} /> : <Check size={13} strokeWidth={3} />}
                </div>
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-semibold text-white">
                    {paused ? pausedMessage : "Notifications are on"}
                  </p>
                  <p className="text-xs text-[#6B7280] leading-relaxed">
                    {paused
                      ? "You won't receive push notifications until you resume."
                      : "G-Chat will let you know when someone is waiting to chat, even when this tab isn't open."}
                  </p>
                </div>
              </div>

              {paused ? (
                <button
                  onClick={onResume}
                  disabled={loading}
                  className="flex items-center justify-center gap-2 w-full min-h-[44px] bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm px-3 rounded-xl transition-all border-none cursor-pointer shadow-[0_4px_14px_rgba(16,185,129,0.25)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
                >
                  {pendingAction === "resume" ? <Spinner /> : null}
                  {pendingAction === "resume" ? "Resuming…" : "Resume notifications"}
                </button>
              ) : (
                <div className="flex flex-col gap-2">
                  {pauseButtons.map((button) => (
                    <button
                      key={button.duration}
                      onClick={() => onPause(button.duration)}
                      disabled={loading}
                      className="flex items-center justify-center gap-2 w-full min-h-[44px] bg-white/[0.05] hover:bg-white/[0.09] disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm px-3 rounded-xl transition-colors border border-white/[0.08] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
                    >
                      {pendingAction === button.duration ? <Spinner /> : null}
                      {pendingAction === button.duration ? button.pendingLabel : button.label}
                    </button>
                  ))}
                </div>
              )}

              {error && (
                <p role="alert" className="text-red-400 text-xs leading-relaxed">
                  {error}
                </p>
              )}
            </>
          )
        ) : permission === "denied" ? (
          <>
            <div className="flex items-start gap-3 rounded-xl bg-white/[0.03] border border-white/[0.07] p-3.5">
              <BellOff size={16} className="text-[#9CA3AF] shrink-0 mt-0.5" />
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium text-white">Notifications are blocked</p>
                <p className="text-xs text-[#6B7280] leading-relaxed">
                  To enable notifications, open this site's permissions in your browser settings and allow notifications.
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="w-full min-h-[44px] bg-white/[0.05] hover:bg-white/[0.09] text-white font-semibold text-sm rounded-xl transition-colors border border-white/[0.08] cursor-pointer"
            >
              Close
            </button>
          </>
        ) : (
          <>
            <button
              onClick={onEnable}
              disabled={enabling}
              className="flex items-center justify-center gap-2 w-full min-h-[44px] bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 disabled:cursor-wait text-white font-semibold text-sm py-2.5 rounded-xl transition-all border-none cursor-pointer shadow-[0_4px_14px_rgba(16,185,129,0.25)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
            >
              {enabling ? <Spinner /> : null}
              {enabling ? "Enabling..." : "Enable notifications"}
            </button>
            <p className="text-[#4B5563] text-[0.65rem] text-center leading-relaxed -mt-2">
              You can change this anytime in your browser settings.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

// ── Nightly RSVP status ───────────────────────────────────────────────────────

/**
 * One RSVP panel driven by the real counts:
 *   - online main display, kept behind the 5/3 hysteresis
 *   - RSVP-first lines when fewer than 5 others are online
 *   - after the session: next meetup tomorrow
 *
 * The countdown and RSVP/"You're in" control stay in place. During the session
 * the peak-hour heading sits above the same lines. The parent reserves a fixed
 * height, so switching states never moves the main CTA.
 */
function SessionStatusPanel({
  showOnline,
  othersOnline,
  phase,
  isAfterWindow,
  rsvpCount,
  countdownLabel,
  iRsvped,
  pending,
  error,
  loading,
  onRsvp,
  onCancel,
}) {
  if (phase === "unknown") {
    // Never invent a number. A quiet placeholder keeps the height stable while
    // the first request is in flight.
    if (loading || !error) {
      return (
        <div
          className="h-5 w-44 rounded-full bg-white/[0.04] animate-pulse"
          aria-hidden="true"
        />
      );
    }
    return (
      <p className="text-[#4B5563] text-xs">Couldn't load tonight's RSVP.</p>
    );
  }

  // After 10 PM the API already points at tomorrow's session, so the
  // "next meetup" copy replaces the tonight lines.
  const showTonight = !isAfterWindow;
  const showCountdown =
    showTonight && phase === "before" && Boolean(countdownLabel);

  let mainLine;
  let secondaryLine = "";

  if (!showTonight) {
    mainLine = "Next meetup tomorrow 8 PM";
  } else if (showOnline) {
    // Existing online main display, kept behind the 5/3 hysteresis.
    mainLine = (
      <span className="inline-flex items-center gap-2">
        <span className="relative flex h-2 w-2">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60" />
          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
        </span>
        <span className="text-[#6B7280] text-sm">
          {othersOnline === null ? (
            <span className="opacity-50">…</span>
          ) : (
            <>
              <span className="text-emerald-400 font-medium">
                {othersOnline}
              </span>{" "}
              {othersOnline === 1 ? "person" : "people"} online
            </>
          )}
        </span>
      </span>
    );
    if (rsvpCount >= 1) {
      secondaryLine = `${rsvpCount} joining tonight at 8 PM`;
    }
  } else if (rsvpCount >= 2) {
    mainLine = `${rsvpCount} joining tonight at 8 PM`;
    if (othersOnline !== null && othersOnline >= 2) {
      secondaryLine = `${othersOnline} online now`;
    }
  } else if (rsvpCount === 1) {
    mainLine = "1 student is in for tonight. Be the second.";
  } else {
    mainLine = "Be the first to join tonight at 8 PM";
  }

  return (
    <>
      {phase === "live" && (
        <p
          role="status"
          className="text-[#9CA3AF] text-sm leading-relaxed max-w-xs"
        >
          Peak hour is on. Start chatting.
        </p>
      )}

      <div className="flex flex-col items-center gap-1">
        <p className="text-[#9CA3AF] text-sm">{mainLine}</p>
        {secondaryLine && (
          <p className="text-[#6B7280] text-xs">{secondaryLine}</p>
        )}
        {showCountdown && (
          <p className="text-[#4B5563] text-xs tabular-nums" aria-live="off">
            Starts in {countdownLabel}
          </p>
        )}
      </div>

      {phase !== "live" &&
        (iRsvped ? (
          <div className="flex items-center gap-1.5">
            <span
              role="status"
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 text-sm font-semibold"
            >
              <Check size={16} strokeWidth={3} aria-hidden="true" />
              You're in
            </span>
            <button
              type="button"
              onClick={onCancel}
              disabled={pending}
              aria-label="Cancel your RSVP for the 8 PM session"
              className="min-h-[44px] px-3 text-xs font-medium text-[#6B7280] hover:text-white disabled:opacity-50 bg-transparent border-none cursor-pointer rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
            >
              {pending ? "Cancelling…" : "Cancel"}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onRsvp}
            disabled={pending}
            aria-label="I'll be there at 8 PM. Get a reminder 10 minutes before."
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/15 hover:border-emerald-500/50 disabled:opacity-60 disabled:cursor-not-allowed text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
          >
            {pending ? <Spinner /> : null}
            {pending ? "Saving…" : "I'll be there"}
          </button>
        ))}

      {error && (
        <p
          role="alert"
          className="text-red-400 text-xs leading-relaxed max-w-xs text-center"
        >
          {error}
        </p>
      )}
    </>
  );
}

export default function ChatLanding() {
  const navigate = useNavigate();
  const { logout, isAdmin, avatarSeed, avatarOptions, nickname, authenticatedFetch, token } = useAuth();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsExpanded, setSettingsExpanded] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState({
    message: "",
    type: "",
  });
  const settingsNoticeTimer = useRef(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [installSheetOpen, setInstallSheetOpen] = useState(false);
  const [enablingNotifications, setEnablingNotifications] = useState(false);
  const [pauseAction, setPauseAction] = useState(null);
  const {
    menuVisible: installMenuVisible,
    mode: installMode,
    promptInstall,
  } = useInstallPrompt();
  const peopleOnline = usePeopleOnline();
  // The public count includes this viewer (the landing page is authenticated
  // and the socket only counts authenticated connections), so subtract them.
  const othersOnline =
    peopleOnline === null ? null : Math.max(0, peopleOnline - (token ? 1 : 0));
  const { friends } = useFriends();
  const onlineFriends = friends.filter((friend) => friend.online).length;
  const [rsvpHint, setRsvpHint] = useState(false);
  // Hysteresis: show the live count at >= 5, hide it only at <= 3, so a count
  // hovering around the threshold cannot flicker between panels.
  const [showOnlineIndicator, setShowOnlineIndicator] = useState(false);
  const {
    status: rsvpStatus,
    loading: rsvpLoading,
    error: rsvpError,
    pending: rsvpPending,
    phase: rsvpPhase,
    isAfterWindow,
    countdownLabel,
    rsvp,
    cancel: cancelRsvp,
  } = useRsvpStatus();
  const {
    permission,
    isSubscribed,
    pauseStatus,
    loading: pushLoading,
    error: pushError,
    syncing,
    syncFailed,
    requestPermission,
    refreshStatus,
    syncIfNeeded,
    retrySync,
    pause,
    resume,
  } = usePushNotifications(authenticatedFetch, {
    authenticated: Boolean(token),
    hasNickname: Boolean(nickname),
  });

  const notificationsSupported =
    typeof window !== "undefined" &&
    "Notification" in window &&
    "serviceWorker" in navigator &&
    "PushManager" in window;

  const notificationsPaused = pauseStatus?.paused === true;

  const notifySettings = useCallback((message, type = "success") => {
    if (!message) return;
    if (settingsNoticeTimer.current) clearTimeout(settingsNoticeTimer.current);
    setSettingsNotice({ message, type });
    settingsNoticeTimer.current = setTimeout(() => {
      setSettingsNotice({ message: "", type: "" });
    }, 3000);
  }, []);

  useEffect(
    () => () => {
      if (settingsNoticeTimer.current) clearTimeout(settingsNoticeTimer.current);
    },
    []
  );

  useEffect(() => {
    if (othersOnline === null) return;
    if (othersOnline >= 5) setShowOnlineIndicator(true);
    else if (othersOnline <= 3) setShowOnlineIndicator(false);
  }, [othersOnline]);

  // Load the server-side pause state on page load so the bell can show
  // BellOff without opening the modal. Refresh again every time it opens.
  useEffect(() => {
    if (token) refreshStatus();
  }, [token, refreshStatus]);

  useEffect(() => {
    if (notificationOpen && token) {
      refreshStatus();
      syncIfNeeded();
    }
  }, [notificationOpen, token, refreshStatus, syncIfNeeded]);

  const closeNotificationModal = useCallback(() => {
    setNotificationOpen(false);
    setRsvpHint(false);
  }, []);

  /**
   * Saves the RSVP first, then (only for users who have not enabled push)
   * opens the existing bell modal with an explanation. The RSVP is never
   * blocked on the permission prompt.
   */
  const handleRsvp = async () => {
    const saved = await rsvp();
    if (!saved) return;

    if (notificationsSupported && permission !== "granted") {
      setRsvpHint(true);
      setNotificationOpen(true);
    }
  };

  const handleEnableNotifications = async () => {
    if (enablingNotifications) return;
    setEnablingNotifications(true);
    try {
      await requestPermission();
    } finally {
      setEnablingNotifications(false);
    }
  };

  const handlePause = async (duration) => {
    if (pushLoading) return;
    setPauseAction(duration);
    try {
      await pause(duration);
    } finally {
      setPauseAction(null);
    }
  };

  const handleResume = async () => {
    if (pushLoading) return;
    setPauseAction("resume");
    try {
      await resume();
    } finally {
      setPauseAction(null);
    }
  };

  const handleLogout = () => {
    logout();
    navigate("/login", { replace: true });
  };

  const handleInstallMenu = async () => {
    setDrawerOpen(false);
    if (installMode === "ios") {
      setInstallSheetOpen(true);
      return;
    }
    await promptInstall();
  };

  // Display the user's chosen nickname (single source of truth: AuthContext).
  // Never derive a name from the email. Fall back to a neutral label only when
  // the nickname is not yet available, so we never render undefined/null.
  const displayName = nickname || "Student";

  return (
    <div
      className="min-h-screen bg-[#0D0F12] text-white relative overflow-hidden"
      style={{ fontFamily: "'Sora', sans-serif" }}
    >
      <AmbientDots />

      <header className="relative z-10 flex items-center justify-between px-8 py-5 border-b border-white/5">
        <div className="relative z-10">
          <div className="flex items-center gap-0 mb-3">
            <img src="/logo.png" alt="G-Chat" className="h-14 w-auto -mr-3" />
            <div className="flex flex-col">
              <span className="text-white font-semibold text-lg tracking-tight leading-tight" style={{ fontFamily: "'Sora', sans-serif" }}>
                G-Chat
              </span>
              <span className="text-[#6B7280] text-xs font-normal tracking-normal" style={{ fontFamily: "'Sora', sans-serif" }}>
                GEC Chat
              </span>
            </div>
          </div>
        </div>

        {/* Notification bell + Hamburger Menu */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => navigate("/friends")}
            aria-label={`Friends, ${onlineFriends} online`}
            className="hidden md:flex items-center gap-2 min-h-[44px] px-3 mr-1 rounded-lg text-[#9CA3AF] hover:text-white bg-transparent border-none cursor-pointer transition-colors hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
          >
            <Users size={18} />
            <span className="text-sm font-medium">Friends</span>
            <span className="min-w-5 h-5 px-1.5 rounded-full bg-emerald-500/15 text-emerald-400 text-[0.65rem] font-semibold flex items-center justify-center">
              {onlineFriends}
            </span>
          </button>

          <button
            onClick={() => {
              setRsvpHint(false);
              setNotificationOpen(true);
            }}
            aria-label={
              notificationsPaused
                ? "Notification settings (paused)"
                : "Notification settings"
            }
            className="relative flex items-center justify-center p-2 rounded-lg text-white bg-transparent border-none cursor-pointer transition-colors hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
          >
            {notificationsPaused ? <BellOff size={24} /> : <Bell size={24} />}
            {notificationsSupported && permission !== "granted" && (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-red-500 ring-2 ring-[#0D0F12]"
              />
            )}
          </button>

          {/* Hamburger Menu Button */}
          <button
            onClick={() => setDrawerOpen(true)}
            aria-label="Open menu"
            className="flex text-white p-2 bg-transparent border-none cursor-pointer transition-opacity hover:opacity-80"
          >
            <Menu size={24} />
          </button>
        </div>
      </header>

      <InstallBanner onIosInstall={() => setInstallSheetOpen(true)} />

      <StandaloneNotifyNotice
        permission={permission}
        supported={notificationsSupported}
        enabling={enablingNotifications}
        onEnable={handleEnableNotifications}
      />

      {/* Mobile & Desktop Drawer */}
      {drawerOpen && (
        <>
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40"
            onClick={() => setDrawerOpen(false)}
          />
          <div
            role="dialog"
            aria-label="Menu"
            className={`fixed top-0 right-0 h-full w-72 md:w-80 bg-[#111418] border-l border-white/[0.08] z-50 flex flex-col transition-transform duration-300 ${drawerOpen ? "translate-x-0" : "translate-x-full"
              }`}
          >
            <button
              onClick={() => setDrawerOpen(false)}
              aria-label="Close menu"
              className="absolute top-3 right-3 z-20 flex items-center justify-center min-w-[44px] min-h-[44px] text-[#9CA3AF] hover:text-white rounded-lg hover:bg-white/[0.06] bg-transparent border-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
            >
              <X size={20} />
            </button>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar p-6">
              <div className="flex flex-col items-center mt-6">
              <img
                src={getAvatarUrl(avatarSeed, avatarOptions)}
                alt="Avatar"
                className="w-16 h-16 object-cover mb-3"
              />
              <span className="text-white font-semibold text-sm">{displayName}</span>
            </div>

            <div className="border-t border-white/[0.08] my-4 w-full" />

            <div className="flex flex-col gap-2 w-full">
              <button
                onClick={() => { setDrawerOpen(false); navigate("/settings"); }}
                className="flex items-center gap-3 w-full min-h-[44px] text-left text-sm text-[#9CA3AF] hover:text-white px-3 py-2.5 rounded-lg hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer"
              >
                <User size={18} />
                Profile
              </button>

              {installMenuVisible && (
                <button
                  onClick={handleInstallMenu}
                  className="flex items-center gap-3 w-full min-h-[44px] text-left text-sm text-[#9CA3AF] hover:text-white px-3 py-2.5 rounded-lg hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer"
                >
                  <Download size={18} />
                  Install app
                </button>
              )}

              <button
                onClick={() => { setDrawerOpen(false); navigate("/friends"); }}
                className="flex items-center gap-3 w-full min-h-[44px] text-left text-sm text-[#9CA3AF] hover:text-white px-3 py-2.5 rounded-lg hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer"
              >
                <Users size={18} />
                <span className="flex-1">Friends</span>
                <span className="min-w-5 h-5 px-1.5 rounded-full bg-emerald-500/15 text-emerald-400 text-[0.65rem] font-semibold flex items-center justify-center">
                  {onlineFriends}
                </span>
              </button>

              {/* Settings: sounds + privacy, collapsible to keep the drawer compact */}
              <div className="w-full">
                <h2 className="m-0">
                  <button
                    type="button"
                    onClick={() => setSettingsExpanded((open) => !open)}
                    aria-expanded={settingsExpanded}
                    aria-controls="drawer-settings-controls"
                    className="flex items-center gap-3 w-full min-h-[44px] text-left text-sm text-[#9CA3AF] hover:text-white px-3 py-2.5 rounded-lg hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
                  >
                    <SlidersHorizontal size={18} aria-hidden="true" />
                    <span className="flex-1 font-semibold text-white">
                      Settings
                    </span>
                    <ChevronDown
                      size={16}
                      aria-hidden="true"
                      className={`transition-transform duration-200 ${
                        settingsExpanded ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                </h2>

                {settingsExpanded && (
                  <div
                    id="drawer-settings-controls"
                    className="flex flex-col gap-2 pt-1 pb-1"
                  >
                    <MessageSoundToggle compact />
                    <PrivacyToggles
                      compact
                      authenticatedFetch={authenticatedFetch}
                      onNotify={notifySettings}
                    />
                    {settingsNotice.message && (
                      <p
                        role={
                          settingsNotice.type === "error" ? "alert" : "status"
                        }
                        className={`px-1 text-[0.7rem] leading-snug ${
                          settingsNotice.type === "error"
                            ? "text-red-400"
                            : "text-emerald-400"
                        }`}
                      >
                        {settingsNotice.message}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {isAdmin && (
                <button
                  onClick={() => { setDrawerOpen(false); navigate("/admin"); }}
                  className="flex items-center gap-3 w-full min-h-[44px] text-left text-sm text-[#9CA3AF] hover:text-white px-3 py-2.5 rounded-lg hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer"
                >
                  <LayoutDashboard size={18} />
                  Admin Dashboard
                </button>
              )}

              <button
                onClick={() => { setDrawerOpen(false); setFeedbackOpen(true); }}
                className="flex items-center gap-3 w-full min-h-[44px] text-left text-sm text-[#9CA3AF] hover:text-white px-3 py-2.5 rounded-lg hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer"
              >
                <MessageSquare size={18} />
                Give Feedback
              </button>

              <div className="border-t border-white/[0.08] my-2 w-full" />

              <button
                onClick={() => { setDrawerOpen(false); handleLogout(); }}
                className="flex items-center gap-3 w-full min-h-[44px] text-left text-sm text-red-400 hover:text-red-300 px-3 py-2.5 rounded-lg hover:bg-red-500/10 transition-colors border-none bg-transparent cursor-pointer"
              >
                <LogOut size={18} />
                Logout
              </button>
            </div>
            </div>
          </div>
        </>
      )}

      {/* Hero */}
      <main className="relative z-10 flex flex-col items-center justify-center text-center px-6 pt-16 pb-16">

        {/* Headline */}
        <h1 className="text-5xl sm:text-6xl md:text-7xl font-bold leading-[1.1] tracking-tight mb-6 max-w-3xl">
          Talk to someone<br />
          <span className="text-emerald-400">you've never met.</span>
        </h1>

        {/* Description */}
        <p className="text-[#6B7280] text-base sm:text-lg max-w-md mb-8 leading-relaxed">
          Random one-on-one chats with students from your campus. Anonymous, instant, and just for your college.
        </p>

        {/* Session / RSVP status (fixed height so the CTA never jumps) */}
        <div className="w-full max-w-md min-h-[120px] mb-4 flex flex-col items-center justify-center gap-3">
          <SessionStatusPanel
            showOnline={showOnlineIndicator}
            othersOnline={othersOnline}
            phase={rsvpPhase}
            isAfterWindow={isAfterWindow}
            rsvpCount={rsvpStatus?.rsvpCount ?? 0}
            countdownLabel={countdownLabel}
            iRsvped={rsvpStatus?.iRsvped === true}
            pending={rsvpPending}
            error={rsvpError}
            loading={rsvpLoading}
            onRsvp={handleRsvp}
            onCancel={cancelRsvp}
          />
        </div>

        {/* CTA */}
        <button
          onClick={() => navigate("/chat")}
          className="group flex items-center gap-3 bg-emerald-500 hover:bg-emerald-400 text-white font-semibold text-base px-8 py-4 rounded-xl transition-all duration-200 shadow-[0_8px_24px_rgba(16,185,129,0.35)] hover:shadow-[0_12px_32px_rgba(16,185,129,0.5)] hover:-translate-y-0.5 active:translate-y-0 cursor-pointer border-0"
        >
          <svg
            className="w-5 h-5 transition-transform duration-200 group-hover:rotate-12"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2.2}
              d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
            />
          </svg>
          Start chatting
        </button>

        {/* Feature cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-20 max-w-3xl w-full">
          {FEATURES.map((f) => (
            <div
              key={f.title}
              className="bg-white/[0.03] border border-white/[0.07] rounded-2xl p-6 text-left hover:bg-white/[0.06] transition-colors duration-200"
            >
              <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center mb-4">
                {f.icon}
              </div>
              <p className="text-sm font-semibold text-white mb-1">
                {f.title}
              </p>
              <p className="text-xs text-[#6B7280] leading-relaxed">
                {f.desc}
              </p>
            </div>
          ))}
        </div>
      </main>


      {/* Instagram Footer */}
      <footer className="relative z-10 flex justify-center px-6 pb-8">
        <a
          href="https://www.instagram.com/g.chat_official/"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Follow G-Chat on Instagram"
          className="inline-flex items-center gap-2 text-sm text-[#6B7280] hover:text-emerald-400 transition-colors duration-200"
        >
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="3" y="3" width="18" height="18" rx="5" />
            <circle cx="12" cy="12" r="4" />
            <circle cx="17.5" cy="6.5" r="0.8" fill="currentColor" stroke="none" />
          </svg>

          <span>Follow us on Instagram</span>
        </a>
      </footer>


      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link href="https://fonts.googleapis.com/css2?family=Sora:wght@400;600;700;800&display=swap" rel="stylesheet" />

      {/* Feedback button */}
      <button
        onClick={() => setFeedbackOpen(true)}
        className="hidden md:flex fixed bottom-5 right-5 z-30 flex items-center gap-1.5 text-[#6B7280] hover:text-white text-sm transition-colors cursor-pointer border-none bg-transparent"
      >
        <MessageSquare size={15} />
        Give Feedback
      </button>

      {feedbackOpen && <FeedbackModal authenticatedFetch={authenticatedFetch} onClose={() => setFeedbackOpen(false)} />}

      {notificationOpen && (
        <NotificationModal
          permission={permission}
          supported={notificationsSupported}
          enabling={enablingNotifications}
          subscribed={isSubscribed}
          syncing={syncing}
          syncFailed={syncFailed}
          pauseStatus={pauseStatus}
          loading={pushLoading}
          error={pushError}
          pendingAction={pauseAction}
          rsvpHint={rsvpHint}
          onEnable={handleEnableNotifications}
          onPause={handlePause}
          onResume={handleResume}
          onRetrySync={retrySync}
          onClose={closeNotificationModal}
        />
      )}

      <InstallInstructionsSheet
        open={installSheetOpen}
        onClose={() => setInstallSheetOpen(false)}
      />
    </div>
  );
}