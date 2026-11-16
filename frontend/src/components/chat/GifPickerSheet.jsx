import { useCallback, useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { fetchTrendingGifs, searchGifs } from "../../services/api/gifApi.js";

const SEARCH_DEBOUNCE_MS = 350;

/**
 * Compact bottom sheet for picking a GIF.
 *
 * - Trending by default, debounced search while typing.
 * - 2-column grid with lazy-loaded previews.
 * - Bottom sheet sized with dvh and a sticky search field so the on-screen
 *   keyboard does not push the header/content out of reach.
 */
const GifPickerSheet = ({ open, onClose, onSelect, authenticatedFetch }) => {
  const [query, setQuery] = useState("");
  const [gifs, setGifs] = useState([]);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  // Monotonic id: responses from a previous query are ignored.
  const requestIdRef = useRef(0);

  const loadPage = useCallback(async (nextPage, { append = false, term = "" } = {}) => {
    const requestId = ++requestIdRef.current;

    if (append) setLoadingMore(true);
    else {
      setLoading(true);
      setError("");
    }

    try {
      const result = term
        ? await searchGifs(term, nextPage, authenticatedFetch)
        : await fetchTrendingGifs(nextPage, authenticatedFetch);

      if (requestId !== requestIdRef.current) return;

      const nextGifs = Array.isArray(result?.gifs) ? result.gifs : [];
      setGifs((prev) => (append ? [...prev, ...nextGifs] : nextGifs));
      setPage(result?.page ?? nextPage);
      setHasNext(Boolean(result?.hasNext));
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      if (!append) setGifs([]);
      setHasNext(false);
      setError(err.message || "Couldn't load GIFs");
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [authenticatedFetch]);

  // Reset when the sheet closes so it always reopens on trending.
  useEffect(() => {
    if (open) return;
    requestIdRef.current += 1;
    setQuery("");
    setGifs([]);
    setPage(1);
    setHasNext(false);
    setLoading(false);
    setLoadingMore(false);
    setError("");
  }, [open]);

  // Trending on open, debounced search as the query changes.
  useEffect(() => {
    if (!open) return undefined;
    const term = query.trim();
    const timer = setTimeout(() => {
      loadPage(1, { term });
    }, term ? SEARCH_DEBOUNCE_MS : 0);

    return () => clearTimeout(timer);
  }, [open, query, loadPage]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSelect = (gif) => {
    onSelect?.(gif);
    onClose?.();
  };

  const showEmpty = !loading && !error && gifs.length === 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-label="Choose a GIF"
    >
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        className="relative w-full sm:max-w-lg bg-[#111418] border-t sm:border border-white/[0.08] rounded-t-2xl sm:rounded-2xl flex flex-col shadow-2xl overflow-hidden"
        style={{
          fontFamily: "'Sora', sans-serif",
          height: "min(78dvh, 640px)",
          maxHeight: "calc(100dvh - 16px)",
        }}
      >
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 pt-3 pb-2 border-b border-white/[0.06]">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white">GIFs</p>
            <p className="text-[0.65rem] text-[#6B7280]">Powered by KLIPY</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close GIF picker"
            className="flex items-center justify-center min-h-[44px] min-w-[44px] -mr-1 rounded-xl text-[#6B7280] hover:text-white hover:bg-white/[0.05] transition-colors shrink-0"
          >
            <X size={18} />
          </button>
        </div>

        {/* Scroll area with sticky search */}
        <div
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain"
          style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(255,255,255,0.06) transparent" }}
        >
          <div className="sticky top-0 z-10 bg-[#111418] border-b border-white/[0.06] px-4 pt-3 pb-2">
            <div className="relative">
              <Search
                size={16}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-[#6B7280] pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                inputMode="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search KLIPY"
                aria-label="Search GIFs"
                autoComplete="off"
                className="w-full min-h-[44px] rounded-xl border border-white/[0.08] bg-white/[0.04] pl-10 pr-3 py-2 text-sm text-[#E5E7EB] outline-none transition-colors placeholder-[#4B5563] focus:border-emerald-500/50 focus:bg-white/[0.06]"
              />
            </div>
          </div>

          {loading && gifs.length === 0 && (
            <div className="flex items-center justify-center py-16 text-sm text-[#6B7280]">
              Loading GIFs…
            </div>
          )}

          {error && (
            <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
              <p className="text-sm text-[#9CA3AF]">{error}</p>
              <button
                type="button"
                onClick={() => loadPage(1, { term: query.trim() })}
                className="min-h-[44px] px-4 rounded-xl bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] text-xs font-semibold hover:bg-white/[0.09] transition-colors"
              >
                Try again
              </button>
            </div>
          )}

          {showEmpty && (
            <div className="flex items-center justify-center px-6 py-16 text-center text-sm text-[#6B7280]">
              {query.trim() ? "No GIFs found. Try another search." : "No GIFs available right now."}
            </div>
          )}

          {gifs.length > 0 && (
            <div className="grid grid-cols-2 gap-2 px-4 py-3 pb-[max(12px,env(safe-area-inset-bottom))]">
              {gifs.map((gif) => (
                <button
                  key={gif.id}
                  type="button"
                  onClick={() => handleSelect(gif)}
                  aria-label="Send this GIF"
                  className="relative aspect-square min-h-[44px] overflow-hidden rounded-xl border border-white/[0.06] bg-white/[0.04] cursor-pointer transition-transform duration-150 hover:border-white/[0.14] active:scale-[0.99]"
                >
                  <img
                    src={gif.previewUrl}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover"
                  />
                </button>
              ))}
            </div>
          )}

          {hasNext && !loading && !error && (
            <div className="px-4 pb-[max(12px,env(safe-area-inset-bottom))]">
              <button
                type="button"
                onClick={() => loadPage(page + 1, { append: true, term: query.trim() })}
                disabled={loadingMore}
                className="w-full min-h-[44px] rounded-xl bg-white/[0.05] border border-white/[0.08] text-[#D1D5DB] text-xs font-semibold hover:bg-white/[0.09] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default GifPickerSheet;
