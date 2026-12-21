import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import { API_BASE_URL } from "../constants/config.js";
import { getToken } from "../utils/token.js";
import { getAvatarUrl } from "../utils/avatarUtils.js";
import { useSocket } from "../context/SocketContext.jsx";
import { useMaintenance } from "../context/maintenanceContext.js";
import AnimatedGif from "../components/common/AnimatedGif.jsx";

// ── Helpers ───────────────────────────────────────────────────────────────────

const authHeaders = () => ({
  "Content-Type": "application/json",
  Authorization: `Bearer ${getToken()}`,
});

function formatDate(dateStr) {
  return new Date(dateStr).toLocaleString("en-GB", {
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

/** Reserves the stored GIF shape so evidence previews do not shift on load. */
const gifAspectRatio = (gif) => {
  const width = Number(gif?.width) > 0 ? Number(gif.width) : 4;
  const height = Number(gif?.height) > 0 ? Number(gif.height) : 3;
  return `${width} / ${height}`;
};

/**
 * Report-time GIF evidence. `gifSnapshots` is the structured copy captured
 * with the report; `gifUrls` keeps the older flat list (including reports
 * filed before snapshots existed) so links are never lost.
 */
function ReportGifEvidence({ snapshots, urls, showPreviews = true }) {
  const allSnapshots = Array.isArray(snapshots)
    ? snapshots.filter((gif) => gif?.url)
    : [];
  const previews = showPreviews ? allSnapshots.slice(0, 6) : [];
  const links = Array.isArray(urls) ? urls.filter(Boolean) : [];

  if (previews.length === 0 && links.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <p className="text-[#4B5563] text-[0.65rem] font-semibold uppercase tracking-wide">
        GIF evidence
      </p>

      {previews.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          {previews.map((gif) => (
            <a
              key={gif.url}
              href={gif.url}
              target="_blank"
              rel="noreferrer"
              className="block overflow-hidden rounded-lg border border-white/[0.08] bg-black/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
            >
              <div className="w-full" style={{ aspectRatio: gifAspectRatio(gif) }}>
                <AnimatedGif
                  animatedUrl={gif.animatedUrl || gif.url}
                  stillUrl={gif.previewUrl || gif.url}
                  fallbackUrl={gif.url}
                  alt="GIF evidence"
                  className="h-full w-full"
                  mediaClassName="h-full w-full object-contain"
                />
              </div>
            </a>
          ))}
        </div>
      )}

      {showPreviews && allSnapshots.length > previews.length && (
        <p className="text-[0.65rem] text-[#6B7280]">
          {allSnapshots.length - previews.length} more GIF
          {allSnapshots.length - previews.length === 1 ? "" : "s"} in the URL
          list.
        </p>
      )}

      {links.length > 0 && (
        <div className="flex flex-col gap-1">
          {links.map((url) => (
            <a
              key={url}
              href={url}
              target="_blank"
              rel="noreferrer"
              className="text-emerald-400 hover:text-emerald-300 text-xs break-all underline underline-offset-2"
            >
              {url}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Sidebar nav items ─────────────────────────────────────────────────────────

const NAV_ITEMS = [
  {
    id: "overview",
    label: "Overview",
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4 shrink-0">
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 13l4-4 4 4 4-6 4 4" />
      </svg>
    ),
  },
  {
    id: "reports",
    label: "Reports",
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4 shrink-0">
        <path strokeLinecap="round" strokeLinejoin="round"
          d="M3 6a3 3 0 013-3h10a1 1 0 01.8 1.6L14.25 8l2.55 3.4A1 1 0 0116 13H6a1 1 0 00-1 1v3a1 1 0 11-2 0V6z" />
      </svg>
    ),
  },
  {
    id: "users",
    label: "Users",
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4 shrink-0">
        <path strokeLinecap="round" strokeLinejoin="round"
          d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
      </svg>
    ),
  },
  {
    id: "feedback",
    label: "Feedback",
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4 shrink-0">
        <path strokeLinecap="round" strokeLinejoin="round"
          d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-3 3-3-3z" />
      </svg>
    ),
  },
  {
    id: "controls",
    label: "Controls",
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4 shrink-0">
        <path strokeLinecap="round" strokeLinejoin="round"
          d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />
      </svg>
    ),
  },
];

// ── Shared UI ─────────────────────────────────────────────────────────────────

function Spinner() {
  return (
    <svg className="animate-spin w-5 h-5 text-emerald-500" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor"
        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
    </svg>
  );
}

function LoadingCenter() {
  return (
    <div className="flex flex-col items-center justify-center py-24 gap-3">
      <Spinner />
      <p className="text-[#4B5563] text-sm">Loading…</p>
    </div>
  );
}

function ErrorCenter({ message, onRetry }) {
  return (
    <div className="flex flex-col items-center justify-center py-24 gap-4">
      <div className="w-10 h-10 rounded-full bg-red-500/10 flex items-center justify-center">
        <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-5 h-5 text-red-400">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
        </svg>
      </div>
      <p className="text-red-400 text-sm font-medium">{message}</p>
      {onRetry && (
        <button
          onClick={onRetry}
          className="px-4 py-2 bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] rounded-xl text-sm hover:bg-white/[0.09] cursor-pointer"
        >
          Retry
        </button>
      )}
    </div>
  );
}

// ── Overview tab ──────────────────────────────────────────────────────────────

const STAT_CARDS = [
  {
    key: "onlineNow",
    label: "Online Now",
    color: "text-emerald-400",
    bg: "bg-emerald-500/5",
    iconColor: "text-emerald-500",
    icon: (
      <span className="relative flex h-3 w-3 mt-1.5 mr-1.5">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
        <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500"></span>
      </span>
    ),
  },
  {
    key: "totalUsers",
    label: "Total Users",
    color: "text-white",
    bg: "bg-white/[0.04]",
    iconColor: "text-[#6B7280]",
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24" className="w-6 h-6">
        <path strokeLinecap="round" strokeLinejoin="round"
          d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
      </svg>
    ),
  },
  {
    key: "activeChats",
    label: "Active Chats",
    color: "text-emerald-400",
    bg: "bg-emerald-500/5",
    iconColor: "text-emerald-500/40",
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24" className="w-6 h-6">
        <path strokeLinecap="round" strokeLinejoin="round"
          d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
      </svg>
    ),
  },
  {
    key: "totalReports",
    label: "Total Reports",
    color: "text-yellow-400",
    bg: "bg-yellow-500/5",
    iconColor: "text-yellow-500/40",
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24" className="w-6 h-6">
        <path strokeLinecap="round" strokeLinejoin="round"
          d="M3 6a3 3 0 013-3h10a1 1 0 01.8 1.6L14.25 8l2.55 3.4A1 1 0 0116 13H6a1 1 0 00-1 1v3a1 1 0 11-2 0V6z" />
      </svg>
    ),
  },
  {
    key: "pendingReports",
    label: "Pending Reports",
    color: "text-red-400",
    bg: "bg-red-500/5",
    iconColor: "text-red-500/40",
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24" className="w-6 h-6">
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  },
  {
    key: "bannedUsers",
    label: "Banned Users",
    color: "text-red-400",
    bg: "bg-red-500/5",
    iconColor: "text-red-500/40",
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24" className="w-6 h-6">
        <path strokeLinecap="round" strokeLinejoin="round"
          d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
      </svg>
    ),
  },
];

function StatCard({ card, value, loading = false }) {
  return (
    <div className={`relative rounded-2xl border border-white/[0.07] p-6 flex flex-col gap-3 ${card.bg}`}>
      <div className={`absolute top-4 right-4 ${card.iconColor}`}>{card.icon}</div>
      <span className={`text-4xl font-bold tracking-tight ${card.color}`}>
        {loading ? <span className="text-xl text-[#4B5563]">…</span> : (value ?? "—")}
      </span>
      <span className="text-[#6B7280] text-sm font-medium">{card.label}</span>
    </div>
  );
}

function StatCardSkeleton() {
  return (
    <div className="rounded-2xl border border-white/[0.07] bg-white/[0.02] p-6 flex flex-col gap-3 animate-pulse">
      <div className="h-10 w-16 bg-white/[0.06] rounded-lg" />
      <div className="h-4 w-24 bg-white/[0.04] rounded" />
    </div>
  );
}

// Global Campus Thread switches. Slow mode forces one message every 10 seconds
// per user; admin-only mode blocks text/GIF/reply posting for everyone except
// admins. Both live in the singleton ThreadSettings document.
function ThreadSettingsCard({ authenticatedFetch, onSettingsChange }) {
  const [slowMode, setSlowMode] = useState(null);
  const [adminOnly, setAdminOnly] = useState(null);
  const [autoHideEnabled, setAutoHideEnabled] = useState(null);
  const [updatedByName, setUpdatedByName] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [confirmingAdminOnly, setConfirmingAdminOnly] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const applySettings = useCallback((data) => {
    setSlowMode(data.slowMode === true);
    setAdminOnly(data.adminOnly === true);
    setAutoHideEnabled(data.autoHideEnabled !== false);
    setUpdatedByName(data.updatedByName || null);
    setUpdatedAt(data.updatedAt || null);
    // Lets the dashboard keep the Controls nav "ON" indicator in sync without
    // refetching or moving any of this card's state out of the card.
    onSettingsChange?.(data);
  }, [onSettingsChange]);

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/thread/settings`,
        { headers: authHeaders() }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to load thread settings");
      applySettings(data);
    } catch (err) {
      setError(err.message);
    }
  }, [authenticatedFetch, applySettings]);

  useEffect(() => {
    load();
  }, [load]);

  const patchSettings = async (body) => {
    setSaving(true);
    setError("");
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/thread/settings`,
        {
          method: "PATCH",
          headers: authHeaders(),
          body: JSON.stringify(body),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to update thread settings");
      applySettings(data);
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const toggleSlowMode = () => {
    if (saving || slowMode === null) return;
    patchSettings({ slowMode: !slowMode });
  };

  const updateAdminOnly = async (next) => {
    if (saving || adminOnly === null) return;
    const ok = await patchSettings({ adminOnly: next });
    if (ok) setConfirmingAdminOnly(false);
  };

  const toggleAutoHide = () => {
    if (saving || autoHideEnabled === null) return;
    patchSettings({ autoHideEnabled: !autoHideEnabled });
  };

  const requestToggleAdminOnly = () => {
    if (saving || adminOnly === null) return;
    // Turning the lock OFF is safe and immediate. Turning it ON requires an
    // explicit confirmation because it silences every non-admin instantly.
    if (adminOnly) {
      updateAdminOnly(false);
      return;
    }
    setConfirmingAdminOnly(true);
  };

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
      <div className="bg-[#111418] border border-white/[0.07] rounded-2xl p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center shrink-0">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.6 9h16.8M3.6 15h16.8M12 3a15 15 0 010 18M12 3a15 15 0 000 18" />
                <circle cx="12" cy="12" r="9" />
              </svg>
            </div>
            <div className="min-w-0">
              <p className="text-white text-sm font-semibold">Campus Thread slow mode</p>
              <p className="text-[#6B7280] text-xs leading-relaxed mt-0.5">
                When on, each user can post once every 10 seconds.
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={slowMode === true}
            aria-label="Toggle Campus Thread slow mode"
            disabled={saving || slowMode === null}
            onClick={toggleSlowMode}
            className={`relative w-11 h-6 rounded-full border transition-colors shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-default ${
              slowMode
                ? "bg-emerald-500 border-emerald-400"
                : "bg-white/[0.08] border-white/[0.12]"
            }`}
          >
            <span
              className={`absolute top-[3px] left-[3px] w-[18px] h-[18px] rounded-full bg-white transition-transform ${
                slowMode ? "translate-x-[20px]" : "translate-x-0"
              }`}
            />
          </button>
        </div>
      </div>

      <div className="bg-[#111418] border border-white/[0.07] rounded-2xl p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/10 text-amber-400 flex items-center justify-center shrink-0">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4" />
              </svg>
            </div>
            <div className="min-w-0">
              <p className="text-white text-sm font-semibold">Admin-only posting</p>
              <p className="text-[#6B7280] text-xs leading-relaxed mt-0.5">
                When on, only admins can send text, GIFs and replies. Everyone
                can still read and react.
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={adminOnly === true}
            aria-label="Toggle Campus Thread admin-only posting"
            disabled={saving || adminOnly === null || confirmingAdminOnly}
            onClick={requestToggleAdminOnly}
            className={`relative w-11 h-6 rounded-full border transition-colors shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-default ${
              adminOnly
                ? "bg-amber-500 border-amber-400"
                : "bg-white/[0.08] border-white/[0.12]"
            }`}
          >
            <span
              className={`absolute top-[3px] left-[3px] w-[18px] h-[18px] rounded-full bg-white transition-transform ${
                adminOnly ? "translate-x-[20px]" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5">
          <p className={`text-xs font-semibold ${adminOnly ? "text-amber-400" : "text-[#9CA3AF]"}`}>
            {adminOnly === null
              ? "Loading…"
              : adminOnly
                ? "On — only admins can post"
                : "Off — everyone can post"}
          </p>
          <p className="text-[#6B7280] text-[0.68rem] mt-1">
            {updatedAt
              ? updatedByName
                ? `Last changed by ${updatedByName} · ${formatDate(updatedAt)}`
                : `Last changed ${formatDate(updatedAt)}`
              : "No changes recorded yet"}
          </p>
        </div>

        {confirmingAdminOnly && (
          <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 flex flex-col gap-2">
            <p className="text-amber-300 text-xs font-semibold">
              Turn on admin-only posting?
            </p>
            <p className="text-[#D1D5DB] text-[0.68rem] leading-relaxed">
              Regular members will not be able to send messages until you turn
              this off. They can still read, react and unsend their old posts.
            </p>
            <div className="flex items-center gap-2 mt-1">
              <button
                type="button"
                onClick={() => updateAdminOnly(true)}
                disabled={saving}
                className="text-[0.68rem] font-semibold px-3 py-1.5 rounded-lg bg-amber-500 text-black border-none cursor-pointer disabled:opacity-50"
              >
                {saving ? "Enabling…" : "Enable"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmingAdminOnly(false)}
                disabled={saving}
                className="text-[0.68rem] font-semibold px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.08] cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {error && <p className="text-red-400 text-xs">{error}</p>}
      </div>

      <div className="bg-[#111418] border border-white/[0.07] rounded-2xl p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-rose-500/10 text-rose-400 flex items-center justify-center shrink-0">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 3l18 18M10.6 10.6a2 2 0 002.8 2.8M9.9 4.2A10.4 10.4 0 0112 4c5 0 9 4 10 8a11.8 11.8 0 01-2.2 4.1M6.1 6.1C3.9 7.6 2.6 9.8 2 12c1 4 5 8 10 8a10.6 10.6 0 004.1-.8" />
              </svg>
            </div>
            <div className="min-w-0">
              <p className="text-white text-sm font-semibold">Auto-hide reported messages</p>
              <p className="text-[#6B7280] text-xs leading-relaxed mt-0.5">
                After 3 different accounts report a message, hide it pending review.
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={autoHideEnabled === true}
            aria-label="Toggle Campus Thread auto-hide"
            disabled={saving || autoHideEnabled === null}
            onClick={toggleAutoHide}
            className={`relative w-11 h-6 rounded-full border transition-colors shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-default ${
              autoHideEnabled
                ? "bg-rose-500 border-rose-400"
                : "bg-white/[0.08] border-white/[0.12]"
            }`}
          >
            <span
              className={`absolute top-[3px] left-[3px] w-[18px] h-[18px] rounded-full bg-white transition-transform ${
                autoHideEnabled ? "translate-x-[20px]" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5">
          <p className={`text-xs font-semibold ${autoHideEnabled ? "text-rose-400" : "text-[#9CA3AF]"}`}>
            {autoHideEnabled === null
              ? "Loading…"
              : autoHideEnabled
                ? "On — reported messages hide automatically"
                : "Off — only moderators can hide messages"}
          </p>
          <p className="text-[#6B7280] text-[0.68rem] mt-1">
            {updatedAt
              ? updatedByName
                ? `Last changed by ${updatedByName} · ${formatDate(updatedAt)}`
                : `Last changed ${formatDate(updatedAt)}`
              : "No changes recorded yet"}
          </p>
        </div>
      </div>
    </div>
  );
}

// Converts an ISO date to the local value a datetime-local input expects.
function toLocalDateTimeInput(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// App-wide maintenance mode. The setting is stored in AppSettings, so turning
// it on/off needs no redeploy. Activating it disconnects non-admin sockets and
// warns the admin first.
function MaintenanceCard({ authenticatedFetch }) {
  const { socket } = useSocket();
  const [enabled, setEnabled] = useState(null);
  const [message, setMessage] = useState("");
  const [eta, setEta] = useState("");
  const [updatedByName, setUpdatedByName] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [forceOn, setForceOn] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const applySettings = (data) => {
    setEnabled(data.enabled === true);
    setMessage(data.message || "");
    setEta(toLocalDateTimeInput(data.eta));
    setUpdatedByName(data.updatedByName || null);
    setUpdatedAt(data.updatedAt || null);
    setForceOn(data.forceOn === true);
  };

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/maintenance`,
        { headers: authHeaders() }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to load maintenance mode");
      applySettings(data);
    } catch (err) {
      setError(err.message);
    }
  }, [authenticatedFetch]);

  useEffect(() => {
    load();
  }, [load]);

  // Keep the card in sync when another admin tab changes the setting.
  useEffect(() => {
    if (!socket) return undefined;
    const onMaintenanceUpdated = () => {
      setNotice("");
      load();
    };
    socket.on("maintenance-updated", onMaintenanceUpdated);
    return () => socket.off("maintenance-updated", onMaintenanceUpdated);
  }, [socket, load]);

  const patchSettings = async (body) => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/maintenance`,
        {
          method: "PATCH",
          headers: authHeaders(),
          body: JSON.stringify(body),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to update maintenance mode");
      applySettings(data);
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const etaIso = () => {
    if (!eta) return null;
    const parsed = new Date(eta);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
  };

  const saveDetails = async () => {
    if (saving || enabled === null) return;
    const iso = etaIso();
    if (iso === undefined) {
      setError("Enter a valid ETA date or leave it blank");
      return;
    }
    const ok = await patchSettings({ message: message.trim(), eta: iso });
    if (ok) setNotice("Maintenance details saved.");
  };

  const requestToggle = () => {
    if (saving || enabled === null || forceOn) return;
    if (enabled) {
      setConfirming(false);
      patchSettings({ enabled: false });
      return;
    }
    setConfirming(true);
  };

  const confirmEnable = async () => {
    if (saving) return;
    const iso = etaIso();
    if (iso === undefined) {
      setError("Enter a valid ETA date or leave it blank");
      return;
    }
    const ok = await patchSettings({
      enabled: true,
      message: message.trim(),
      eta: iso,
    });
    if (ok) {
      setConfirming(false);
      setNotice("Maintenance mode is ON.");
    }
  };

  return (
    <div className="bg-[#111418] border border-white/[0.07] rounded-2xl p-5 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-orange-500/10 text-orange-400 flex items-center justify-center shrink-0">
            <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M14.7 6.3a4 4 0 105.0 5.0l-8.4 8.4a2.1 2.1 0 01-3-3l8.4-8.4z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 3l1 2 2 1-2 1-1 2-1-2-2-1 2-1 1-2z" />
            </svg>
          </div>
          <div className="min-w-0">
            <p className="text-white text-sm font-semibold">Maintenance mode</p>
            <p className="text-[#6B7280] text-xs leading-relaxed mt-0.5">
              Shows the maintenance page and blocks non-admin API/socket access.
              Stored in the database, so no redeploy is needed.
            </p>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={enabled === true}
          aria-label="Toggle maintenance mode"
          disabled={saving || enabled === null || forceOn || confirming}
          onClick={requestToggle}
          className={`relative w-11 h-6 rounded-full border transition-colors shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-default ${
            enabled
              ? "bg-orange-500 border-orange-400"
              : "bg-white/[0.08] border-white/[0.12]"
          }`}
        >
          <span
            className={`absolute top-[3px] left-[3px] w-[18px] h-[18px] rounded-full bg-white transition-transform ${
              enabled ? "translate-x-[20px]" : "translate-x-0"
            }`}
          />
        </button>
      </div>

      <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5">
        <p className={`text-xs font-semibold ${enabled ? "text-orange-400" : "text-[#9CA3AF]"}`}>
          {enabled === null
            ? "Loading…"
            : forceOn
              ? "Forced ON by environment override"
              : enabled
                ? "On — non-admins are blocked"
                : "Off — everyone can use the app"}
        </p>
        <p className="text-[#6B7280] text-[0.68rem] mt-1">
          {updatedAt
            ? updatedByName
              ? `Last changed by ${updatedByName} · ${formatDate(updatedAt)}`
              : `Last changed ${formatDate(updatedAt)}`
            : "No changes recorded yet"}
        </p>
      </div>

      {forceOn && (
        <div className="rounded-xl border border-orange-500/25 bg-orange-500/10 px-3 py-2.5">
          <p className="text-orange-300 text-xs font-semibold">
            Environment force-on is active
          </p>
          <p className="text-[#D1D5DB] text-[0.68rem] leading-relaxed mt-1">
            MAINTENANCE_FORCE_ON (or the legacy VITE_MAINTENANCE_MODE) is set.
            The database toggle cannot turn maintenance off until that variable
            is removed.
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-[#9CA3AF] text-[0.68rem] font-semibold uppercase tracking-wide">
            Public message
          </span>
          <textarea
            value={message}
            onChange={(event) => setMessage(event.target.value.slice(0, 300))}
            maxLength={300}
            rows={3}
            placeholder="Short message shown on the maintenance page"
            className="w-full resize-none rounded-xl bg-white/[0.03] border border-white/[0.08] text-white text-xs px-3 py-2 outline-none focus:border-orange-500/40 placeholder:text-[#4B5563]"
          />
          <span className="text-[#4B5563] text-[0.62rem] text-right">
            {message.length}/300
          </span>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[#9CA3AF] text-[0.68rem] font-semibold uppercase tracking-wide">
            Expected back (optional)
          </span>
          <input
            type="datetime-local"
            value={eta}
            onChange={(event) => setEta(event.target.value)}
            className="w-full rounded-xl bg-white/[0.03] border border-white/[0.08] text-white text-xs px-3 py-2 outline-none focus:border-orange-500/40 [color-scheme:dark]"
          />
        </label>
      </div>

      <button
        type="button"
        onClick={saveDetails}
        disabled={saving || enabled === null}
        className="self-start text-[0.68rem] font-semibold px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.08] cursor-pointer disabled:opacity-50"
      >
        {saving ? "Saving…" : "Save details"}
      </button>

      {confirming && (
        <div className="rounded-xl border border-orange-500/25 bg-orange-500/10 px-3 py-2.5 flex flex-col gap-2">
          <p className="text-orange-300 text-xs font-semibold">
            Turn on maintenance mode?
          </p>
          <p className="text-[#D1D5DB] text-[0.68rem] leading-relaxed">
            All non-admin users will be disconnected and see the maintenance
            page. Active 1v1 chats will end normally for their partners. Admins
            keep full access.
          </p>
          <div className="flex items-center gap-2 mt-1">
            <button
              type="button"
              onClick={confirmEnable}
              disabled={saving}
              className="text-[0.68rem] font-semibold px-3 py-1.5 rounded-lg bg-orange-500 text-black border-none cursor-pointer disabled:opacity-50"
            >
              {saving ? "Enabling…" : "Enable maintenance"}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              disabled={saving}
              className="text-[0.68rem] font-semibold px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.08] cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {notice && <p className="text-emerald-400 text-xs">{notice}</p>}
      {error && <p className="text-red-400 text-xs">{error}</p>}
    </div>
  );
}

// ── Controls tab ──────────────────────────────────────────────────────────────

function ControlsTab({ authenticatedFetch, onSettingsChange }) {
  return (
    <div className="p-6 md:p-8">
      <p className="text-[#6B7280] text-sm mb-6">
        App-wide switches for the Campus Thread and maintenance mode.
      </p>

      <section>
        <h2 className="text-[#9CA3AF] text-[0.68rem] font-semibold uppercase tracking-widest mb-3">
          Campus Thread
        </h2>
        <ThreadSettingsCard
          authenticatedFetch={authenticatedFetch}
          onSettingsChange={onSettingsChange}
        />
      </section>

      <section className="mt-8">
        <h2 className="text-[#9CA3AF] text-[0.68rem] font-semibold uppercase tracking-widest mb-3">
          App
        </h2>
        <MaintenanceCard authenticatedFetch={authenticatedFetch} />
      </section>
    </div>
  );
}

function OverviewTab({ authenticatedFetch }) {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const { socketRef } = useSocket();
  // null  = count not yet received (show loading indicator)
  // number = actual count (0 means genuinely zero users online)
  const [liveUserCount, setLiveUserCount] = useState(null);

  useEffect(() => {
    /**
     * Attaches all admin-user-count listeners to `socket` and immediately
     * requests the current count from the backend via "admin-get-user-count".
     *
     * Ordering guarantee:
     *  1. Register "admin-user-count" listener FIRST.
     *  2. THEN emit "admin-get-user-count" so the response always lands on
     *     an already-listening socket — no race with the backend's automatic
     *     emit on connect.
     *
     * The "connect" socket event also fires on every reconnection, so it
     * doubles as a reconnect handler: it resets the stale count to null and
     * re-requests a fresh one.
     *
     * Returns a cleanup function that removes all registered listeners.
     */
    const subscribe = (socket) => {
      const handleCount = ({ count }) => setLiveUserCount(count);
      socket.on("admin-user-count", handleCount);

      // On every (re)connect: clear the stale count so the card shows "…"
      // while the fresh count is in-flight, then pull the latest value.
      const handleConnect = () => {
        setLiveUserCount(null);
        socket.emit("admin-get-user-count");
      };
      socket.on("connect", handleConnect);

      // If the socket is already connected when we subscribe, pull the count
      // right now. The "connect" listener above will not fire retroactively.
      if (socket.connected) {
        socket.emit("admin-get-user-count");
      }

      return () => {
        socket.off("admin-user-count", handleCount);
        socket.off("connect", handleConnect);
      };
    };

    // Fast path: socket instance exists (may or may not be connected yet).
    if (socketRef.current) {
      return subscribe(socketRef.current);
    }

    // Slow path: SocketContext hasn't finished the auth→connect cycle yet.
    // Wait until socketRef.current is populated, then subscribe. Once we
    // have the socket object we can attach "connect" on it and everything
    // is handled event-driven from there.
    let cleanup = null;
    const interval = setInterval(() => {
      if (socketRef.current) {
        clearInterval(interval);
        cleanup = subscribe(socketRef.current);
      }
    }, 100);

    return () => {
      clearInterval(interval);
      if (cleanup) cleanup();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchStats = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/admin/stats`, {
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to load stats");
      setStats(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [authenticatedFetch]);

  useEffect(() => { fetchStats(); }, [fetchStats]);

  if (error) return <ErrorCenter message={error} onRetry={fetchStats} />;

  return (
    <div className="p-6 md:p-8">
      <p className="text-[#6B7280] text-sm mb-6">Platform statistics at a glance.</p>
      <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
        {loading
          ? Array.from({ length: 6 }).map((_, i) => <StatCardSkeleton key={i} />)
          : STAT_CARDS.map((card) => (
              <StatCard
                key={card.key}
                card={card}
                // For the Online Now card, pass the live socket count.
                // Pass loading=true while liveUserCount is still null so the
                // card shows "…" instead of "—", distinguishing "data pending"
                // from "genuinely zero users online".
                value={card.key === "onlineNow" ? liveUserCount : stats?.[card.key]}
                loading={card.key === "onlineNow" && liveUserCount === null}
              />
            ))}
      </div>
    </div>
  );
}

// ── Reports tab ───────────────────────────────────────────────────────────────

const STATUS_FILTERS = ["all", "pending", "reviewed", "dismissed"];

const STATUS_BADGE = {
  pending: "bg-yellow-500/10 text-yellow-400 border-yellow-500/20",
  reviewed: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
  dismissed: "bg-white/[0.05] text-[#6B7280] border-white/[0.08]",
};

function ChatModal({ conversationId, onClose, authenticatedFetch }) {
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    async function load() {
      try {
        const res = await authenticatedFetch(
          `${API_BASE_URL}/admin/reports/${conversationId}/messages`,
          { headers: authHeaders() }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || "Failed to load messages");
        setMessages(data);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [conversationId, authenticatedFetch]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="bg-[#111418] border border-white/[0.08] rounded-2xl w-full max-w-lg mx-4 flex flex-col shadow-2xl max-h-[80vh]"
        style={{ fontFamily: "'Sora', sans-serif" }}>
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06] shrink-0">
          <div>
            <p className="text-white font-semibold text-sm">Reported Conversation</p>
            <p className="text-[#6B7280] text-xs mt-0.5">Messages from reported conversation</p>
          </div>
          <button onClick={onClose}
            className="text-[#6B7280] hover:text-white p-1.5 rounded-lg hover:bg-white/[0.05] border-none bg-transparent cursor-pointer">
            <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-4 h-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-3"
          style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(255,255,255,0.06) transparent" }}>
          {loading && <LoadingCenter />}
          {error && <ErrorCenter message={error} />}
          {!loading && !error && messages.length === 0 && (
            <p className="text-center text-[#4B5563] text-sm py-8">No messages found.</p>
          )}
          {messages.map((msg) => (
            <div
              key={msg._id}
              className={`flex flex-col gap-1 rounded-xl px-4 py-3 border ${
                msg.deletedByUser
                  ? "bg-red-500/[0.04] border-red-500/20"
                  : "bg-white/[0.03] border-white/[0.06]"
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[0.65rem] text-[#4B5563] font-mono">{msg.sender}</span>
                {msg.deletedByUser && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-red-400">
                    Deleted by user
                  </span>
                )}
              </div>
              {msg.type === "gif" && msg.gif?.url ? (
                <div className="flex flex-col gap-1.5">
                  <div
                    className="w-[min(14rem,65vw)] max-h-40 max-w-full overflow-hidden rounded-lg border border-white/[0.08] bg-black/20"
                    style={{ aspectRatio: gifAspectRatio(msg.gif) }}
                  >
                    <AnimatedGif
                      animatedUrl={msg.gif.animatedUrl || msg.gif.url}
                      stillUrl={msg.gif.previewUrl || msg.gif.url}
                      fallbackUrl={msg.gif.url}
                      alt="Reported GIF"
                      className="h-full w-full"
                      mediaClassName="h-full w-full object-contain"
                    />
                  </div>
                  <a
                    href={msg.gif.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-emerald-400 hover:text-emerald-300 text-xs break-all underline underline-offset-2"
                  >
                    {msg.gif.url}
                  </a>
                </div>
              ) : (
                <p className="text-[#E5E7EB] text-sm leading-relaxed break-words">{msg.content}</p>
              )}
              <div className="flex items-center gap-2 self-end flex-wrap justify-end">
                {msg.deletedByUser && msg.deletedAt && (
                  <span className="text-[0.6rem] text-red-400/80">
                    Deleted {formatDate(msg.deletedAt)}
                  </span>
                )}
                <span className="text-[0.6rem] text-[#374151]">{formatDate(msg.createdAt)}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ThreadReportModal({ messageId, authenticatedFetch, onClose, onRefresh }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [removeTarget, setRemoveTarget] = useState(null);
  const [removeReason, setRemoveReason] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/reports/thread/${messageId}`,
        { headers: authHeaders() }
      );
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || "Failed to load thread context");
      setData(payload);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [messageId, authenticatedFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const deleteMessage = async (targetId) => {
    if (deleting || !targetId) return;
    setDeleting(true);
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/thread/messages/${targetId}/delete`,
        {
          method: "PATCH",
          headers: authHeaders(),
          body: JSON.stringify(removeReason.trim() ? { reason: removeReason.trim() } : {}),
        }
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.message || "Failed to delete message");
      setRemoveTarget(null);
      setRemoveReason("");
      await load();
      onRefresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setDeleting(false);
    }
  };

  const restoreMessage = async (targetId) => {
    if (restoring || !targetId) return;
    setRestoring(true);
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/thread/messages/${targetId}/restore`,
        {
          method: "PATCH",
          headers: authHeaders(),
          body: JSON.stringify(removeReason.trim() ? { reason: removeReason.trim() } : {}),
        }
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.message || "Failed to restore message");
      setRemoveTarget(null);
      setRemoveReason("");
      await load();
      onRefresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div
        className="bg-[#111418] border border-white/[0.08] rounded-2xl w-full max-w-lg mx-4 flex flex-col shadow-2xl max-h-[82vh]"
        style={{ fontFamily: "'Sora', sans-serif" }}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06] shrink-0">
          <div>
            <p className="text-white font-semibold text-sm">Reported Thread Message</p>
            <p className="text-[#6B7280] text-xs mt-0.5">Previous and next message for context</p>
          </div>
          <button
            onClick={onClose}
            className="text-[#6B7280] hover:text-white p-1.5 rounded-lg hover:bg-white/[0.05] border-none bg-transparent cursor-pointer"
          >
            <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-4 h-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div
          className="flex-1 overflow-y-auto p-5 flex flex-col gap-3"
          style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(255,255,255,0.06) transparent" }}
        >
          {loading && <LoadingCenter />}
          {error && <ErrorCenter message={error} onRetry={load} />}

          {!loading && !error && data?.threadFriendRequest && (
            <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.04] px-4 py-3 text-xs text-[#9CA3AF]">
              <p className="text-emerald-400 font-semibold mb-1">
                Friend request tied to this message
              </p>
              <p className="flex items-center gap-2 min-w-0">
                Status: <span className="text-white capitalize">{data.threadFriendRequest.status}</span>
                {" · "}Nickname:
                <img
                  src={getAvatarUrl(
                    data.threadFriendRequest.avatarSeed || "default",
                    data.threadFriendRequest.avatarOptions || {}
                  )}
                  alt=""
                  className="w-6 h-6 rounded-full object-cover shrink-0 bg-white/[0.04]"
                />
                <span className="text-white truncate">
                  {data.threadFriendRequest.nickname || "—"}
                </span>
              </p>
              {data.threadFriendRequest.preview && (
                <p className="mt-1 line-clamp-2">“{data.threadFriendRequest.preview}”</p>
              )}
            </div>
          )}

          {!loading && !error && data?.messages?.map((msg) => (
            <div
              key={`${msg._id}-${msg.context}`}
              className={`flex flex-col gap-1 rounded-xl px-4 py-3 border ${
                msg.reported
                  ? "bg-amber-500/[0.05] border-amber-500/30"
                  : "bg-white/[0.03] border-white/[0.06]"
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="flex items-center gap-2 min-w-0 text-[0.65rem] text-[#4B5563] font-mono">
                  <img
                    src={getAvatarUrl(
                      msg.avatarSeed || "default",
                      msg.avatarOptions || {}
                    )}
                    alt=""
                    className="w-6 h-6 rounded-full object-cover shrink-0 bg-white/[0.04]"
                  />
                  <span className="truncate">
                    {msg.nickname || msg.handle || "Anonymous"} · {msg.sender || "unknown"}
                  </span>
                </span>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {msg.context !== "reported" && (
                    <span className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[0.6rem] font-semibold text-[#6B7280] capitalize">
                      {msg.context}
                    </span>
                  )}
                  {msg.reported && (
                    <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-amber-400">
                      Reported
                    </span>
                  )}
                  {msg.autoHidden && (
                    <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-amber-400">
                      Auto-hidden: {msg.autoHideReportCount ?? data?.reportCount ?? 0} reports
                    </span>
                  )}
                  {msg.autoHideDismissed && !msg.autoHidden && (
                    <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-emerald-400">
                      Auto-hide restored
                    </span>
                  )}
                  {msg.deletedByUser && (
                    <span className="rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-red-400">
                      Deleted by user
                    </span>
                  )}
                  {msg.deletedByAdmin && (
                    <span className="rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-red-400">
                      Removed by moderator
                    </span>
                  )}
                  {msg.deletedByAdmin && msg.deletedByAdminAt && (
                    <span className="text-[0.6rem] text-red-400/80">
                      {msg.deletedByAdminName
                        ? `by ${msg.deletedByAdminName} · `
                        : ""}
                      {formatDate(msg.deletedByAdminAt)}
                      {msg.deletedByAdminReason
                        ? ` · ${msg.deletedByAdminReason}`
                        : ""}
                    </span>
                  )}
                </div>
              </div>

              {msg.type === "gif" && msg.gif?.url ? (
                <div className="flex flex-col gap-1.5">
                  <div
                    className="w-[min(18rem,70vw)] max-h-56 max-w-full overflow-hidden rounded-xl border border-white/[0.08] bg-black/20"
                    style={{ aspectRatio: gifAspectRatio(msg.gif) }}
                  >
                    <AnimatedGif
                      animatedUrl={msg.gif.animatedUrl || msg.gif.url}
                      stillUrl={msg.gif.previewUrl || msg.gif.url}
                      fallbackUrl={msg.gif.url}
                      alt="GIF evidence"
                      className="h-full w-full"
                      mediaClassName="h-full w-full object-contain"
                    />
                  </div>
                  <a
                    href={msg.gif.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-emerald-400 hover:text-emerald-300 text-[0.65rem] break-all underline underline-offset-2"
                  >
                    {msg.gif.url}
                  </a>
                </div>
              ) : (
                <p className="text-[#E5E7EB] text-sm leading-relaxed break-words whitespace-pre-wrap">
                  {msg.content}
                </p>
              )}

              {Array.isArray(msg.reactions) && msg.reactions.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {msg.reactions.map((reaction) => (
                    <span
                      key={reaction.emoji}
                      className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.05] px-2 py-0.5 text-[0.65rem] text-[#D1D5DB]"
                    >
                      <span>{reaction.emoji}</span>
                      <span className="font-semibold">{reaction.count}</span>
                    </span>
                  ))}
                </div>
              )}

              <div className="flex items-center gap-2 justify-between flex-wrap">
                <span className="text-[0.6rem] text-[#374151]">{formatDate(msg.createdAt)}</span>
                <div className="flex items-center gap-2 flex-wrap">
                  {msg.autoHidden && (
                    <button
                      onClick={() => restoreMessage(String(msg._id))}
                      disabled={restoring || deleting}
                      className="text-[0.65rem] font-semibold px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 hover:bg-emerald-500/20 cursor-pointer transition-all disabled:opacity-50"
                    >
                      {restoring ? "Restoring…" : "Restore"}
                    </button>
                  )}
                  {!msg.deletedByAdmin && (
                    <button
                      onClick={() => {
                        setRemoveTarget(String(msg._id));
                        setRemoveReason("");
                      }}
                      disabled={deleting || restoring}
                      className="text-[0.65rem] font-semibold px-2.5 py-1.5 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 hover:bg-red-500/20 cursor-pointer transition-all disabled:opacity-50"
                    >
                      Confirm removal
                    </button>
                  )}
                </div>
              </div>

              {removeTarget === String(msg._id) && (
                <div className="flex flex-col gap-2 rounded-lg border border-red-500/25 bg-red-500/[0.05] p-2.5">
                  <input
                    type="text"
                    value={removeReason}
                    onChange={(event) => setRemoveReason(event.target.value)}
                    maxLength={200}
                    placeholder="Reason (optional, visible to moderators)"
                    className="w-full rounded-lg bg-white/[0.04] border border-white/[0.08] px-2.5 py-1.5 text-xs text-white placeholder-[#4B5563] outline-none focus:border-red-500/40"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      onClick={() => {
                        setRemoveTarget(null);
                        setRemoveReason("");
                      }}
                      disabled={deleting}
                      className="text-[0.65rem] font-semibold px-2.5 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.08] cursor-pointer disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => deleteMessage(String(msg._id))}
                      disabled={deleting}
                      className="text-[0.65rem] font-semibold px-2.5 py-1.5 rounded-lg bg-red-500/15 border border-red-500/25 text-red-400 hover:bg-red-500/25 cursor-pointer disabled:opacity-50"
                    >
                      {deleting ? "Removing…" : "Confirm removal"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}


// Manual bulk cleanup from a report card. Always shows a dry-run count before
// the moderator can confirm, and defaults to the last 24 hours.
function BulkRemoveModal({ user, authenticatedFetch, onClose, onRemoved }) {
  const [removalWindow, setRemovalWindow] = useState("24h");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!authenticatedFetch || !user?._id) return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoadingPreview(true);
      setError("");
      try {
        const res = await authenticatedFetch(
          `${API_BASE_URL}/admin/users/${user._id}/thread-messages/remove`,
          {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ window: removalWindow, dryRun: true }),
          }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || "Failed to count messages");
        if (!cancelled) setPreview(data);
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoadingPreview(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [removalWindow, authenticatedFetch, user?._id]);

  const confirm = async () => {
    if (removing || !authenticatedFetch || !user?._id) return;
    setRemoving(true);
    setError("");
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/users/${user._id}/thread-messages/remove`,
        {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({
            window: removalWindow,
            reason: reason.trim() || undefined,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Failed to remove messages");
      onRemoved?.(data);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div
        className="bg-[#111418] border border-white/[0.08] rounded-2xl p-6 max-w-md w-full flex flex-col gap-4 shadow-2xl"
        style={{ fontFamily: "'Sora', sans-serif" }}
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-white font-semibold text-base">Remove recent messages</h3>
            <p className="text-[#6B7280] text-xs mt-0.5 truncate max-w-[280px]">
              {user.email}
            </p>
          </div>
          <button
            onClick={onClose}
            disabled={removing}
            className="text-[#6B7280] hover:text-white p-1.5 rounded-lg hover:bg-white/[0.05] border-none bg-transparent cursor-pointer disabled:opacity-50"
          >
            <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-4 h-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-xs rounded-xl px-3.5 py-2.5">
            {error}
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <label className="text-[0.65rem] font-semibold text-[#9CA3AF] uppercase tracking-wider">
            Window
          </label>
          <select
            value={removalWindow}
            onChange={(e) => setRemovalWindow(e.target.value)}
            disabled={removing}
            className="w-full px-3 py-2 text-xs text-white bg-white/[0.04] border border-white/[0.08] rounded-lg outline-none focus:border-red-500/40 disabled:opacity-50"
          >
            <option value="1h">Last 1 hour</option>
            <option value="24h">Last 24 hours</option>
            <option value="72h">Last 72 hours</option>
            <option value="all">All remaining messages</option>
          </select>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-[0.65rem] font-semibold text-[#9CA3AF] uppercase tracking-wider">
            Reason (optional)
          </label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={200}
            disabled={removing}
            placeholder="Visible to moderators in the report card"
            className="w-full px-3 py-2 text-xs text-white bg-white/[0.04] border border-white/[0.08] rounded-lg outline-none placeholder-[#4B5563] focus:border-red-500/40 disabled:opacity-50"
          />
        </div>

        <div className="rounded-xl border border-red-500/20 bg-red-500/[0.04] px-3.5 py-2.5 text-xs text-[#D1D5DB]">
          {loadingPreview
            ? "Counting messages…"
            : preview
              ? preview.matchedCount === 0
                ? "No Campus Thread messages match this window."
                : `${preview.removeCount} message${preview.removeCount === 1 ? "" : "s"} will be removed${
                    preview.capped ? ` (capped at ${preview.cap})` : ""
                  }.`
              : "Calculating…"}
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-1 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={onClose}
            disabled={removing}
            className="text-xs font-semibold px-4 py-2 rounded-xl text-[#9CA3AF] hover:text-white hover:bg-white/[0.05] transition-colors cursor-pointer border-none bg-transparent disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={removing || loadingPreview || preview?.removeCount === 0}
            className="text-xs font-semibold px-4 py-2 rounded-xl bg-red-500/20 border border-red-500/30 text-red-400 hover:bg-red-500/30 transition-all cursor-pointer disabled:opacity-50"
          >
            {removing ? "Removing…" : "Confirm removal"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ReportCard({ report, onRefresh, authenticatedFetch }) {
  const [chatOpen, setChatOpen] = useState(false);
  const [threadOpen, setThreadOpen] = useState(false);
  const [loadingAction, setLoadingAction] = useState("");
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const [banModalOpen, setBanModalOpen] = useState(false);
  const [banDuration, setBanDuration] = useState("1d");
  const [bulkOpen, setBulkOpen] = useState(false);

  const isPending = report.status === "pending";

  const patchReport = async (status) => {
    setLoadingAction(status);
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/reports/${report._id}`,
        {
          method: "PATCH",
          headers: authHeaders(),
          body: JSON.stringify({ status }),
        }
      );
      if (!res.ok) throw new Error("Failed to update report");
      onRefresh();
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingAction("");
      setConfirmDismiss(false);
    }
  };

  const banUser = async (duration, reason, removalOptions) => {
    setLoadingAction(`ban-${duration}`);
    try {
      const reportedId = report.reported?._id ?? report.reported;
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/users/${reportedId}/ban`,
        {
          method: "PATCH",
          headers: authHeaders(),
          body: JSON.stringify({
            duration,
            reason,
            ...(removalOptions
              ? {
                  removeRecentMessages: true,
                  removalWindow: removalOptions.window,
                  removalReason: reason,
                }
              : {}),
          }),
        }
      );
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.message || "Failed to ban user");
      }
      // Auto-mark report as reviewed after banning
      await patchReport("reviewed");
    } catch (err) {
      console.error(err);
      throw err;
    } finally {
      setLoadingAction("");
    }
  };

  return (
    <>
      <div className="bg-[#111418] border border-white/[0.07] rounded-2xl p-5 flex flex-col gap-4">
        {/* Top row */}
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full border ${STATUS_BADGE[report.status]}`}>
              {report.status.charAt(0).toUpperCase() + report.status.slice(1)}
            </span>
            {report.isThreadReport && (
              <span className="inline-flex items-center gap-1 text-[0.65rem] font-semibold px-2 py-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 text-emerald-400">
                Campus Thread
              </span>
            )}
            <span className="text-white font-semibold text-sm capitalize">{report.reason}</span>
          </div>
          <span className="text-[#4B5563] text-xs shrink-0">{formatDate(report.createdAt)}</span>
        </div>

        {/* Description */}
        {report.description && (
          <p className="text-[#9CA3AF] text-sm leading-relaxed line-clamp-2">{report.description}</p>
        )}

        {report.isThreadReport && (
          <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] px-3.5 py-3 flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[0.65rem] font-semibold uppercase tracking-wide text-[#4B5563]">
                Thread nickname
              </p>
              <div className="flex items-center gap-2 min-w-0">
                <img
                  src={getAvatarUrl(
                    report.threadAvatarSeed || "default",
                    report.threadAvatarOptions || {}
                  )}
                  alt=""
                  className="w-6 h-6 rounded-full object-cover shrink-0 bg-white/[0.04]"
                />
                <p className="text-emerald-400 text-xs font-semibold truncate">
                  {report.threadNickname || report.threadHandle || "Unknown"}
                </p>
              </div>
            </div>
            {report.threadGif ? (
              <div className="flex flex-col gap-1">
                <div
                  className="w-[min(14rem,65vw)] max-h-40 max-w-full overflow-hidden rounded-lg border border-white/[0.08] bg-black/20"
                  style={{ aspectRatio: gifAspectRatio(report.threadGif) }}
                >
                  <AnimatedGif
                    animatedUrl={
                      report.threadGif.animatedUrl || report.threadGif.url
                    }
                    stillUrl={
                      report.threadGif.previewUrl || report.threadGif.url
                    }
                    fallbackUrl={report.threadGif.url}
                    alt="Reported GIF"
                    className="h-full w-full"
                    mediaClassName="h-full w-full object-contain"
                  />
                </div>
                <a
                  href={report.threadGif.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-400 hover:text-emerald-300 text-[0.65rem] break-all underline underline-offset-2"
                >
                  {report.threadGif.url}
                </a>
              </div>
            ) : (
              <p className="text-[#D1D5DB] text-xs leading-relaxed line-clamp-3">
                {report.threadPreview || "Message unavailable"}
              </p>
            )}
            {report.threadReportCount > 0 && (
              <p className="text-[0.65rem] text-[#6B7280] mt-0.5">
                {report.threadReportCount} distinct{" "}
                {report.threadReportCount === 1 ? "report" : "reports"}
              </p>
            )}
            {report.threadAutoHidden && !report.threadDeletedByAdmin && (
              <span className="self-start mt-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-amber-400">
                Auto-hidden pending review
              </span>
            )}
            {report.threadAutoHideDismissed &&
              !report.threadAutoHidden &&
              !report.threadDeletedByAdmin && (
                <span className="self-start mt-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-emerald-400">
                  Auto-hide restored
                </span>
              )}
            {report.threadDeletedByUser && (
              <span className="self-start mt-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-red-400">
                Deleted by user
              </span>
            )}
            {report.threadDeletedByAdmin && (
              <span className="self-start mt-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-red-400">
                Removed by moderator
              </span>
            )}
            {report.actionTaken === "thread_message_removed" && (
              <span className="self-start mt-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-emerald-400">
                Action taken: message removed
              </span>
            )}
            {report.actionTaken === "thread_auto_hide_dismissed" && (
              <span className="self-start mt-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-emerald-400">
                Action taken: auto-hide restored
              </span>
            )}
            {report.threadRemovedReason && (
              <p className="text-[0.65rem] text-[#6B7280]">
                Moderator reason: {report.threadRemovedReason}
              </p>
            )}
            {report.threadDeletedByAdmin && report.threadRemovedBy && (
              <p className="text-[0.65rem] text-[#6B7280]">
                Removed by {report.threadRemovedBy}
                {report.threadRemovedAt
                  ? ` · ${formatDate(report.threadRemovedAt)}`
                  : ""}
              </p>
            )}
            {report.threadMessageDeleted &&
              !report.threadDeletedByUser &&
              !report.threadDeletedByAdmin && (
                <span className="self-start mt-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[0.6rem] font-semibold text-red-400">
                  Message deleted
                </span>
              )}
          </div>
        )}

        <ReportGifEvidence
          snapshots={report.gifSnapshots}
          urls={report.gifUrls}
          showPreviews={!report.isThreadReport || !report.threadGif}
        />

        {/* Emails */}
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-white/[0.03] rounded-xl px-3 py-2.5">
            <p className="text-[#4B5563] text-[0.65rem] font-semibold uppercase tracking-wide mb-0.5">Reporter</p>
            <p className="text-[#D1D5DB] text-xs font-medium truncate">{report.reporter?.email ?? "—"}</p>
          </div>
          <div className="bg-white/[0.03] rounded-xl px-3 py-2.5">
            <p className="text-[#4B5563] text-[0.65rem] font-semibold uppercase tracking-wide mb-0.5">Reported</p>
            <p className="text-[#D1D5DB] text-xs font-medium truncate">{report.reported?.email ?? "—"}</p>
          </div>
        </div>

        {/* View context action */}
        {report.isThreadReport && (
          <div className="flex items-center gap-3 flex-wrap">
            <button
              onClick={() => setThreadOpen(true)}
              className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.08] cursor-pointer transition-all"
            >
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-3.5 h-3.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
              </svg>
              View Thread Context
            </button>
            <button
              onClick={() => setBulkOpen(true)}
              className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 hover:bg-red-500/20 cursor-pointer transition-all"
            >
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-3.5 h-3.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
              Remove recent messages
            </button>
          </div>
        )}

        {!report.isThreadReport && (isPending || (report.conversationRetainUntil && new Date(report.conversationRetainUntil) > new Date())) && (
          <div className="flex items-center gap-3 flex-wrap">
            <button
              onClick={() => setChatOpen(true)}
              className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.08] cursor-pointer transition-all"
            >
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-3.5 h-3.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
              </svg>
              View Chat
            </button>
            {!isPending && report.conversationRetainUntil && (
              <span className="text-xs text-[#6B7280]">
                Available for {Math.max(1, Math.ceil((new Date(report.conversationRetainUntil) - new Date()) / (1000 * 60 * 60 * 24)))} days
              </span>
            )}
          </div>
        )}

        {/* Actions — only for pending */}
        {isPending && (
          <>
            <div className="flex items-center gap-2 flex-wrap">

              {/* Mark Reviewed */}
              <button
                disabled={!!loadingAction}
                onClick={() => patchReport("reviewed")}
                className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 hover:bg-emerald-500/20 cursor-pointer transition-all disabled:opacity-50"
              >
                {loadingAction === "reviewed" ? <Spinner /> : (
                  <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-3.5 h-3.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                )}
                Mark Reviewed
              </button>

              {/* Dismiss */}
              {confirmDismiss ? (
                <div className="flex items-center gap-2 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
                  <span className="text-red-400 text-xs">Delete messages too?</span>
                  <button
                    disabled={!!loadingAction}
                    onClick={() => patchReport("dismissed")}
                    className="text-xs font-bold text-red-400 hover:text-red-300 cursor-pointer bg-transparent border-none disabled:opacity-50"
                  >
                    {loadingAction === "dismissed" ? "…" : "Yes, dismiss"}
                  </button>
                  <button onClick={() => setConfirmDismiss(false)}
                    className="text-xs text-[#6B7280] hover:text-white cursor-pointer bg-transparent border-none">
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  disabled={!!loadingAction}
                  onClick={() => setConfirmDismiss(true)}
                  className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 hover:bg-red-500/20 cursor-pointer transition-all disabled:opacity-50"
                >
                  <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-3.5 h-3.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                  Dismiss
                </button>
              )}
            </div>

            {/* Ban section */}
            <div className="flex items-center gap-3 flex-wrap pt-1 border-t border-white/[0.05]">
              <span className="text-[#6B7280] text-xs font-medium">Ban reported user:</span>
              {[
                { label: "1 Day", duration: "1d" },
                { label: "1 Week", duration: "7d" },
                { label: "Permanent", duration: "permanent" },
              ].map(({ label, duration }) => (
                <button
                  key={duration}
                  disabled={!!loadingAction}
                  onClick={() => {
                    setBanDuration(duration);
                    setBanModalOpen(true);
                  }}
                  className={`text-xs font-semibold px-3 py-1.5 rounded-lg border cursor-pointer transition-all disabled:opacity-50 ${
                    duration === "permanent"
                      ? "bg-red-500/10 border-red-500/20 text-red-400 hover:bg-red-500/20"
                      : "bg-white/[0.04] border-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.08]"
                  }`}
                >
                  {loadingAction === `ban-${duration}` ? "…" : label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Chat modal */}
      {chatOpen && (
        <ChatModal
          conversationId={report.conversationId}
          onClose={() => setChatOpen(false)}
          authenticatedFetch={authenticatedFetch}
        />
      )}

      {/* Thread report context modal */}
      {threadOpen && report.threadMessageId && (
        <ThreadReportModal
          messageId={report.threadMessageId}
          onClose={() => setThreadOpen(false)}
          onRefresh={onRefresh}
          authenticatedFetch={authenticatedFetch}
        />
      )}

      {/* Ban user with reason modal */}
      {banModalOpen && (
        <BanModal
          user={{
            _id: report.reported?._id ?? report.reported,
            email: report.reported?.email ?? "Reported user",
          }}
          initialDuration={banDuration}
          defaultReason={`Reported for ${report.reason}`}
          isLoading={!!loadingAction}
          authenticatedFetch={authenticatedFetch}
          onClose={() => setBanModalOpen(false)}
          onConfirm={async (duration, reason, removalOptions) => {
            await banUser(duration, reason, removalOptions);
            setBanModalOpen(false);
          }}
        />
      )}

      {bulkOpen && (
        <BulkRemoveModal
          user={{
            _id: report.reported?._id ?? report.reported,
            email: report.reported?.email ?? "Reported user",
          }}
          authenticatedFetch={authenticatedFetch}
          onClose={() => setBulkOpen(false)}
          onRemoved={() => onRefresh?.()}
        />
      )}
    </>
  );
}

function ReportsTab({ authenticatedFetch }) {
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");

  const fetchReports = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/admin/reports`, {
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to load reports");
      setReports(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [authenticatedFetch]);

  useEffect(() => { fetchReports(); }, [fetchReports]);

  const filtered = filter === "all" ? reports : reports.filter((r) => r.status === filter);

  return (
    <div className="p-6 md:p-8 flex flex-col gap-5">
      {/* Filter bar */}
      <div className="flex items-center gap-2 flex-wrap">
        {STATUS_FILTERS.map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer transition-all ${
              filter === f
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400"
                : "bg-white/[0.03] border-white/[0.07] text-[#6B7280] hover:text-white hover:bg-white/[0.06]"
            }`}
          >
            {f.charAt(0).toUpperCase() + f.slice(1)}
            {f !== "all" && (
              <span className="ml-1.5 text-[0.6rem] opacity-70">
                {reports.filter((r) => r.status === f).length}
              </span>
            )}
          </button>
        ))}
        <button
          onClick={fetchReports}
          className="ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#6B7280] hover:text-white border border-white/[0.07] hover:bg-white/[0.06] cursor-pointer transition-all bg-transparent"
        >
          <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-3.5 h-3.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          Refresh
        </button>
      </div>

      {/* Content */}
      {loading && <LoadingCenter />}
      {error && <ErrorCenter message={error} onRetry={fetchReports} />}
      {!loading && !error && filtered.length === 0 && (
        <div className="flex flex-col items-center justify-center py-20 gap-3">
          <svg fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" className="w-10 h-10 text-[#374151]">
            <path strokeLinecap="round" strokeLinejoin="round"
              d="M3 6a3 3 0 013-3h10a1 1 0 01.8 1.6L14.25 8l2.55 3.4A1 1 0 0116 13H6a1 1 0 00-1 1v3a1 1 0 11-2 0V6z" />
          </svg>
          <p className="text-[#4B5563] text-sm">No {filter === "all" ? "" : filter} reports found.</p>
        </div>
      )}
      {!loading && !error && filtered.map((report) => (
        <ReportCard
          key={report._id}
          report={report}
          onRefresh={fetchReports}
          authenticatedFetch={authenticatedFetch}
        />
      ))}
    </div>
  );
}

// ── Users tab ─────────────────────────────────────────────────────────────────

// Flag icon SVG helper
function FlagIcon({ className = "w-3.5 h-3.5" }) {
  return (
    <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className={className}>
      <path strokeLinecap="round" strokeLinejoin="round"
        d="M3 6a3 3 0 013-3h10a1 1 0 01.8 1.6L14.25 8l2.55 3.4A1 1 0 0116 13H6a1 1 0 00-1 1v3a1 1 0 11-2 0V6z" />
    </svg>
  );
}

function formatDuration(d) {
  if (d === "1d") return "1 Day";
  if (d === "7d") return "1 Week";
  if (d === "permanent") return "Permanent";
  return d;
}

// Modal: reports filed against a user
function UserReportsModal({ userId, authenticatedFetch, onClose }) {
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/admin/users/${userId}/reports`, { headers: authHeaders() });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to load reports");
      setReports(data);
    } catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }, [userId, authenticatedFetch]);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="bg-[#111418] border border-white/[0.08] rounded-2xl p-6 max-w-md w-full mx-4 flex flex-col gap-4 shadow-2xl max-h-[80vh]" style={{ fontFamily: "'Sora', sans-serif" }}>
        <div className="flex items-center justify-between shrink-0">
          <p className="text-white font-semibold text-sm">Reports Against User</p>
          <button onClick={onClose} className="text-[#6B7280] hover:text-white p-1.5 rounded-lg hover:bg-white/[0.05] border-none bg-transparent cursor-pointer">
            <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
        <div className="overflow-y-auto flex flex-col gap-3" style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(255,255,255,0.06) transparent" }}>
          {loading && <LoadingCenter />}
          {error && <ErrorCenter message={error} onRetry={load} />}
          {!loading && !error && reports.length === 0 && (
            <p className="text-center text-[#4B5563] text-sm py-8">No reports filed against this user.</p>
          )}
          {!loading && !error && reports.map((r) => (
            <div key={r._id} className="bg-white/[0.03] border border-white/[0.06] rounded-xl px-4 py-3 flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-white text-xs font-semibold capitalize">{r.reason}</span>
                <span className="text-[#4B5563] text-[0.65rem]">{formatDate(r.createdAt)}</span>
              </div>
              {r.description && <p className="text-[#9CA3AF] text-xs leading-relaxed">{r.description}</p>}
              <p className="text-[#4B5563] text-[0.65rem]">By: {r.reporter?.email ?? "unknown"}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// Modal: specify ban duration and reason
function BanModal({
  user,
  initialDuration = "1d",
  defaultReason = "",
  isLoading,
  onClose,
  onConfirm,
  authenticatedFetch,
}) {
  const [duration, setDuration] = useState(initialDuration);
  const [reason, setReason] = useState(defaultReason);
  const [error, setError] = useState("");
  const [removeRecentMessages, setRemoveRecentMessages] = useState(false);
  const [removalWindow, setRemovalWindow] = useState("24h");
  const [removalPreview, setRemovalPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState("");

  const PRESET_REASONS = [
    "Violation of community guidelines",
    "Harassment or bullying",
    "Inappropriate content",
    "Spamming / Advertising",
    "Impersonation",
  ];

  // Dry-run count only. Nothing is removed until the ban is confirmed.
  useEffect(() => {
    if (!removeRecentMessages || !authenticatedFetch || !user?._id) {
      setRemovalPreview(null);
      setPreviewError("");
      return undefined;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setPreviewing(true);
      setPreviewError("");
      try {
        const res = await authenticatedFetch(
          `${API_BASE_URL}/admin/users/${user._id}/thread-messages/remove`,
          {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ window: removalWindow, dryRun: true }),
          }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || "Failed to count messages");
        if (!cancelled) setRemovalPreview(data);
      } catch (err) {
        if (!cancelled) setPreviewError(err.message);
      } finally {
        if (!cancelled) setPreviewing(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [removeRecentMessages, removalWindow, authenticatedFetch, user?._id]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    try {
      await onConfirm(
        duration,
        reason.trim() || undefined,
        removeRecentMessages ? { window: removalWindow } : null
      );
    } catch (err) {
      setError(err.message || "Failed to ban user");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div
        className="bg-[#111418] border border-white/[0.08] rounded-2xl p-6 max-w-md w-full flex flex-col gap-5 shadow-2xl"
        style={{ fontFamily: "'Sora', sans-serif" }}
      >
        <div className="flex items-center justify-between shrink-0">
          <div>
            <h3 className="text-white font-semibold text-base">Ban User</h3>
            <p className="text-[#6B7280] text-xs mt-0.5 truncate max-w-[280px]">
              {user.email}
            </p>
          </div>
          <button
            onClick={onClose}
            disabled={isLoading}
            className="text-[#6B7280] hover:text-white p-1.5 rounded-lg hover:bg-white/[0.05] border-none bg-transparent cursor-pointer transition-colors disabled:opacity-50"
          >
            <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-4 h-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-xs rounded-xl px-3.5 py-2.5">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {/* Duration selection */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-[#9CA3AF] uppercase tracking-wider">
              Duration
            </label>
            <div className="grid grid-cols-3 gap-2">
              {[
                { label: "1 Day", val: "1d" },
                { label: "1 Week", val: "7d" },
                { label: "Permanent", val: "permanent" },
              ].map(({ label, val }) => (
                <button
                  type="button"
                  key={val}
                  onClick={() => setDuration(val)}
                  className={`text-xs font-semibold py-2 px-3 rounded-xl border transition-all cursor-pointer ${
                    duration === val
                      ? val === "permanent"
                        ? "bg-red-500/20 border-red-500/50 text-red-400 shadow-sm shadow-red-500/10"
                        : "bg-emerald-500/20 border-emerald-500/50 text-emerald-400 shadow-sm shadow-emerald-500/10"
                      : "bg-white/[0.03] border-white/[0.07] text-[#9CA3AF] hover:bg-white/[0.06] hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Ban reason */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-[#9CA3AF] uppercase tracking-wider">
              Ban Reason
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Violation of community guidelines"
              maxLength={200}
              disabled={isLoading}
              className="w-full px-3.5 py-2.5 text-xs text-white bg-white/[0.04] border border-white/[0.08] rounded-xl outline-none transition-all placeholder-[#4B5563] focus:border-emerald-500 focus:bg-white/[0.06] disabled:opacity-50"
            />
            {/* Quick preset chips */}
            <div className="flex flex-wrap gap-1.5 mt-1">
              {PRESET_REASONS.map((preset) => (
                <button
                  type="button"
                  key={preset}
                  onClick={() => setReason(preset)}
                  className="text-[0.65rem] font-medium px-2 py-1 rounded-lg bg-white/[0.03] border border-white/[0.06] text-[#9CA3AF] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          {/* Helper note */}
          <p className="text-[0.68rem] text-[#6B7280] leading-relaxed">
            This reason will be displayed to the user when they attempt to log in.
          </p>

          {/* Optional Campus Thread cleanup. Unchecked by default. */}
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3 flex flex-col gap-2.5">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={removeRecentMessages}
                onChange={(e) => setRemoveRecentMessages(e.target.checked)}
                disabled={isLoading}
                className="mt-0.5 accent-red-500"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-xs font-semibold text-[#D1D5DB]">
                  Also remove this user&apos;s recent Campus Thread messages
                </span>
                <span className="text-[0.65rem] text-[#6B7280] leading-relaxed">
                  Removes up to 500 messages. The ban still applies if cleanup fails.
                </span>
              </span>
            </label>

            {removeRecentMessages && (
              <div className="flex flex-col gap-1.5">
                <label className="text-[0.65rem] font-semibold text-[#9CA3AF] uppercase tracking-wider">
                  Remove messages from
                </label>
                <select
                  value={removalWindow}
                  onChange={(e) => setRemovalWindow(e.target.value)}
                  disabled={isLoading}
                  className="w-full px-3 py-2 text-xs text-white bg-white/[0.04] border border-white/[0.08] rounded-lg outline-none focus:border-red-500/40 disabled:opacity-50"
                >
                  <option value="1h">Last 1 hour</option>
                  <option value="24h">Last 24 hours</option>
                  <option value="72h">Last 72 hours</option>
                  <option value="all">All remaining messages</option>
                </select>
                <p className="text-[0.65rem] text-[#6B7280]">
                  {previewing
                    ? "Counting messages…"
                    : previewError
                      ? previewError
                      : removalPreview
                        ? removalPreview.matchedCount === 0
                          ? "No thread messages match this window."
                          : `${removalPreview.removeCount} message${removalPreview.removeCount === 1 ? "" : "s"} will be removed${
                              removalPreview.capped
                                ? ` (capped at ${removalPreview.cap})`
                                : ""
                            }.`
                        : "Select a window to preview the count."}
                </p>
              </div>
            )}
          </div>

          {/* Action buttons */}
          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/[0.06]">
            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              className="text-xs font-semibold px-4 py-2 rounded-xl text-[#9CA3AF] hover:text-white hover:bg-white/[0.05] transition-colors cursor-pointer border-none bg-transparent disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isLoading}
              className="text-xs font-semibold px-4 py-2 rounded-xl bg-red-500/20 border border-red-500/30 text-red-400 hover:bg-red-500/30 transition-all cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
            >
              {isLoading ? (
                <>
                  <span className="animate-spin inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full" />
                  Banning…
                </>
              ) : (
                "Confirm Ban"
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Modal: ban history for a user
function BanHistoryModal({ user, onClose }) {
  const history = [...(user.banHistory ?? [])].reverse();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="bg-[#111418] border border-white/[0.08] rounded-2xl p-6 max-w-md w-full mx-4 flex flex-col gap-4 shadow-2xl max-h-[80vh]" style={{ fontFamily: "'Sora', sans-serif" }}>
        <div className="flex items-center justify-between shrink-0">
          <p className="text-white font-semibold text-sm">Ban History</p>
          <button onClick={onClose} className="text-[#6B7280] hover:text-white p-1.5 rounded-lg hover:bg-white/[0.05] border-none bg-transparent cursor-pointer">
            <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
        <div className="overflow-y-auto flex flex-col gap-3" style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(255,255,255,0.06) transparent" }}>
          {history.length === 0 && (
            <p className="text-center text-[#4B5563] text-sm py-8">No previous bans.</p>
          )}
          {history.map((b, i) => (
            <div key={i} className="bg-white/[0.03] border border-white/[0.06] rounded-xl px-4 py-3 flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-3">
                <span className={`text-xs font-semibold ${b.duration === "permanent" ? "text-red-400" : "text-amber-400"}`}>{formatDuration(b.duration)}</span>
                <span className="text-[#4B5563] text-[0.65rem]">{formatDate(b.bannedAt)}</span>
              </div>
              {b.reason && (
                <p className="text-[#9CA3AF] text-xs leading-relaxed bg-black/20 rounded-lg px-2.5 py-1.5 border border-white/[0.04]">
                  <span className="text-[#6B7280] font-medium mr-1.5">Reason:</span>
                  {b.reason}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function BanActions({ user, currentUserId, onAction, loadingId, authenticatedFetch }) {
  const [open, setOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedDuration, setSelectedDuration] = useState("1d");
  const isSelf = user._id === currentUserId;
  const isLoading = loadingId === user._id;

  // Never show actions for self or other admins
  if (isSelf || user.isAdmin) return <span className="text-[#374151] text-xs">—</span>;

  if (user.isBanned) {
    return (
      <button
        disabled={isLoading}
        onClick={() => onAction(user._id, "unban")}
        className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 hover:bg-emerald-500/20 cursor-pointer transition-all disabled:opacity-50"
      >
        {isLoading ? "…" : "Unban"}
      </button>
    );
  }

  return (
    <>
      <div className="relative">
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.08] cursor-pointer transition-all"
        >
          {isLoading ? "…" : "Ban"}
          {!isLoading && (
            <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-3 h-3">
              <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
            </svg>
          )}
        </button>
        {open && (
          <div className="absolute right-0 top-full mt-1 z-30 bg-[#1a1f26] border border-white/[0.10] rounded-xl shadow-2xl overflow-hidden min-w-[140px]">
            {[
              { label: "Ban 1 Day",    duration: "1d" },
              { label: "Ban 1 Week",   duration: "7d" },
              { label: "Ban Permanent", duration: "permanent" },
            ].map(({ label, duration }) => (
              <button
                key={duration}
                onClick={() => {
                  setOpen(false);
                  setSelectedDuration(duration);
                  setModalOpen(true);
                }}
                className={`w-full text-left text-xs font-medium px-4 py-2.5 transition-colors cursor-pointer border-none bg-transparent ${
                  duration === "permanent"
                    ? "text-red-400 hover:bg-red-500/10"
                    : "text-[#D1D5DB] hover:bg-white/[0.06]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {/* Offence helper */}
        {(() => {
          const count = user.banHistory?.length ?? 0;
          if (count === 0) return <span className="text-[#4B5563] text-[0.6rem] mt-0.5">First offence</span>;
          if (count === 1) return <span className="text-yellow-500 text-[0.6rem] mt-0.5">2nd offence</span>;
          if (count === 2) return <span className="text-amber-400 text-[0.6rem] mt-0.5">3rd offence</span>;
          return <span className="text-red-400 text-[0.6rem] mt-0.5">Repeat offender</span>;
        })()}
      </div>

      {modalOpen && (
        <BanModal
          user={user}
          initialDuration={selectedDuration}
          isLoading={isLoading}
          authenticatedFetch={authenticatedFetch}
          onClose={() => setModalOpen(false)}
          onConfirm={async (duration, reason, removalOptions) => {
            await onAction(user._id, "ban", duration, reason, removalOptions);
            setModalOpen(false);
          }}
        />
      )}
    </>
  );
}

// Mute a user in Campus Thread, with the same optional recent-message cleanup
// offered by the account-ban dialog.
function ThreadMuteModal({
  user,
  authenticatedFetch,
  isLoading,
  onClose,
  onConfirm,
}) {
  const [duration, setDuration] = useState("24h");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [removeRecentMessages, setRemoveRecentMessages] = useState(false);
  const [removalWindow, setRemovalWindow] = useState("24h");
  const [removalPreview, setRemovalPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState("");

  const durations = [
    { label: "15 min", value: "15m" },
    { label: "1 hour", value: "1h" },
    { label: "24 hours", value: "24h" },
    { label: "7 days", value: "7d" },
  ];

  useEffect(() => {
    if (!removeRecentMessages || !authenticatedFetch || !user?._id) {
      setRemovalPreview(null);
      setPreviewError("");
      return undefined;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setPreviewing(true);
      setPreviewError("");
      try {
        const res = await authenticatedFetch(
          `${API_BASE_URL}/admin/users/${user._id}/thread-messages/remove`,
          {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ window: removalWindow, dryRun: true }),
          }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || "Failed to count messages");
        if (!cancelled) setRemovalPreview(data);
      } catch (err) {
        if (!cancelled) setPreviewError(err.message);
      } finally {
        if (!cancelled) setPreviewing(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [removeRecentMessages, removalWindow, authenticatedFetch, user?._id]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    try {
      await onConfirm(
        duration,
        reason.trim() || undefined,
        removeRecentMessages ? { window: removalWindow } : null
      );
    } catch (err) {
      setError(err.message || "Failed to mute user");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div
        className="bg-[#111418] border border-white/[0.08] rounded-2xl p-6 max-w-md w-full flex flex-col gap-5 shadow-2xl"
        style={{ fontFamily: "'Sora', sans-serif" }}
      >
        <div className="flex items-center justify-between shrink-0">
          <div>
            <h3 className="text-white font-semibold text-base">Mute in Campus Thread</h3>
            <p className="text-[#6B7280] text-xs mt-0.5 truncate max-w-[280px]">
              {user.email}
            </p>
          </div>
          <button
            onClick={onClose}
            disabled={isLoading}
            className="text-[#6B7280] hover:text-white p-1.5 rounded-lg hover:bg-white/[0.05] border-none bg-transparent cursor-pointer transition-colors disabled:opacity-50"
          >
            <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-4 h-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-xs rounded-xl px-3.5 py-2.5">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-[#9CA3AF] uppercase tracking-wider">
              Duration
            </label>
            <div className="grid grid-cols-4 gap-2">
              {durations.map(({ label, value }) => (
                <button
                  type="button"
                  key={value}
                  onClick={() => setDuration(value)}
                  className={`text-xs font-semibold py-2 px-1 rounded-xl border transition-all cursor-pointer ${
                    duration === value
                      ? "bg-amber-500/20 border-amber-500/50 text-amber-400"
                      : "bg-white/[0.03] border-white/[0.07] text-[#9CA3AF] hover:bg-white/[0.06] hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-[#9CA3AF] uppercase tracking-wider">
              Note (optional)
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Shown to moderators only"
              maxLength={200}
              disabled={isLoading}
              className="w-full px-3.5 py-2.5 text-xs text-white bg-white/[0.04] border border-white/[0.08] rounded-xl outline-none transition-all placeholder-[#4B5563] focus:border-amber-500 focus:bg-white/[0.06] disabled:opacity-50"
            />
          </div>

          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3 flex flex-col gap-2.5">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={removeRecentMessages}
                onChange={(e) => setRemoveRecentMessages(e.target.checked)}
                disabled={isLoading}
                className="mt-0.5 accent-red-500"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-xs font-semibold text-[#D1D5DB]">
                  Also remove this user&apos;s recent Campus Thread messages
                </span>
                <span className="text-[0.65rem] text-[#6B7280] leading-relaxed">
                  Removes up to 500 messages. The mute still applies if cleanup fails.
                </span>
              </span>
            </label>

            {removeRecentMessages && (
              <div className="flex flex-col gap-1.5">
                <select
                  value={removalWindow}
                  onChange={(e) => setRemovalWindow(e.target.value)}
                  disabled={isLoading}
                  className="w-full px-3 py-2 text-xs text-white bg-white/[0.04] border border-white/[0.08] rounded-lg outline-none focus:border-red-500/40 disabled:opacity-50"
                >
                  <option value="1h">Last 1 hour</option>
                  <option value="24h">Last 24 hours</option>
                  <option value="72h">Last 72 hours</option>
                  <option value="all">All remaining messages</option>
                </select>
                <p className="text-[0.65rem] text-[#6B7280]">
                  {previewing
                    ? "Counting messages…"
                    : previewError
                      ? previewError
                      : removalPreview
                        ? removalPreview.matchedCount === 0
                          ? "No thread messages match this window."
                          : `${removalPreview.removeCount} message${removalPreview.removeCount === 1 ? "" : "s"} will be removed${
                              removalPreview.capped
                                ? ` (capped at ${removalPreview.cap})`
                                : ""
                            }.`
                        : "Select a window to preview the count."}
                </p>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/[0.06]">
            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              className="text-xs font-semibold px-4 py-2 rounded-xl text-[#9CA3AF] hover:text-white hover:bg-white/[0.05] transition-colors cursor-pointer border-none bg-transparent disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isLoading}
              className="text-xs font-semibold px-4 py-2 rounded-xl bg-amber-500/20 border border-amber-500/30 text-amber-400 hover:bg-amber-500/30 transition-all cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
            >
              {isLoading ? "Muting…" : "Confirm Mute"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Campus Thread per-user restrictions. Shown next to the normal ban menu so
// moderators can mute someone without banning the whole account.
function ThreadActions({ user, onAction, loadingId, authenticatedFetch }) {
  const [muteOpen, setMuteOpen] = useState(false);
  const isLoading = loadingId === user._id;
  const isMuted =
    user.threadMutedUntil && new Date(user.threadMutedUntil).getTime() > Date.now();

  if (user.isAdmin) return null;

  return (
    <>
      <div className="flex items-center gap-1.5 flex-wrap mt-1">
        <button
          type="button"
          disabled={isLoading}
          onClick={() => {
            onAction(
              user._id,
              user.threadBanned ? "thread-unban" : "thread-ban"
            ).catch(() => {});
          }}
          className={`text-[0.62rem] font-semibold px-2 py-1 rounded-lg border cursor-pointer transition-all disabled:opacity-50 ${
            user.threadBanned
              ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400 hover:bg-emerald-500/20"
              : "bg-white/[0.03] border-white/[0.07] text-[#9CA3AF] hover:text-red-400 hover:border-red-500/20"
          }`}
        >
          {isLoading ? "…" : user.threadBanned ? "Thread unban" : "Thread ban"}
        </button>

        {!user.threadBanned && (
          <button
            type="button"
            disabled={isLoading}
            onClick={() => {
              if (isMuted) {
                onAction(user._id, "thread-unmute").catch(() => {});
              } else {
                setMuteOpen(true);
              }
            }}
            className={`text-[0.62rem] font-semibold px-2 py-1 rounded-lg border cursor-pointer transition-all disabled:opacity-50 ${
              isMuted
                ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400 hover:bg-emerald-500/20"
                : "bg-white/[0.03] border-white/[0.07] text-[#9CA3AF] hover:text-amber-400 hover:border-amber-500/20"
            }`}
          >
            {isMuted ? "Unmute" : "Mute"}
          </button>
        )}
      </div>

      {muteOpen && (
        <ThreadMuteModal
          user={user}
          authenticatedFetch={authenticatedFetch}
          isLoading={isLoading}
          onClose={() => setMuteOpen(false)}
          onConfirm={async (duration, reason, removalOptions) => {
            await onAction(
              user._id,
              "thread-mute",
              duration,
              reason,
              removalOptions
            );
            setMuteOpen(false);
          }}
        />
      )}
    </>
  );
}

// Inline table cell: clickable report count
function ReportCell({ user, authenticatedFetch }) {
  const [open, setOpen] = useState(false);
  const rc = user.reportCount ?? 0;
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className={`flex items-center gap-1 text-xs font-medium border-none bg-transparent cursor-pointer ${
          rc === 0 ? "text-[#4B5563] cursor-default" : rc >= 3 ? "text-red-400" : "text-yellow-400"
        }`}
      >
        {rc === 0 ? <span>—</span> : <><FlagIcon />{rc}</>}
      </button>
      {open && <UserReportsModal userId={user._id} authenticatedFetch={authenticatedFetch} onClose={() => setOpen(false)} />}
    </>
  );
}

// Inline table cell: clickable ban history count
function BanHistoryCell({ user }) {
  const [open, setOpen] = useState(false);
  const count = user.banHistory?.length ?? 0;
  return (
    <>
      <button
        onClick={() => count > 0 && setOpen(true)}
        className={`flex items-center gap-1 text-xs font-medium border-none bg-transparent ${
          count === 0 ? "text-[#4B5563] cursor-default" : "text-amber-400 cursor-pointer"
        }`}
      >
        {count === 0 ? "—" : `${count} ban${count > 1 ? "s" : ""}`}
      </button>
      {open && <BanHistoryModal user={user} onClose={() => setOpen(false)} />}
    </>
  );
}

function UserRowSkeleton() {
  return (
    <tr className="animate-pulse border-b border-white/[0.05]">
      {["w-48", "w-28", "w-24", "w-10", "w-20", "w-12", "w-16", "w-16"].map((w, i) => (
        <td key={i} className="px-4 py-3.5">
          <div className={`h-3.5 ${w} bg-white/[0.06] rounded`} />
        </td>
      ))}
    </tr>
  );
}

function UserStatusBadge({ user }) {
  if (!user.isBanned) {
    return <span className="text-emerald-400 text-xs font-medium">Active</span>;
  }
  if (!user.banExpiresAt) {
    return (
      <div className="flex flex-col gap-0.5">
        <span className="text-red-400 text-xs font-medium">Permanently banned</span>
        {user.banReason && (
          <span className="text-[#9CA3AF] text-[0.68rem] truncate max-w-[170px]" title={user.banReason}>
            {user.banReason}
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-amber-400 text-xs font-medium">
        Banned until {new Date(user.banExpiresAt).toLocaleDateString("en-GB", {
          day: "2-digit", month: "short", year: "numeric",
        })}
      </span>
      {user.banReason && (
        <span className="text-[#9CA3AF] text-[0.68rem] truncate max-w-[170px]" title={user.banReason}>
          {user.banReason}
        </span>
      )}
    </div>
  );
}

// Mobile card for a single user
function UserCard({ user, currentUserId, onAction, loadingId, authenticatedFetch }) {
  const [reportsOpen, setReportsOpen] = useState(false);
  const [banHistOpen, setBanHistOpen] = useState(false);
  const rc = user.reportCount ?? 0;
  const banCount = user.banHistory?.length ?? 0;

  return (
    <>
      <div className="bg-[#111418] border border-white/[0.07] rounded-xl p-4 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5 min-w-0">
            <p className="text-white text-sm font-medium truncate">{user.email}</p>
            {user.nickname && (
              <p className="text-emerald-400/80 text-xs font-medium truncate">{user.nickname}</p>
            )}
            <p className="text-[#4B5563] text-xs">
              Joined {new Date(user.createdAt).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {user.isVerified ? (
              <span className="flex items-center gap-1 text-emerald-400 text-xs font-medium">
                <svg fill="currentColor" viewBox="0 0 20 20" className="w-3.5 h-3.5">
                  <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                </svg>
                Verified
              </span>
            ) : (
              <span className="text-[#6B7280] text-xs">Unverified</span>
            )}
            {user.isAdmin && (
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">Admin</span>
            )}
          </div>
        </div>

        {/* Report & ban count badges */}
        <div className="flex items-center gap-3">
          <button
            onClick={() => setReportsOpen(true)}
            className={`flex items-center gap-1 text-xs font-medium border-none bg-transparent cursor-pointer ${
              rc === 0 ? "text-[#4B5563]" : rc >= 3 ? "text-red-400" : "text-yellow-400"
            }`}
          >
            <FlagIcon />
            {rc === 0 ? "No reports" : `${rc} report${rc > 1 ? "s" : ""}`}
          </button>
          {banCount > 0 && (
            <button
              onClick={() => setBanHistOpen(true)}
              className="flex items-center gap-1 text-xs font-medium text-amber-400 border-none bg-transparent cursor-pointer"
            >
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-3.5 h-3.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
              </svg>
              {banCount} ban{banCount > 1 ? "s" : ""}
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <UserStatusBadge user={user} />
          <BanActions
            user={user}
            currentUserId={currentUserId}
            onAction={onAction}
            loadingId={loadingId}
            authenticatedFetch={authenticatedFetch}
          />
        </div>
        <ThreadActions
          user={user}
          onAction={onAction}
          loadingId={loadingId}
          authenticatedFetch={authenticatedFetch}
        />
      </div>

      {reportsOpen && <UserReportsModal userId={user._id} authenticatedFetch={authenticatedFetch} onClose={() => setReportsOpen(false)} />}
      {banHistOpen && <BanHistoryModal user={user} onClose={() => setBanHistOpen(false)} />}
    </>
  );
}

function UsersTab({ authenticatedFetch }) {
  const { userId: currentUserId } = useAuth();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [loadingId, setLoadingId] = useState("");

  const fetchUsers = useCallback(async (query = "") => {
    setLoading(true);
    setError("");
    try {
      const url = query
        ? `${API_BASE_URL}/admin/users?search=${encodeURIComponent(query)}`
        : `${API_BASE_URL}/admin/users`;
      const res = await authenticatedFetch(url, { headers: authHeaders() });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to load users");
      setUsers(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [authenticatedFetch]);

  // Initial load
  useEffect(() => { fetchUsers(); }, [fetchUsers]);

  // Debounced search
  useEffect(() => {
    const t = setTimeout(() => { fetchUsers(search); }, 400);
    return () => clearTimeout(t);
  }, [search, fetchUsers]);

  const handleAction = async (userId, action, duration, reason, removalOptions) => {
    setLoadingId(userId);
    try {
      let url;
      let body;
      const removalFields = removalOptions
        ? {
            removeRecentMessages: true,
            removalWindow: removalOptions.window,
            removalReason: reason,
          }
        : {};

      if (action === "thread-ban" || action === "thread-unban") {
        url = `${API_BASE_URL}/admin/users/${userId}/thread-ban`;
        body = JSON.stringify({
          banned: action === "thread-ban",
          ...removalFields,
        });
      } else if (action === "thread-mute") {
        url = `${API_BASE_URL}/admin/users/${userId}/thread-mute`;
        body = JSON.stringify({
          muted: true,
          duration: duration || "24h",
          reason,
          ...removalFields,
        });
      } else if (action === "thread-unmute") {
        url = `${API_BASE_URL}/admin/users/${userId}/thread-mute`;
        body = JSON.stringify({ muted: false });
      } else {
        url = `${API_BASE_URL}/admin/users/${userId}/${action}`;
        body =
          action === "ban"
            ? JSON.stringify({ duration, reason, ...removalFields })
            : undefined;
      }

      const res = await authenticatedFetch(url, {
        method: "PATCH",
        headers: authHeaders(),
        body,
      });
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.message || `Failed to ${action} user`);
      }
      // Update the row in-place without refetching
      const updated = await res.json();
      setUsers((prev) => prev.map((u) => (u._id === userId ? { ...u, ...updated } : u)));
    } catch (err) {
      console.error(err);
      throw err;
    } finally {
      setLoadingId("");
    }
  };

  return (
    <div className="p-6 md:p-8 flex flex-col gap-5">
      {/* Top bar */}
      <div className="flex items-center gap-3 flex-wrap">
        {/* Search */}
        <div className="relative flex-1 min-w-[200px]">
          <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"
            className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#4B5563] pointer-events-none">
            <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            type="text"
            placeholder="Search by email or nickname…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl pl-9 pr-4 py-2 text-sm text-white placeholder-[#4B5563] outline-none focus:border-emerald-500/40 transition-colors"
          />
        </div>
        {!loading && !error && (
          <span className="text-[#6B7280] text-xs shrink-0">
            {users.length} {users.length === 1 ? "user" : "users"}
          </span>
        )}
        <button
          onClick={() => fetchUsers(search)}
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-[#6B7280] hover:text-white border border-white/[0.07] hover:bg-white/[0.06] cursor-pointer transition-all bg-transparent"
        >
          <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" className="w-3.5 h-3.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          Refresh
        </button>
      </div>

      {error && <ErrorCenter message={error} onRetry={() => fetchUsers(search)} />}

      {/* Desktop table */}
      {!error && (
        <div className="hidden md:block overflow-x-auto rounded-xl border border-white/[0.07]">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-white/[0.06] bg-white/[0.02]">
                {["Email", "Nickname", "Joined", "Verified", "Status", "Reports", "Ban History", "Actions"].map((h) => (
                  <th key={h} className="text-left text-[0.65rem] font-semibold tracking-widest text-[#4B5563] uppercase px-4 py-3">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 5 }).map((_, i) => <UserRowSkeleton key={i} />)}
              {!loading && users.length === 0 && (
                <tr>
                  <td colSpan={8} className="text-center text-[#4B5563] text-sm py-12">
                    {search ? `No users found matching "${search}"` : "No users found."}
                  </td>
                </tr>
              )}
              {!loading && users.map((user) => (
                <tr key={user._id} className="border-b border-white/[0.04] hover:bg-white/[0.02] transition-colors">
                  <td className="px-4 py-3.5">
                    <div className="flex items-center gap-2">
                      <span className="text-white font-medium truncate max-w-[220px]">{user.email}</span>
                      {user.isAdmin && (
                        <span className="text-[0.6rem] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 uppercase tracking-wide">Admin</span>
                      )}
                    </div>
                  </td>
                  {/* Nickname column */}
                  <td className="px-4 py-3.5">
                    {user.nickname
                      ? <span className="text-emerald-400/80 text-xs font-medium">{user.nickname}</span>
                      : <span className="text-[#374151] text-xs">—</span>
                    }
                  </td>
                  <td className="px-4 py-3.5 text-[#6B7280] text-xs whitespace-nowrap">
                    {new Date(user.createdAt).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}
                  </td>
                  <td className="px-4 py-3.5">
                    {user.isVerified ? (
                      <svg fill="currentColor" viewBox="0 0 20 20" className="w-4 h-4 text-emerald-400">
                        <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                      </svg>
                    ) : (
                      <svg fill="currentColor" viewBox="0 0 20 20" className="w-4 h-4 text-red-400">
                        <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                      </svg>
                    )}
                  </td>
                  <td className="px-4 py-3.5">
                    <UserStatusBadge user={user} />
                  </td>
                  <td className="px-4 py-3.5">
                    <ReportCell user={user} authenticatedFetch={authenticatedFetch} />
                  </td>
                  <td className="px-4 py-3.5">
                    <BanHistoryCell user={user} />
                  </td>
                  <td className="px-4 py-3.5">
                    <BanActions
                      user={user}
                      currentUserId={currentUserId}
                      onAction={handleAction}
                      loadingId={loadingId}
                      authenticatedFetch={authenticatedFetch}
                    />
                    <ThreadActions
                      user={user}
                      onAction={handleAction}
                      loadingId={loadingId}
                      authenticatedFetch={authenticatedFetch}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Mobile cards */}
      {!error && (
        <div className="flex md:hidden flex-col gap-3">
          {loading && Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="bg-[#111418] border border-white/[0.07] rounded-xl p-4 animate-pulse flex flex-col gap-3">
              <div className="h-4 w-48 bg-white/[0.06] rounded" />
              <div className="h-3 w-24 bg-white/[0.04] rounded" />
              <div className="h-3 w-20 bg-white/[0.04] rounded" />
            </div>
          ))}
          {!loading && users.length === 0 && (
            <p className="text-center text-[#4B5563] text-sm py-12">
              {search ? `No users found matching "${search}"` : "No users found."}
            </p>
          )}
          {!loading && users.map((user) => (
            <UserCard
              key={user._id}
              user={user}
              currentUserId={currentUserId}
              onAction={handleAction}
              loadingId={loadingId}
              authenticatedFetch={authenticatedFetch}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ── Feedback tab ──────────────────────────────────────────────────────────────

function FeedbackTab({ authenticatedFetch }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/admin/feedback`, { headers: authHeaders() });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to load feedback");
      setItems(data);
    } catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }, [authenticatedFetch]);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="p-6 md:p-8 flex flex-col gap-6 max-w-3xl w-full mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-white font-bold text-lg tracking-tight">User Feedback</h2>
          {!loading && !error && (
            <p className="text-[#4B5563] text-xs mt-0.5">
              {items.length === 0 ? "No feedback yet" : `${items.length} piece${items.length !== 1 ? "s" : ""} of feedback`}
            </p>
          )}
        </div>
        <button
          onClick={load}
          className="flex items-center gap-1.5 text-xs text-[#6B7280] hover:text-white border border-white/[0.08] px-3 py-1.5 rounded-lg bg-transparent cursor-pointer hover:bg-white/[0.05] transition-colors"
        >
          <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-3.5 h-3.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          Refresh
        </button>
      </div>

      {loading && (
        <div className="flex flex-col gap-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="animate-pulse bg-[#111418] border border-white/[0.07] rounded-xl p-4 flex flex-col gap-3">
              <div className="h-3 w-28 bg-white/[0.06] rounded" />
              <div className="h-3 w-full bg-white/[0.04] rounded" />
              <div className="h-3 w-3/4 bg-white/[0.04] rounded" />
              <div className="h-2.5 w-24 bg-white/[0.03] rounded" />
            </div>
          ))}
        </div>
      )}
      {error && <ErrorCenter message={error} onRetry={load} />}
      {!loading && !error && items.length === 0 && (
        <div className="flex flex-col items-center justify-center py-20 gap-3">
          <svg fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" className="w-10 h-10 text-[#374151]">
            <path strokeLinecap="round" strokeLinejoin="round"
              d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-3 3-3-3z" />
          </svg>
          <p className="text-[#4B5563] text-sm">No feedback yet.</p>
        </div>
      )}
      {!loading && !error && items.map((item) => (
        <div key={item._id} className="bg-[#111418] border border-white/[0.07] rounded-xl px-5 py-4 flex flex-col gap-2 hover:border-white/[0.12] transition-colors">
          <div className="flex items-center justify-between gap-3">
            <span className="text-white font-semibold text-sm">{item.username}</span>
            <span className="text-[#4B5563] text-[0.65rem] shrink-0">{formatDate(item.createdAt)}</span>
          </div>
          <p className="text-[#9CA3AF] text-sm leading-relaxed whitespace-pre-wrap">{item.comment}</p>
        </div>
      ))}
    </div>
  );
}

// ── Sidebar ───────────────────────────────────────────────────────────────────

function AdminSidebar({ activeTab, setActiveTab, onBackToApp, controlsOn, controlsOnTitle }) {
  return (
    <aside
      className="hidden md:flex w-[220px] min-w-[220px] bg-[#111418] border-r border-white/[0.06] flex-col p-5 gap-4"
      style={{ fontFamily: "'Sora', sans-serif" }}
    >
      <div className="flex items-center gap-2.5 mb-1">
        <div className="w-8 h-8 bg-emerald-500 rounded-lg flex items-center justify-center shrink-0">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <path d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
              stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <div className="flex flex-col leading-tight">
          <span className="text-white font-semibold text-sm tracking-tight">G-Chat</span>
          <span className="text-[#6B7280] text-[0.6rem] font-normal">Admin Panel</span>
        </div>
      </div>

      <p className="text-[0.6rem] font-semibold tracking-widest text-[#4B5563] pl-1 uppercase">Navigation</p>

      <nav className="flex flex-col gap-0.5">
        {NAV_ITEMS.map((item) => {
          const active = activeTab === item.id;
          const showOn = item.id === "controls" && controlsOn;
          return (
            <button key={item.id} onClick={() => setActiveTab(item.id)}
              title={showOn ? controlsOnTitle : undefined}
              className={`flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-medium cursor-pointer text-left w-full border-none transition-all duration-200 ${
                active ? "bg-emerald-500/10 text-emerald-400 font-semibold" : "bg-transparent text-[#6B7280] hover:bg-white/[0.04] hover:text-white"
              }`}>
              {item.icon}
              {item.label}
              {showOn && (
                <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 text-[0.58rem] font-bold tracking-wide text-amber-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" aria-hidden="true" />
                  ON
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex-1" />

      <button onClick={onBackToApp}
        className="flex items-center gap-2 bg-transparent border-none text-[#6B7280] text-sm cursor-pointer px-3 py-2.5 rounded-xl hover:bg-white/[0.04] hover:text-white transition-all duration-200 text-left w-full">
        <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4 shrink-0">
          <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
        </svg>
        Back to app
      </button>
    </aside>
  );
}

// ── Mobile tab bar ────────────────────────────────────────────────────────────

function MobileTabBar({ activeTab, setActiveTab, controlsOn, controlsOnTitle }) {
  return (
    <div className="flex md:hidden bg-[#111418] border-b border-white/[0.06]">
      {NAV_ITEMS.map((item) => {
        const active = activeTab === item.id;
        const showOn = item.id === "controls" && controlsOn;
        return (
          <button key={item.id} onClick={() => setActiveTab(item.id)}
            title={showOn ? controlsOnTitle : undefined}
            aria-label={showOn ? `${item.label}, on` : undefined}
            className={`flex-1 flex flex-col items-center gap-1 py-3 text-[0.65rem] font-semibold border-none cursor-pointer transition-all duration-200 ${
              active ? "text-emerald-400 border-b-2 border-emerald-500 bg-emerald-500/5" : "text-[#6B7280] bg-transparent hover:text-white"
            }`}>
            {item.icon}
            <span className="flex items-center gap-1">
              {item.label}
              {showOn && (
                <span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-400" aria-hidden="true" />
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function Admin() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { logout, authenticatedFetch } = useAuth();
  const { socket } = useSocket();
  const { enabled: maintenanceOn } = useMaintenance();

  // ── Controls nav "ON" indicator ────────────────────────────────────────────
  // Maintenance comes from the shared MaintenanceContext, which already stays
  // live via the global `maintenance-updated` socket event and its poll. The
  // Campus Thread flags are fetched once here so admins on any dashboard tab
  // can see admin-only posting; the cards themselves still mount only on the
  // Controls tab.
  const [adminOnlyOn, setAdminOnlyOn] = useState(false);
  const controlsChannelRef = useRef(null);
  const threadStatusInFlightRef = useRef(false);
  const threadSettingsVersionRef = useRef(0);

  const refreshThreadAdminOnly = useCallback(async () => {
    if (threadStatusInFlightRef.current) return;
    threadStatusInFlightRef.current = true;
    const version = threadSettingsVersionRef.current;
    try {
      const res = await authenticatedFetch(
        `${API_BASE_URL}/admin/thread/settings`,
        { headers: authHeaders() }
      );
      const data = await res.json();
      if (!res.ok) return;
      // A newer live update landed while this GET was in flight; don't let the
      // older snapshot win.
      if (threadSettingsVersionRef.current !== version) return;
      setAdminOnlyOn(data.adminOnly === true);
    } catch {
      // Indicator only: keep the last known value if this refresh fails.
    } finally {
      threadStatusInFlightRef.current = false;
    }
  }, [authenticatedFetch]);

  // Seed on dashboard load, and refresh when the admin returns to this tab or
  // the socket reconnects (it may have missed a change while offline).
  useEffect(() => {
    refreshThreadAdminOnly();
    const onFocus = () => refreshThreadAdminOnly();
    const onVisibility = () => {
      if (document.visibilityState === "visible") refreshThreadAdminOnly();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refreshThreadAdminOnly]);

  useEffect(() => {
    if (!socket) return undefined;
    const onSettingsUpdated = (payload) => {
      if (typeof payload?.adminOnly === "boolean") {
        threadSettingsVersionRef.current += 1;
        setAdminOnlyOn(payload.adminOnly);
      }
    };
    // Skip the initial connect (mount already fetched); only refetch after a
    // reconnect, which may have missed broadcasts while disconnected.
    let connectedOnce = socket.connected;
    const onConnect = () => {
      if (connectedOnce) refreshThreadAdminOnly();
      connectedOnce = true;
    };
    socket.on("thread-settings-updated", onSettingsUpdated);
    socket.on("connect", onConnect);
    return () => {
      socket.off("thread-settings-updated", onSettingsUpdated);
      socket.off("connect", onConnect);
    };
  }, [socket, refreshThreadAdminOnly]);

  // Mirror admin-only changes between dashboard tabs of the same browser with
  // no extra requests. (No polling; nothing leaves the browser.)
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return undefined;
    const channel = new BroadcastChannel("gchat-admin-controls");
    channel.onmessage = (event) => {
      const data = event.data;
      if (
        data?.type === "thread-settings" &&
        typeof data.adminOnly === "boolean"
      ) {
        threadSettingsVersionRef.current += 1;
        setAdminOnlyOn(data.adminOnly);
      }
    };
    controlsChannelRef.current = channel;
    return () => {
      controlsChannelRef.current = null;
      channel.close();
    };
  }, []);

  const handleThreadSettingsChange = useCallback((data) => {
    const next = data?.adminOnly === true;
    threadSettingsVersionRef.current += 1;
    setAdminOnlyOn(next);
    try {
      controlsChannelRef.current?.postMessage({
        type: "thread-settings",
        adminOnly: next,
      });
    } catch {
      // Cross-tab sync is best-effort.
    }
  }, []);

  const controlsOn = maintenanceOn || adminOnlyOn;
  const controlsOnTitle = [
    maintenanceOn ? "Maintenance mode is ON" : null,
    adminOnlyOn ? "Admin-only posting is ON" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  // The selected tab is mirrored in the URL (?tab=controls) so a refresh or a
  // deep link, such as the maintenance banner's "Manage" button, opens the same
  // tab — including when the link is clicked while the dashboard is already
  // mounted. Updates use replace so the browser back button still leaves the
  // dashboard, exactly as it did when the tab was local state only.
  const requestedTab = searchParams.get("tab");
  const activeTab = NAV_ITEMS.some((item) => item.id === requestedTab)
    ? requestedTab
    : "overview";

  const selectTab = (tabId) => {
    setSearchParams(tabId === "overview" ? {} : { tab: tabId }, { replace: true });
  };

  const handleBackToApp = () => navigate("/chat-landing");
  const handleLogout = () => { logout(); navigate("/login"); };

  const renderTab = () => {
    switch (activeTab) {
      case "overview":  return <OverviewTab authenticatedFetch={authenticatedFetch} />;
      case "reports":   return <ReportsTab  authenticatedFetch={authenticatedFetch} />;
      case "users":     return <UsersTab    authenticatedFetch={authenticatedFetch} />;
      case "feedback":  return <FeedbackTab authenticatedFetch={authenticatedFetch} />;
      case "controls":  return (
        <ControlsTab
          authenticatedFetch={authenticatedFetch}
          onSettingsChange={handleThreadSettingsChange}
        />
      );
      default:          return null;
    }
  };

  return (
    <div className="flex h-screen bg-[#0D0F12] text-white overflow-hidden" style={{ fontFamily: "'Sora', sans-serif" }}>
      <AdminSidebar
        activeTab={activeTab}
        setActiveTab={selectTab}
        onBackToApp={handleBackToApp}
        controlsOn={controlsOn}
        controlsOnTitle={controlsOnTitle}
      />

      <div className="flex-1 flex flex-col overflow-hidden">
        <MobileTabBar
          activeTab={activeTab}
          setActiveTab={selectTab}
          controlsOn={controlsOn}
          controlsOnTitle={controlsOnTitle}
        />

        <header className="hidden md:flex items-center justify-between px-8 py-4 border-b border-white/[0.06] bg-[#0D0F12] shrink-0">
          <div>
            <h1 className="text-white font-bold text-xl tracking-tight">
              {NAV_ITEMS.find((n) => n.id === activeTab)?.label}
            </h1>
            <p className="text-[#4B5563] text-xs mt-0.5">Admin Dashboard</p>
          </div>
          <button onClick={handleLogout}
            className="flex items-center gap-2 text-sm text-[#6B7280] hover:text-white transition-colors px-3 py-2 rounded-lg hover:bg-white/[0.05] border-none bg-transparent cursor-pointer">
            <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4">
              <path strokeLinecap="round" strokeLinejoin="round"
                d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
            </svg>
            Logout
          </button>
        </header>

        <main className="flex-1 overflow-y-auto">
          {renderTab()}
        </main>
      </div>

      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link href="https://fonts.googleapis.com/css2?family=Sora:wght@400;600;700&display=swap" rel="stylesheet" />
    </div>
  );
}
