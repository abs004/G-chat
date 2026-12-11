import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { getAvatarUrl } from "../../utils/avatarUtils.js";

/**
 * Shared incoming friend-request UI.
 *
 * - `variant="inline"` is the existing 1v1 chat banner (unchanged markup).
 * - `variant="popup"` is the Campus Thread overlay. It reuses the same
 *   nickname/actions and calls the same `respond-friend-request` flow.
 */
export default function IncomingFriendRequest({
  nickname,
  avatarSeed = "default",
  avatarOptions = {},
  onAccept,
  onDecline,
  onDismiss = null,
  variant = "inline",
  moreCount = 0,
  busy = false,
}) {
  const cardRef = useRef(null);

  useEffect(() => {
    if (variant !== "popup" || !onDismiss) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") onDismiss();
    };
    // Dismiss on an outside tap/click without swallowing the interaction, so
    // long-press menus and profile cards keep working underneath.
    const onPointerDown = (event) => {
      if (cardRef.current && !cardRef.current.contains(event.target)) {
        onDismiss();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [variant, onDismiss]);

  const actions = (
    <div className="flex items-center gap-2 w-full sm:w-auto">
      <button
        type="button"
        onClick={onDecline}
        disabled={busy}
        className="flex-1 sm:flex-none min-h-[44px] px-4 py-3 rounded-xl bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] text-xs font-semibold hover:bg-white/[0.09] transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Decline
      </button>
      <button
        type="button"
        onClick={onAccept}
        disabled={busy}
        className="flex-1 sm:flex-none min-h-[44px] px-4 py-3 rounded-xl bg-emerald-500 text-[#04110C] text-xs font-semibold hover:bg-emerald-400 transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? "Sending…" : "Accept"}
      </button>
    </div>
  );

  if (variant === "inline") {
    return (
      <div className="shrink-0 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 px-3 sm:px-6 py-2.5 bg-emerald-500/[0.06] border-b border-emerald-500/15">
        <p className="flex-1 text-xs text-[#9CA3AF] leading-snug">
          <span className="font-semibold text-white">
            {nickname || "Your partner"}
          </span>{" "}
          wants to be friends
        </p>
        {actions}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center sm:justify-end p-3 sm:p-6 pointer-events-none">
      <div
        ref={cardRef}
        role="dialog"
        aria-label="Friend request from Campus Thread"
        className="pointer-events-auto relative w-full sm:w-[360px] max-w-[calc(100vw-1.5rem)] rounded-2xl border border-white/[0.08] bg-[#111418] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-4 shadow-2xl"
      >
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close friend request"
            className="absolute right-2.5 top-2.5 border-none bg-transparent p-1 text-[#6B7280] hover:text-white cursor-pointer"
          >
            <X size={16} />
          </button>
        )}

        <div className="flex items-start gap-3 pr-6">
          <img
            src={getAvatarUrl(avatarSeed, avatarOptions)}
            alt=""
            className="h-11 w-11 shrink-0 rounded-xl object-cover"
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs leading-snug text-[#9CA3AF]">
              <span className="font-semibold text-white">
                {nickname || "Someone"}
              </span>{" "}
              wants to be your friend from Campus Thread
            </p>
            {moreCount > 0 && (
              <p className="mt-1 text-[0.65rem] font-medium text-emerald-400">
                +{moreCount} more {moreCount === 1 ? "request" : "requests"}
              </p>
            )}
          </div>
        </div>

        <div className="mt-3">{actions}</div>
      </div>
    </div>
  );
}
