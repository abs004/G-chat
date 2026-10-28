import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Palette,
  RotateCcw,
  Shuffle,
  Sparkles,
} from "lucide-react";
import {
  AVATAR_CATEGORIES,
  getAvatarOptionLabel,
  normalizeAvatarOptions,
  randomizeAvatarOptions,
} from "../../constants/avatarOptions.js";
import { getAvatarUrl } from "../../utils/avatarUtils.js";

/**
 * UI-only grouping of the existing categories. Every category in the catalog
 * is assigned exactly once; any future category falls back into "Extras" so
 * no option can become unreachable.
 */
const GROUP_DEFINITIONS = [
  { id: "hair", label: "Hair", keys: ["hair", "hairColor"] },
  { id: "face", label: "Face", keys: ["skinColor"] },
  { id: "eyes", label: "Eyes", keys: ["eyes", "eyebrows"] },
  { id: "mouth", label: "Mouth", keys: ["mouth"] },
  { id: "extras", label: "Extras", keys: ["glasses", "earrings", "features"] },
];

const CATEGORY_BY_KEY = new Map(AVATAR_CATEGORIES.map((category) => [category.key, category]));

const AVATAR_GROUPS = GROUP_DEFINITIONS.map((group) => ({
  ...group,
  categories: group.keys.map((key) => CATEGORY_BY_KEY.get(key)).filter(Boolean),
}));

const assignedKeys = new Set(
  AVATAR_GROUPS.flatMap((group) => group.categories.map((category) => category.key))
);
const extrasGroup = AVATAR_GROUPS.find((group) => group.id === "extras");

AVATAR_CATEGORIES.forEach((category) => {
  if (!assignedKeys.has(category.key) && extrasGroup) {
    extrasGroup.categories.push(category);
  }
});

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0B0D10]";

const isLightColor = (hex) => {
  const clean = String(hex).replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return false;

  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 160;
};

/** Same cycling rules as the previous implementation. */
const buildEntries = (category) => {
  const entries = [{ value: null, label: "Auto" }];
  if (category.allowNone) {
    entries.push({ value: "none", label: category.noneLabel || "None" });
  }
  entries.push(...category.options);
  return entries;
};

function AutoButton({ category, isAuto, disabled, onChange }) {
  return (
    <button
      type="button"
      onClick={() => onChange(category.key, null)}
      disabled={disabled}
      aria-pressed={isAuto}
      aria-label={`Use seed-generated ${category.label.toLowerCase()}`}
      className={`flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[0.62rem] font-bold uppercase tracking-wider transition-colors ${focusRing} ${
        isAuto
          ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
          : "border-dashed border-white/15 bg-white/[0.02] text-[#9CA3AF] hover:border-white/30 hover:text-white"
      } ${disabled ? "cursor-not-allowed opacity-50" : ""}`}
    >
      <Sparkles size={12} aria-hidden="true" />
      Auto
    </button>
  );
}

/** A style control with large previous/next targets and a clear current value. */
function StyleCard({ category, value, disabled, onChange }) {
  const entries = buildEntries(category);
  const currentIndex = Math.max(
    0,
    entries.findIndex((entry) => (entry.value ?? null) === (value ?? null))
  );
  const isAuto = value == null;
  const label = getAvatarOptionLabel(category, value);

  const step = (direction) => {
    const nextIndex = (currentIndex + direction + entries.length) % entries.length;
    onChange(category.key, entries[nextIndex].value);
  };

  return (
    <section className="rounded-xl border border-white/[0.06] bg-[#0E1114] p-3 sm:p-4">
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 pt-1 text-[0.62rem] font-semibold uppercase tracking-[0.16em] text-[#9CA3AF]">
          {category.label}
        </h3>
        <AutoButton
          category={category}
          isAuto={isAuto}
          disabled={disabled}
          onChange={onChange}
        />
      </div>

      <div className="mt-3 grid grid-cols-[48px_minmax(0,1fr)_48px] items-stretch gap-2">
        <button
          type="button"
          onClick={() => step(-1)}
          disabled={disabled}
          aria-label={`Previous ${category.label} option`}
          className={`flex min-h-12 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.03] text-[#9CA3AF] transition-colors hover:bg-white/[0.07] hover:text-white disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
        >
          <ChevronLeft size={19} aria-hidden="true" />
        </button>

        <div className="flex min-w-0 flex-col items-center justify-center rounded-xl border border-white/[0.06] bg-white/[0.02] px-2 py-2 text-center">
          <span
            className={`max-w-full truncate text-sm font-semibold ${
              isAuto ? "text-[#9CA3AF]" : "text-white"
            }`}
            title={label}
            aria-live="polite"
          >
            {label}
          </span>
          <span className="mt-0.5 text-[0.55rem] uppercase tracking-[0.14em] text-[#9CA3AF]">
            {isAuto ? "Seed-generated" : `${currentIndex + 1} / ${entries.length}`}
          </span>
        </div>

        <button
          type="button"
          onClick={() => step(1)}
          disabled={disabled}
          aria-label={`Next ${category.label} option`}
          className={`flex min-h-12 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.03] text-[#9CA3AF] transition-colors hover:bg-white/[0.07] hover:text-white disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
        >
          <ChevronRight size={19} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

/** A color control with a wrapping palette and a non-color-only selected state. */
function ColorCard({ category, value, disabled, onChange }) {
  const isAuto = value == null;
  const optionLabel = getAvatarOptionLabel(category, value);
  const label = !isAuto && optionLabel === "Auto" && value ? `#${value.toUpperCase()}` : optionLabel;

  return (
    <section className="rounded-xl border border-white/[0.06] bg-[#0E1114] p-3 sm:p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[0.62rem] font-semibold uppercase tracking-[0.16em] text-[#9CA3AF]">
            {category.label}
          </h3>
          <p
            className={`mt-1 truncate text-sm font-semibold ${
              isAuto ? "text-[#9CA3AF]" : "text-white"
            }`}
            title={label}
            aria-live="polite"
          >
            {isAuto ? "Auto" : label}
          </p>
        </div>
        <AutoButton
          category={category}
          isAuto={isAuto}
          disabled={disabled}
          onChange={onChange}
        />
      </div>

      <div
        className="mt-3 flex flex-wrap gap-2"
        role="group"
        aria-label={`${category.label} colors`}
      >
        {category.options.map((option) => {
          const selected = value === option.value;
          const checkColor = isLightColor(option.value) ? "text-[#0B0D10]" : "text-white";

          return (
            <button
              key={option.value}
              type="button"
              onClick={() => onChange(category.key, option.value)}
              disabled={disabled}
              title={option.label}
              aria-label={`${category.label}: ${option.label}`}
              aria-pressed={selected}
              className={`relative flex h-11 w-11 items-center justify-center rounded-full border transition-[border-color,box-shadow] disabled:cursor-not-allowed disabled:opacity-50 ${focusRing} ${
                selected
                  ? "border-emerald-300 ring-2 ring-emerald-400 ring-offset-2 ring-offset-[#0E1114]"
                  : "border-white/15 hover:border-white/40"
              }`}
              style={{ backgroundColor: `#${option.value}` }}
            >
              {selected && (
                <Check
                  size={16}
                  strokeWidth={3}
                  className={`${checkColor} drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]`}
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function CategoryTabs({ groups, activeId, onChange, disabled }) {
  const scrollRef = useRef(null);
  const rightButtonRef = useRef(null);
  const shouldRestoreFocusRef = useRef(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const updateScrollState = () => {
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      const nextCanScrollRight = el.scrollLeft < maxScroll - 2;

      setCanScrollRight(nextCanScrollRight);

      // When the chevron disappears at the end, keep keyboard focus on the
      // newly revealed category rather than dropping focus to the document.
      const shouldRestoreFocus =
        !nextCanScrollRight &&
        (shouldRestoreFocusRef.current ||
          document.activeElement === rightButtonRef.current);

      if (shouldRestoreFocus) {
        shouldRestoreFocusRef.current = false;
        requestAnimationFrame(() => {
          const bounds = el.getBoundingClientRect();
          const visibleTabs = Array.from(el.querySelectorAll('[role="tab"]')).filter(
            (tab) => {
              const rect = tab.getBoundingClientRect();
              return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
            }
          );
          const target = visibleTabs[visibleTabs.length - 1];
          target?.focus({ preventScroll: true });
        });
      }
    };

    updateScrollState();
    el.addEventListener("scroll", updateScrollState, { passive: true });
    window.addEventListener("resize", updateScrollState);

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(updateScrollState)
        : null;
    observer?.observe(el);

    const frame = requestAnimationFrame(updateScrollState);
    if (document.fonts?.ready) {
      document.fonts.ready.then(updateScrollState).catch(() => {});
    }

    return () => {
      el.removeEventListener("scroll", updateScrollState);
      window.removeEventListener("resize", updateScrollState);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [groups]);

  const scrollNextCategories = () => {
    const el = scrollRef.current;
    if (!el) return;

    const reducedMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)"
    )?.matches;
    const amount = Math.max(80, el.clientWidth);

    shouldRestoreFocusRef.current =
      document.activeElement === rightButtonRef.current;

    el.scrollBy({
      left: amount,
      behavior: reducedMotion ? "auto" : "smooth",
    });
  };

  return (
    <div className="flex items-center border-b border-white/[0.06]">
      <div
        ref={scrollRef}
        id="avatar-category-tabs"
        role="tablist"
        aria-label="Avatar customization categories"
        className="relative flex min-w-0 flex-1 gap-1.5 overflow-x-auto px-2 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {groups.map((group) => {
          const selected = group.id === activeId;

          return (
            <button
              key={group.id}
              type="button"
              role="tab"
              id={`avatar-tab-${group.id}`}
              aria-selected={selected}
              aria-controls={`avatar-panel-${group.id}`}
              onClick={() => onChange(group.id)}
              disabled={disabled}
              className={`flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-xl border px-4 text-xs font-semibold transition-colors ${focusRing} ${
                selected
                  ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                  : "border-transparent text-[#9CA3AF] hover:bg-white/[0.04] hover:text-white"
              } ${disabled ? "cursor-not-allowed opacity-50" : ""}`}
            >
              {group.label}
            </button>
          );
        })}
      </div>

      {canScrollRight && (
        <button
          ref={rightButtonRef}
          type="button"
          onClick={scrollNextCategories}
          aria-label="Show next avatar categories"
          aria-controls="avatar-category-tabs"
          title="Show next categories"
          className={`mr-1.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.03] text-[#9CA3AF] transition-colors hover:bg-white/[0.06] hover:text-white ${focusRing}`}
        >
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/**
 * Shared Live Avatar Studio.
 *
 * Controlled component: `options` is the draft, `onChange` receives the next
 * draft. Nothing is persisted here — each page owns its Save workflow.
 */
export default function AvatarCreator({
  seed,
  options,
  onChange,
  onReset,
  saveButton,
  disabled = false,
  isDirty,
  stickyTop = "0.75rem",
  className = "",
}) {
  const normalized = normalizeAvatarOptions(options);
  const src = getAvatarUrl(seed, normalized);
  const [previewSrc, setPreviewSrc] = useState(src);
  const [previewCollapsed, setPreviewCollapsed] = useState(false);
  const [activeGroupId, setActiveGroupId] = useState(AVATAR_GROUPS[0].id);
  const controlsRef = useRef(null);

  const activeGroup =
    AVATAR_GROUPS.find((group) => group.id === activeGroupId) || AVATAR_GROUPS[0];

  // Each category starts at its first control rather than inheriting the
  // previous category's internal scroll position on desktop.
  useEffect(() => {
    if (controlsRef.current) controlsRef.current.scrollTop = 0;
  }, [activeGroupId]);

  // Preload the next SVG and swap only when it is ready, avoiding a flash of
  // empty preview while the user cycles quickly.
  useEffect(() => {
    let cancelled = false;
    const image = new Image();

    const commit = () => {
      if (!cancelled) setPreviewSrc(src);
    };

    image.onload = commit;
    image.onerror = commit;
    image.src = src;

    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [src]);

  const setOption = (key, value) => {
    const next = { ...normalized };
    if (value == null) {
      delete next[key];
    } else {
      next[key] = value;
    }
    onChange?.(next);
  };

  const handleRandomize = () => onChange?.(randomizeAvatarOptions());

  const handleReset = () => {
    if (onReset) {
      onReset();
    } else {
      onChange?.({});
    }
  };

  const status =
    isDirty === true
      ? { text: "Unsaved changes", dot: "bg-amber-400", color: "text-amber-300" }
      : isDirty === false
        ? { text: "Saved", dot: "bg-emerald-400", color: "text-emerald-300" }
        : { text: "Auto = from seed", dot: null, color: "text-[#9CA3AF]" };

  return (
    <div className={`w-full ${className}`}>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)] lg:items-start lg:gap-5">
        {/* Live preview: sticky on mobile, sticky in the left column on desktop. */}
        <div
          className="sticky top-[var(--studio-top)] z-30 min-w-0 bg-[#0D0F12] pb-2 lg:top-24 lg:bg-transparent lg:pb-0"
          style={{ "--studio-top": stickyTop }}
        >
          <div
            id="avatar-preview-card"
            className={`relative w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0B0D10] shadow-[0_18px_50px_rgba(0,0,0,0.45)] ${
              previewCollapsed
                ? "h-[76px]"
                : "h-[200px] min-[380px]:h-[220px] sm:h-[240px]"
            } lg:h-auto lg:aspect-square`}
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_35%,rgba(16,185,129,0.16),transparent_64%)]"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-12 bottom-3 h-3 rounded-full bg-emerald-500/15 blur-xl"
            />


            <button
              type="button"
              onClick={() => setPreviewCollapsed((collapsed) => !collapsed)}
              aria-expanded={!previewCollapsed}
              aria-controls="avatar-preview-card"
              aria-label={previewCollapsed ? "Expand live preview" : "Collapse live preview"}
              className={`absolute right-2 top-2 z-20 flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.08] bg-[#0B0D10]/80 text-[#9CA3AF] backdrop-blur transition-colors hover:bg-white/[0.06] hover:text-white lg:hidden ${focusRing}`}
            >
              {previewCollapsed ? (
                <ChevronDown size={17} aria-hidden="true" />
              ) : (
                <ChevronUp size={17} aria-hidden="true" />
              )}
            </button>

            <img
              src={previewSrc}
              alt="Avatar preview"
              draggable={false}
              decoding="async"
              className={`relative z-10 h-full w-full object-contain ${
                previewCollapsed ? "p-2 lg:p-6" : "p-4 sm:p-6"
              }`}
            />
            <span className="sr-only">
              {previewCollapsed ? "Live preview collapsed" : "Live preview expanded"}
            </span>
          </div>
        </div>

        {/* Controls panel */}
        <div className="min-w-0 rounded-2xl border border-white/[0.06] bg-white/[0.02] lg:flex lg:max-h-[calc(100dvh-7rem)] lg:flex-col lg:overflow-hidden">
          <div className="flex shrink-0 items-center justify-between gap-3 rounded-t-2xl border-b border-white/[0.06] px-3 py-2.5 sm:px-4">
            <span className="flex items-center gap-2 text-[0.66rem] font-semibold uppercase tracking-[0.16em] text-[#9CA3AF]">
              <Palette size={14} className="text-emerald-400/80" aria-hidden="true" />
              Customize
            </span>
            <span
              role="status"
              aria-live="polite"
              className={`flex items-center gap-1.5 text-[0.6rem] font-medium ${status.color}`}
            >
              {status.dot && <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />}
              {status.text}
            </span>
          </div>

          <CategoryTabs
            groups={AVATAR_GROUPS}
            activeId={activeGroup.id}
            onChange={setActiveGroupId}
            disabled={disabled}
          />

          <div
            ref={controlsRef}
            id={`avatar-panel-${activeGroup.id}`}
            role="tabpanel"
            aria-labelledby={`avatar-tab-${activeGroup.id}`}
            tabIndex={0}
            className={`custom-scrollbar min-h-0 space-y-3 px-3 py-3 pb-28 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-400/40 sm:px-4 lg:flex-1 lg:overflow-y-auto lg:pb-4`}
          >
            {activeGroup.categories.map((category) =>
              category.type === "color" ? (
                <ColorCard
                  key={category.key}
                  category={category}
                  value={normalized[category.key]}
                  disabled={disabled}
                  onChange={setOption}
                />
              ) : (
                <StyleCard
                  key={category.key}
                  category={category}
                  value={normalized[category.key]}
                  disabled={disabled}
                  onChange={setOption}
                />
              )
            )}
          </div>

          <div
            className="sticky bottom-0 z-40 flex shrink-0 items-center gap-2 rounded-b-2xl border-t border-white/[0.08] bg-[#0B0D10]/95 px-3 pt-3 backdrop-blur-md lg:static"
            style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
          >
            <button
              type="button"
              onClick={handleRandomize}
              disabled={disabled}
              aria-label="Randomize avatar"
              title="Randomize avatar"
              className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#111418] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
            >
              <Shuffle size={15} aria-hidden="true" />
              <span className="hidden min-[400px]:inline">Randomize</span>
            </button>

            <button
              type="button"
              onClick={handleReset}
              disabled={disabled}
              aria-label="Reset avatar to saved version"
              title="Reset avatar"
              className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#111418] px-3 text-xs font-semibold text-[#9CA3AF] transition-colors hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
            >
              <RotateCcw size={15} aria-hidden="true" />
              <span className="hidden min-[400px]:inline">Reset</span>
            </button>

            <div className="ml-auto min-w-0 flex-1 sm:flex-none">{saveButton}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
