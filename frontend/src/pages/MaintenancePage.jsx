import { Link } from "react-router-dom";
import { Wrench } from "lucide-react";

/** Ambient dots — mirrors the style used in ChatLanding.jsx */
function AmbientDots() {
  const dots = [
    { cx: "8%",  cy: "15%", r: 3,   delay: 0,   dur: 5   },
    { cx: "88%", cy: "12%", r: 2,   delay: 1.5, dur: 4.5 },
    { cx: "20%", cy: "60%", r: 4,   delay: 0.8, dur: 6   },
    { cx: "70%", cy: "75%", r: 2.5, delay: 2,   dur: 5   },
    { cx: "92%", cy: "45%", r: 3,   delay: 0.3, dur: 5.5 },
    { cx: "50%", cy: "88%", r: 2,   delay: 1.2, dur: 4   },
    { cx: "5%",  cy: "80%", r: 3.5, delay: 2.5, dur: 6   },
    { cx: "78%", cy: "28%", r: 2,   delay: 0.6, dur: 5   },
    { cx: "35%", cy: "8%",  r: 2.5, delay: 1.8, dur: 4.5 },
    { cx: "60%", cy: "50%", r: 3,   delay: 0.4, dur: 5.5 },
    { cx: "15%", cy: "40%", r: 2,   delay: 2.2, dur: 4   },
    { cx: "45%", cy: "30%", r: 2,   delay: 1,   dur: 6.5 },
  ];

  return (
    <svg className="absolute inset-0 w-full h-full pointer-events-none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id="mDotGrad" cx="50%" cy="50%" r="50%">
          <stop offset="0%"   stopColor="#10B981" stopOpacity="0.8" />
          <stop offset="100%" stopColor="#10B981" stopOpacity="0"   />
        </radialGradient>
      </defs>
      {dots.map((d, i) => (
        <circle key={i} cx={d.cx} cy={d.cy} r={d.r} fill="url(#mDotGrad)">
          <animate attributeName="opacity" values="0.15;0.7;0.15" dur={`${d.dur}s`} begin={`${d.delay}s`} repeatCount="indefinite" />
          <animate attributeName="r"       values={`${d.r};${d.r * 2};${d.r}`}       dur={`${d.dur}s`} begin={`${d.delay}s`} repeatCount="indefinite" />
        </circle>
      ))}
    </svg>
  );
}

const formatEta = (eta) => {
  if (!eta) return null;
  const date = new Date(eta);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

/**
 * Shown to non-admin users while maintenance mode is on.
 * Safe to render without auth; unauthenticated visitors get a staff-login link.
 */
export default function MaintenancePage({
  message,
  eta,
  showStaffLogin = false,
}) {
  const displayMessage =
    (message && String(message).trim()) ||
    "G-Chat is undergoing scheduled maintenance. We're working hard to improve your experience.";
  const etaText = formatEta(eta);

  return (
    <div
      className="min-h-screen bg-[#0D0F12] text-white relative overflow-hidden flex items-center justify-center"
      style={{ fontFamily: "'Sora', sans-serif" }}
    >
      <AmbientDots />

      <div className="relative z-10 flex flex-col items-center text-center px-6 max-w-md">
        {/* Logo */}
        <img src="/logo.png" alt="G-Chat" className="h-16 w-auto mb-8" />

        {/* Wrench icon */}
        <div className="w-20 h-20 rounded-2xl bg-emerald-500/10 flex items-center justify-center mb-6 border border-emerald-500/20">
          <Wrench className="w-12 h-12 text-emerald-400 animate-pulse" />
        </div>

        {/* Heading */}
        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight mb-4">
          We'll be right back
        </h1>

        {/* Subtitle */}
        <p className="text-[#9CA3AF] text-sm sm:text-base leading-relaxed mb-6">
          {displayMessage}
        </p>

        {/* Status — only shown for a future ETA; otherwise show only the message */}
        {etaText && (
          <div className="flex items-center gap-2 bg-white/[0.04] border border-white/[0.08] rounded-xl px-5 py-3">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse inline-block shrink-0" />
            <span className="text-[#9CA3AF] text-sm">
              Expected back: {etaText}
            </span>
          </div>
        )}

        {showStaffLogin && (
          <Link
            to="/login"
            className="mt-6 text-[#6B7280] hover:text-emerald-400 text-xs no-underline transition-colors"
          >
            Staff login
          </Link>
        )}
      </div>

      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link href="https://fonts.googleapis.com/css2?family=Sora:wght@400;600;700;800&display=swap" rel="stylesheet" />
    </div>
  );
}
