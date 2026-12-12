import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAuth } from "../../context/AuthContext.jsx";
import { getAvatarUrl } from "../../utils/avatarUtils.js";
import { CornerDownLeft, ShieldAlert, Trash2 } from "lucide-react";
import { ALLOWED_REACTIONS, reactionLabel } from "../../constants/reactions.js";
import AnimatedGif from "../common/AnimatedGif.jsx";
import BotAvatar from "./BotAvatar.jsx";

const SWIPE_THRESHOLD = 60;
const SWIPE_MAX_TRANSLATE = 40;

/** Collapses [{ emoji, mine }] into one chip per emoji with a count. */
const groupReactions = (reactions) => {
  const groups = new Map();

  for (const reaction of Array.isArray(reactions) ? reactions : []) {
    const emoji = reaction?.emoji;
    if (!emoji) continue;

    const group = groups.get(emoji) || { emoji, count: 0, mine: false };
    // Campus Thread sends aggregated counts; 1v1 sends one entry per reactor.
    // Support both so the same chip component serves each surface.
    const increment =
      Number.isFinite(Number(reaction.count)) && Number(reaction.count) > 0
        ? Number(reaction.count)
        : 1;
    group.count += increment;
    if (reaction.mine) group.mine = true;
    groups.set(emoji, group);
  }

  return [...groups.values()];
};

/**
 * Compact chips under a bubble. Tapping the user's own chip removes it;
 * tapping any other adds/changes to that emoji.
 */
const ReactionChips = ({ message, onReact, align = "start" }) => {
  const groups = groupReactions(message.reactions);
  if (groups.length === 0) return null;

  return (
    <div
      className={`flex flex-wrap gap-1 ${align === "end" ? "justify-end" : "justify-start"}`}
    >
      {groups.map(({ emoji, count, mine }) => (
        <button
          key={emoji}
          type="button"
          onClick={() => onReact?.(message._id, mine ? null : emoji)}
          aria-pressed={mine}
          aria-label={`${reactionLabel(emoji)} reaction, ${count} ${
            count === 1 ? "person" : "people"
          }${mine ? ", including you" : ""}. ${
            mine ? "Tap to remove your reaction." : "Tap to add this reaction."
          }`}
          className={`inline-flex min-h-[24px] items-center gap-1 rounded-full border px-2 py-0.5 leading-none transition-colors cursor-pointer ${
            mine
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
              : "border-white/[0.08] bg-white/[0.05] text-[#9CA3AF] hover:bg-white/[0.09]"
          }`}
        >
          <span className="text-[13px] leading-none">{emoji}</span>
          {count > 1 && (
            <span className="text-[0.65rem] font-semibold">{count}</span>
          )}
        </button>
      ))}
    </div>
  );
};

/** One row/button inside the shared action sheet or the thread context menu. */
const ActionMenuButton = ({ action, compact = false }) => {
  const tone =
    action.tone === "danger"
      ? compact
        ? "text-red-400 hover:bg-red-500/10"
        : "bg-red-500/10 hover:bg-red-500/20 text-red-400"
      : compact
        ? "text-[#E5E7EB] hover:bg-white/[0.06]"
        : "bg-white/[0.05] hover:bg-white/[0.08] text-white";

  return (
    <button
      type="button"
      role={compact ? "menuitem" : undefined}
      onClick={action.onSelect}
      className={
        compact
          ? `flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors border-none cursor-pointer ${tone}`
          : `w-full flex items-center justify-center gap-2 py-3.5 rounded-xl text-sm font-semibold transition-colors border-none cursor-pointer ${tone}`
      }
    >
      {compact && action.icon}
      <span>{action.label}</span>
    </button>
  );
};

/**
 * The six quick reactions at the top of the action sheet (44px targets).
 * Compact mode is used inside the narrower desktop context menu, where three
 * columns fit without shrinking the targets too far below 44px.
 */
const QuickReactions = ({ myReaction, onPick, compact = false }) => (
  <div
    role="group"
    aria-label="React to message"
    className={`grid gap-1.5 ${compact ? "grid-cols-3" : "grid-cols-6"}`}
  >
    {ALLOWED_REACTIONS.map((emoji) => {
      const active = myReaction === emoji;

      return (
        <button
          key={emoji}
          type="button"
          onClick={() => onPick(emoji)}
          aria-pressed={active}
          aria-label={
            active
              ? `Remove ${reactionLabel(emoji)} reaction`
              : `React with ${reactionLabel(emoji)}`
          }
          className={`flex min-w-0 items-center justify-center rounded-xl border text-xl transition-colors cursor-pointer ${
            compact ? "h-10" : "h-11"
          } ${
            active
              ? "border-emerald-500/50 bg-emerald-500/20"
              : "border-white/[0.08] bg-white/[0.05] hover:bg-white/[0.09]"
          }`}
        >
          {emoji}
        </button>
      );
    })}
  </div>
);

/**
 * Renders a GIF message inside a reserved aspect-ratio box so the timeline does
 * not shift when the image loads. Falls back to a readable error state.
 */
const GifContent = ({ gif }) => {
  const [failed, setFailed] = useState(false);

  const width = Number(gif?.width) > 0 ? Number(gif.width) : 4;
  const height = Number(gif?.height) > 0 ? Number(gif.height) : 3;

  return (
    <div
      className="relative w-[min(240px,68vw)] max-w-full overflow-hidden rounded-2xl bg-black/40 border border-white/[0.06]"
      style={{ aspectRatio: `${width} / ${height}` }}
    >
      {!gif?.url || failed ? (
        <div className="absolute inset-0 flex items-center justify-center px-3 text-center text-xs text-[#9CA3AF]">
          GIF couldn&apos;t load
        </div>
      ) : (
        <AnimatedGif
          animatedUrl={gif.animatedUrl || gif.url}
          stillUrl={gif.previewUrl || gif.url}
          fallbackUrl={gif.url}
          alt="GIF"
          className="h-full w-full"
          mediaClassName="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
};

/**
 * A single chat message bubble with reply support.
 * - Desktop: shows a reply button on hover
 * - Mobile: swipe right to trigger reply
 */
const MessageBubble = ({
  message,
  isOwn,
  showNickname,
  partnerAvatarSeed,
  partnerAvatarOptions,
  partnerNickname,
  onReply,
  unsendMessage,
  onReact,
  replyDisabled = false,
  botMode = false,
  // Thread-only additions. The 1v1 chat leaves these at their defaults so its
  // long-press sheet and hover controls keep working exactly as before.
  onOpenProfile = null,
  menuActions = null,
  actionMenuLayout = "sheet",
  keyboardMenu = false,
  disableTextSelection = false,
  onMenuOpenChange = null,
  menuCloseSignal = 0,
  unsendLabel = "Delete",
}) => {
  const { avatarSeed, avatarOptions } = useAuth();
  const formatTime = (dateStr) =>
    new Date(dateStr).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  // ── Swipe state ─────────────────────────────────────────────────────────────
  const [swipeX, setSwipeX] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const touchStartX = useRef(null);
  const touchStartY = useRef(null);
  const swipeTriggered = useRef(false);

  const onTouchStart = (e) => {
    touchStartX.current = e.touches[0].clientX;
    touchStartY.current = e.touches[0].clientY;
    swipeTriggered.current = false;
    setIsSwiping(false);
  };

  const onTouchMove = (e) => {
    if (touchStartX.current === null) return;
    const dx = e.touches[0].clientX - touchStartX.current;
    const dy = e.touches[0].clientY - touchStartY.current;

    // Only track horizontal swipes (ignore scroll)
    if (Math.abs(dy) > Math.abs(dx)) return;

    if (dx > 0) {
      setIsSwiping(true);
      const clamped = Math.min(dx, SWIPE_MAX_TRANSLATE);
      setSwipeX(clamped);

      if (dx >= SWIPE_THRESHOLD && !swipeTriggered.current && !replyDisabled) {
        swipeTriggered.current = true;
        onReply?.(message);
      }
    }
  };

  const onTouchEnd = () => {
    setSwipeX(0);
    setIsSwiping(false);
    touchStartX.current = null;
    touchStartY.current = null;
  };

  // ── Moderation state and menu gating ────────────────────────────────────────
  // Moderator-removed messages are rendered from server-shaped data. Regular
  // users receive no content at all (placeholder only); admins receive the
  // original body plus a dimmed evidence badge.
  const isModerated = message.moderated === true;
  const isAutoHidden = isModerated && message.autoHidden === true;
  const showAutoHiddenPlaceholder =
    isAutoHidden && message.adminView !== true;
  const showAutoHiddenOriginal = isAutoHidden && message.adminView === true;
  const showRemovedPlaceholder =
    isModerated && message.adminView !== true && !isAutoHidden;
  const showRemovedOriginal =
    isModerated && message.adminView === true && !isAutoHidden;
  const showDimmedOriginal =
    showRemovedOriginal || showAutoHiddenOriginal;
  const interactionsDisabled = botMode || isModerated;

  // Only rows created while admin-only posting was on carry this flag. It is
  // shown to every viewer, independent of whether the author is still an admin.
  const adminModeBadge =
    message.postedInAdminOnly === true ? (
      <span
        className="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[0.58rem] font-semibold text-amber-400"
        aria-label="Posted during admin-only mode"
      >
        Admin
      </span>
    ) : null;

  // Thread menus are opt-in. The same sheet is reused, but on desktop it is
  // rendered as a cursor-positioned menu instead of the 1v1 bottom sheet.
  const canOpenMenu = !botMode && !isModerated;
  const contextMenuEnabled = !botMode && (canOpenMenu || disableTextSelection);
  const myReaction =
    (Array.isArray(message.reactions) ? message.reactions : []).find(
      (reaction) => reaction?.mine
    )?.emoji || null;

  // ── Long press / context menu state ─────────────────────────────────────────
  const [showActionSheet, setShowActionSheet] = useState(false);
  const [menuPoint, setMenuPoint] = useState(null);
  const [menuPosition, setMenuPosition] = useState(null);
  const pressTimer = useRef(null);
  const menuRef = useRef(null);
  const lastMenuCloseSignalRef = useRef(menuCloseSignal);

  const clearPressTimer = () => {
    if (pressTimer.current) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };

  const openActionMenu = (point = null) => {
    setMenuPoint(point);
    setMenuPosition(point);
    setShowActionSheet(true);
    onMenuOpenChange?.(true);
  };

  const closeActionMenu = () => {
    setShowActionSheet(false);
    onMenuOpenChange?.(false);
  };

  // The row can unmount while its menu is open (message filtered, thread page
  // left). Make sure the page does not stay stuck thinking a menu is open.
  // Only a row whose own menu was open reports the close, so an unrelated row
  // unmounting cannot unpause the thread popup over another open menu.
  useEffect(() => {
    if (!showActionSheet) return undefined;
    return () => onMenuOpenChange?.(false);
  }, [showActionSheet, onMenuOpenChange]);

  // The page can ask every row to drop its menu (for example after a report
  // succeeds). This also releases the friend-request popup queue pause.
  useEffect(() => {
    if (menuCloseSignal === lastMenuCloseSignalRef.current) return;
    lastMenuCloseSignalRef.current = menuCloseSignal;
    setShowActionSheet(false);
    onMenuOpenChange?.(false);
  }, [menuCloseSignal, onMenuOpenChange]);

  const handleTouchStart = (e) => {
    // Swipe-to-reply stays available for normal messages, but not on the
    // moderator placeholder.
    if (!botMode && !isModerated) onTouchStart(e);
    if (!canOpenMenu) return;
    // Interactive controls (avatar, nickname, reaction chips, links, inputs)
    // keep their normal tap behaviour instead of starting a long press.
    if (
      disableTextSelection &&
      e.target?.closest?.(
        "button, a, input, textarea, select, [role='button']"
      )
    ) {
      return;
    }

    clearPressTimer();
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      openActionMenu(null);
    }, 500);
  };

  const handleTouchMove = (e) => {
    if (!botMode && !isModerated) onTouchMove(e);
    // Any finger movement cancels the long-press, so list scrolling wins.
    clearPressTimer();
  };

  const handleTouchEnd = (e) => {
    if (!botMode && !isModerated) onTouchEnd(e);
    clearPressTimer();
  };

  const handleContextMenu = (e) => {
    // Suppress the browser menu only on the bubble. Thread menus open at the
    // cursor; the 1v1 sheet keeps its existing bottom-sheet behaviour.
    e.preventDefault();
    if (!canOpenMenu) return;
    openActionMenu(
      actionMenuLayout === "context"
        ? { x: e.clientX, y: e.clientY }
        : null
    );
  };

  const handleBubbleKeyDown = (e) => {
    if (!keyboardMenu || !canOpenMenu) return;
    const wantsMenu =
      e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
    if (!wantsMenu) return;

    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    openActionMenu(
      actionMenuLayout === "context"
        ? {
            x: rect.left + Math.min(rect.width, 48),
            y: rect.bottom - 4,
          }
        : null
    );
  };

  const handleOpenProfile = (event) => {
    if (!onOpenProfile) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const hasPointer = Boolean(event.clientX || event.clientY);
    onOpenProfile(
      message,
      hasPointer
        ? { x: event.clientX, y: event.clientY }
        : { x: rect.left, y: rect.bottom }
    );
  };

  const useContextPosition =
    actionMenuLayout === "context" &&
    Boolean(menuPoint) &&
    typeof window !== "undefined" &&
    window.matchMedia("(min-width: 768px)").matches;
  const extraMenuActions = Array.isArray(menuActions) ? menuActions : [];
  const messageRootStyle = disableTextSelection
    ? {
        WebkitTouchCallout: "none",
        WebkitUserSelect: "none",
        userSelect: "none",
      }
    : undefined;

  // A long press must never leave a timer behind after the row unmounts.
  useEffect(
    () => () => {
      if (pressTimer.current) clearTimeout(pressTimer.current);
    },
    []
  );

  // Close the menu on Escape or any scroll outside the menu itself.
  useEffect(() => {
    if (!showActionSheet) return;

    const onKeyDown = (event) => {
      if (event.key === "Escape") setShowActionSheet(false);
    };
    const onScroll = (event) => {
      if (
        menuRef.current &&
        event.target instanceof Node &&
        menuRef.current.contains(event.target)
      ) {
        return;
      }
      setShowActionSheet(false);
    };

    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [showActionSheet]);

  // Keep the desktop menu inside the viewport and move focus into it so the
  // keyboard shortcut path is immediately usable.
  useLayoutEffect(() => {
    if (!showActionSheet || !menuRef.current) return;

    if (useContextPosition && menuPoint) {
      const rect = menuRef.current.getBoundingClientRect();
      const margin = 8;
      const left = Math.max(
        margin,
        Math.min(menuPoint.x, window.innerWidth - rect.width - margin)
      );
      const top = Math.max(
        margin,
        Math.min(menuPoint.y, window.innerHeight - rect.height - margin)
      );
      setMenuPosition({ x: left, y: top });
    }

    menuRef.current.focus({ preventScroll: true });
  }, [showActionSheet, useContextPosition, menuPoint]);

  const moderationMeta = showAutoHiddenOriginal ? (
    <div className="flex flex-wrap items-center gap-1.5 px-1 mb-0.5 text-[0.58rem] text-amber-400/80">
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-semibold">
        <ShieldAlert size={10} /> Auto-hidden:{" "}
        {message.autoHiddenReportCount ?? 0}{" "}
        {(message.autoHiddenReportCount ?? 0) === 1 ? "report" : "reports"}
      </span>
      {message.autoHiddenAt && (
        <span>{new Date(message.autoHiddenAt).toLocaleString()}</span>
      )}
    </div>
  ) : showRemovedOriginal ? (
    <div className="flex flex-wrap items-center gap-1.5 px-1 mb-0.5 text-[0.58rem] text-red-400/80">
      <span className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 font-semibold">
        <ShieldAlert size={10} /> Removed by moderator
      </span>
      {message.removedBy && <span>by {message.removedBy}</span>}
      {message.removedAt && (
        <span>{new Date(message.removedAt).toLocaleString()}</span>
      )}
      {message.removedReason && <span>· {message.removedReason}</span>}
    </div>
  ) : message.deletedByUser && message.adminView === true ? (
    <div className="flex flex-wrap items-center gap-1.5 px-1 mb-0.5 text-[0.58rem] text-red-400/80">
      <span className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 font-semibold">
        Deleted by user
      </span>
      {message.deletedAt && (
        <span>{new Date(message.deletedAt).toLocaleString()}</span>
      )}
    </div>
  ) : null;

  const renderedContent = showAutoHiddenPlaceholder ? (
    <div className="max-w-full min-w-0 px-4 py-2.5 rounded-2xl border border-dashed border-amber-500/25 bg-amber-500/[0.04] text-amber-300/80 text-xs italic flex items-center gap-1.5">
      <ShieldAlert size={13} className="shrink-0" />
      Hidden pending review
    </div>
  ) : showRemovedPlaceholder ? (
    <div className="max-w-full min-w-0 px-4 py-2.5 rounded-2xl border border-dashed border-white/[0.12] bg-white/[0.03] text-[#6B7280] text-xs italic flex items-center gap-1.5">
      <ShieldAlert size={13} className="shrink-0" />
      Message removed by moderator
    </div>
  ) : message.type === "gif" ? (
    <div className={showDimmedOriginal ? "opacity-60" : ""}>
      <GifContent gif={message.gif} />
    </div>
  ) : (
    <div
      className={`max-w-full min-w-0 px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${
        isOwn
          ? "rounded-2xl rounded-br-sm bg-emerald-500 text-white shadow-[0_2px_8px_rgba(16,185,129,0.25)]"
          : "rounded-2xl rounded-bl-sm bg-white/[0.06] border border-white/[0.07] text-[#E5E7EB]"
      } ${showDimmedOriginal ? "opacity-60" : ""}`}
    >
      {message.content}
    </div>
  );

  const handleReactionPick = (emoji) => {
    setShowActionSheet(false);
    // Picking the highlighted emoji removes the reaction.
    onReact?.(message._id, emoji === myReaction ? null : emoji);
  };

  // ── Reply quote preview ──────────────────────────────────────────────────────
  const ReplyQuote = () => {
    const reply = message.replyTo;
    if (!reply) return null;
    if (!reply.content && !reply.removed) return null;
    // 1v1 stores `senderIsYou` from the sender's perspective; Campus Thread
    // shapes it per viewer. `nickname` is the thread snapshot, used when the
    // quoted message belongs to a third person.
    const authorIsYou = reply.viewerRelative
      ? reply.senderIsYou === true
      : reply.senderIsYou === isOwn;
    const label = authorIsYou
      ? "You"
      : (reply.nickname || partnerNickname || "Partner");
    const preview = reply.content?.length > 60
      ? reply.content.slice(0, 60) + "…"
      : reply.content;
    return (
      <div className="flex items-stretch gap-0 mb-1">
        <div className="w-0.5 rounded-full bg-emerald-500 shrink-0" />
        <div className="bg-white/[0.05] rounded-lg px-3 py-1.5 ml-1.5 text-xs text-[#9CA3AF] leading-relaxed">
          <span className="text-emerald-400 font-semibold text-[0.65rem] block">{label}</span>
          {reply.removed ? (
            <span className="italic text-[#6B7280]">Message removed</span>
          ) : (
            preview
          )}
        </div>
      </div>
    );
  };

  // ── Action sheet / context menu ─────────────────────────────────────────────
  // Base actions are identical to 1v1; thread-specific actions (Report, Remove)
  // are injected through `menuActions` by the Campus Thread page.
  const menuItems = [];
  if (!isModerated) {
    if (!replyDisabled) {
      menuItems.push({
        key: "reply",
        label: "Reply",
        icon: <CornerDownLeft size={16} />,
        onSelect: () => {
          closeActionMenu();
          onReply?.(message);
        },
      });
    }

    if (isOwn) {
      menuItems.push({
        key: "unsend",
        label: unsendLabel,
        icon: <Trash2 size={16} />,
        tone: "danger",
        onSelect: () => {
          closeActionMenu();
          unsendMessage?.(message._id);
        },
      });
    }
  }

  for (const action of extraMenuActions) {
    if (!action) continue;
    menuItems.push({
      ...action,
      onSelect: () => {
        closeActionMenu();
        action.onSelect?.();
      },
    });
  }

  const reactionsMenu = !isModerated ? (
    <QuickReactions
      myReaction={myReaction}
      onPick={handleReactionPick}
      compact={useContextPosition}
    />
  ) : null;

  const actionSheet = showActionSheet ? (
    <>
      <div
        className={`fixed inset-0 z-40 ${
          useContextPosition ? "bg-transparent" : "bg-black/60 backdrop-blur-sm"
        }`}
        onClick={closeActionMenu}
        aria-hidden="true"
      />
      {useContextPosition ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Message actions"
          tabIndex={-1}
          style={{ left: menuPosition?.x ?? 8, top: menuPosition?.y ?? 8 }}
          className="fixed z-50 w-52 max-w-[calc(100vw-1rem)] rounded-xl border border-white/[0.08] bg-[#111418] p-1.5 shadow-2xl outline-none"
          onContextMenu={(e) => e.preventDefault()}
        >
          {reactionsMenu && (
            <div className="px-0.5 pb-1.5">{reactionsMenu}</div>
          )}
          {reactionsMenu && (
            <div className="my-1 h-px bg-white/[0.07]" />
          )}
          <div className="flex flex-col gap-0.5">
            {menuItems.map((action) => (
              <ActionMenuButton key={action.key} action={action} compact />
            ))}
          </div>
          <div className="my-1 h-px bg-white/[0.07]" />
          <button
            type="button"
            role="menuitem"
            onClick={closeActionMenu}
            className="flex w-full items-center rounded-lg px-3 py-2 text-left text-sm font-medium text-[#9CA3AF] hover:bg-white/[0.06] transition-colors border-none cursor-pointer"
          >
            Cancel
          </button>
        </div>
      ) : (
        <div
          ref={menuRef}
          role="dialog"
          aria-modal="true"
          aria-label="Message actions"
          tabIndex={-1}
          className="fixed bottom-0 left-0 right-0 z-50 bg-[#111418] border-t border-white/[0.08] rounded-t-2xl p-4 flex flex-col gap-2 shadow-2xl outline-none animate-in slide-in-from-bottom-full duration-200"
        >
          {reactionsMenu}
          {menuItems.map((action) => (
            <ActionMenuButton key={action.key} action={action} />
          ))}
          <button
            type="button"
            onClick={closeActionMenu}
            className="w-full bg-transparent text-[#6B7280] hover:text-white mt-2 py-2 rounded-xl text-sm font-medium transition-colors border-none cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}
    </>
  ) : null;

  if (isOwn) {
    return (
      <div
        className="flex items-end gap-2 flex-row-reverse group outline-none rounded-2xl focus-visible:ring-2 focus-visible:ring-emerald-500/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D0F12]"
        onTouchStart={interactionsDisabled ? undefined : handleTouchStart}
        onTouchMove={interactionsDisabled ? undefined : handleTouchMove}
        onTouchEnd={interactionsDisabled ? undefined : handleTouchEnd}
        onContextMenu={contextMenuEnabled ? handleContextMenu : undefined}
        onKeyDown={handleBubbleKeyDown}
        tabIndex={keyboardMenu && canOpenMenu ? 0 : undefined}
        aria-haspopup={keyboardMenu && canOpenMenu ? "menu" : undefined}
        style={messageRootStyle}
      >
        {/* Own avatar always comes from the live profile, exactly like the
            1v1 chat; thread messages never override it with a stored snapshot. */}
        <img
          className="w-9 h-9 object-cover shrink-0"
          src={getAvatarUrl(avatarSeed, avatarOptions)}
          alt="me"
        />
        <div className="flex flex-col gap-1 max-w-[80%] sm:max-w-[58%] items-end relative"
          style={{ transform: `translateX(${swipeX}px)`, transition: isSwiping ? "none" : "transform 0.2s ease" }}
        >
          {/* Reply icon that appears during swipe (left side for own messages) */}
          {!botMode && swipeX > 8 && (
            <div className="absolute -left-7 bottom-3 text-emerald-400 opacity-70">
              <CornerDownLeft size={16} />
            </div>
          )}

          {/* Desktop hover actions (left side for own messages) */}
          {!interactionsDisabled && (
          <div className="absolute -left-16 bottom-2 hidden md:flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
            <button
              onClick={() => unsendMessage?.(message._id)}
              className="bg-[#1a1f26] border border-white/[0.08] rounded-lg p-1.5 cursor-pointer flex items-center justify-center hover:bg-white/[0.05]"
              aria-label={unsendLabel}
              title={unsendLabel}
            >
              <Trash2 size={14} className="text-[#9CA3AF] hover:text-red-400 transition-colors" />
            </button>
            {!replyDisabled && (
              <button
                onClick={() => onReply?.(message)}
                className="bg-[#1a1f26] border border-white/[0.08] rounded-lg p-1.5 cursor-pointer flex items-center justify-center hover:bg-white/[0.05]"
                aria-label="Reply"
              >
                <CornerDownLeft size={14} className="text-[#9CA3AF]" />
              </button>
            )}
          </div>
          )}

          <div className="flex flex-col items-end">
            {adminModeBadge && (
              <div className="self-end mb-0.5">{adminModeBadge}</div>
            )}
            {moderationMeta}
            {!botMode && !showRemovedPlaceholder && <ReplyQuote />}
            {renderedContent}
          </div>
          {!botMode && !isModerated && <ReactionChips message={message} onReact={onReact} align="end" />}
          <span className="text-[0.65rem] text-[#4B5563] px-1">{formatTime(message.createdAt)}</span>
        </div>

        {!interactionsDisabled && actionSheet}
      </div>
    );
  }

  return (
    <div
      className="flex items-end gap-2 group outline-none rounded-2xl focus-visible:ring-2 focus-visible:ring-emerald-500/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D0F12]"
      onTouchStart={interactionsDisabled ? undefined : handleTouchStart}
      onTouchMove={interactionsDisabled ? undefined : handleTouchMove}
      onTouchEnd={interactionsDisabled ? undefined : handleTouchEnd}
      onContextMenu={contextMenuEnabled ? handleContextMenu : undefined}
      onKeyDown={handleBubbleKeyDown}
      tabIndex={keyboardMenu && canOpenMenu ? 0 : undefined}
      aria-haspopup={keyboardMenu && canOpenMenu ? "menu" : undefined}
      style={messageRootStyle}
    >
      {botMode ? (
        <BotAvatar />
      ) : onOpenProfile ? (
        <button
          type="button"
          onClick={handleOpenProfile}
          className="shrink-0 bg-transparent border-none p-0 cursor-pointer"
          aria-label={`View ${partnerNickname || "member"} profile`}
        >
          <img
            className="w-9 h-9 object-cover shrink-0"
            src={getAvatarUrl(
              partnerAvatarSeed || "partner",
              partnerAvatarOptions
            )}
            alt=""
          />
        </button>
      ) : (
        <img
          className="w-9 h-9 object-cover shrink-0"
          src={getAvatarUrl(partnerAvatarSeed || "partner", partnerAvatarOptions)}
          alt="stranger"
        />
      )}
      <div className="flex flex-col gap-1 max-w-[80%] sm:max-w-[58%] relative"
        style={{ transform: `translateX(${swipeX}px)`, transition: isSwiping ? "none" : "transform 0.2s ease" }}
      >
        {/* Reply icon that appears during swipe (left side for received messages) */}
        {!botMode && swipeX > 8 && (
          <div className="absolute -left-7 bottom-3 text-emerald-400 opacity-70">
            <CornerDownLeft size={16} />
          </div>
        )}

        {/* Desktop hover reply button (right side for received messages) */}
        {!interactionsDisabled && !replyDisabled && (
        <button
          onClick={() => onReply?.(message)}
          className="absolute -right-8 bottom-2 bg-[#1a1f26] border border-white/[0.08] rounded-lg p-1.5 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer hidden md:flex items-center justify-center"
          aria-label="Reply"
        >
          <CornerDownLeft size={14} className="text-[#9CA3AF]" />
        </button>
        )}

        <div className="flex flex-col">
          {showNickname && partnerNickname && (
            onOpenProfile ? (
              <button
                type="button"
                onClick={handleOpenProfile}
                className="self-start text-left text-[0.7rem] font-semibold text-emerald-400 px-1 mb-0.5 bg-transparent border-none cursor-pointer hover:underline"
              >
                {partnerNickname}
              </button>
            ) : (
              <span className="text-[0.7rem] font-semibold text-emerald-400 px-1 mb-0.5">
                {partnerNickname}
              </span>
            )
          )}
          {adminModeBadge && (
            <div className="self-start mb-0.5">{adminModeBadge}</div>
          )}
          {moderationMeta}
          {!botMode && !showRemovedPlaceholder && <ReplyQuote />}
          {renderedContent}
        </div>
        {!botMode && !isModerated && <ReactionChips message={message} onReact={onReact} align="start" />}
        <span className="text-[0.65rem] text-[#4B5563] px-1">{formatTime(message.createdAt)}</span>
      </div>

      {!interactionsDisabled && actionSheet}
    </div>
  );
};

export default MessageBubble;