import env from "../config/env.js";
import {
  GIF_MAX_PAGE,
  KLIPY_API_BASE_URL,
  KLIPY_CONTENT_FILTER,
  KLIPY_PAGE_SIZE,
  KLIPY_TRENDING_CACHE_TTL_MS,
} from "../config/gifs.js";
import { isAllowedGifUrl } from "../utils/gifValidation.js";

const REQUEST_TIMEOUT_MS = 8000;

// Page number -> { expiresAt, data }. Trending changes slowly enough that a
// minute of caching is safe, and only metadata is cached (never media).
const trendingCache = new Map();

export class GifServiceError extends Error {
  constructor(message, statusCode = 502) {
    super(message);
    this.name = "GifServiceError";
    this.statusCode = statusCode;
  }
}

const clampPage = (value) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, GIF_MAX_PAGE);
};

const buildKlipyUrl = (endpoint, params) => {
  const url = new URL(
    `${KLIPY_API_BASE_URL}/api/v1/${encodeURIComponent(env.KLIPY_API_KEY)}/gifs/${endpoint}`
  );

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, String(value));
  }

  // Strictest rating Klipy supports.
  url.searchParams.set("content_filter", KLIPY_CONTENT_FILTER);
  // MP4 is a tiny animated rendition compared with GIF (~20x smaller for the
  // same loop). The GIF stays in the response so old clients and the "open
  // original" links keep working, and so a video failure can fall back to an
  // animated image instead of a frozen frame.
  url.searchParams.set("format_filter", "gif,mp4,jpg");
  url.searchParams.set("per_page", String(KLIPY_PAGE_SIZE));

  return url;
};

const toDimension = (value) => {
  const parsed = typeof value === "number" ? value : Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
};

/** Returns the first rendition whose URL passes the Klipy media allowlist. */
const pickAllowed = (...candidates) => {
  for (const candidate of candidates) {
    if (candidate && isAllowedGifUrl(candidate.url)) return candidate;
  }
  return null;
};

const PICKER_SIZES = ["xs", "sm", "md"];
const PICKER_ANIMATED_FORMATS = ["mp4", "webp", "gif"];
const PICKER_STILL_FORMATS = ["jpg", "webp"];

const toBytes = (value) => {
  const parsed = typeof value === "number" ? value : Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : null;
};

const pickRendition = (file, size, formats) => {
  for (const format of formats) {
    const rendition = file[size]?.[format];
    if (rendition && isAllowedGifUrl(rendition.url)) {
      return {
        size,
        format,
        url: rendition.url,
        width: toDimension(rendition.width),
        height: toDimension(rendition.height),
        // Klipy reports bytes per rendition. Exposed so the picker can choose
        // on pixel coverage without guessing, and so we can audit bandwidth.
        bytes: toBytes(rendition.size),
      };
    }
  }
  return null;
};

/**
 * Builds the size ladder the picker uses to choose a rendition for the actual
 * tile width x devicePixelRatio. Renditions stay in provider order (xs, sm, md)
 * and only include allowlisted URLs. `animatedUrl` / `animatedPreviewUrl` are
 * still emitted separately for older clients and for the message bubble.
 */
const buildPickerRenditions = (file) => {
  // Pick ONE format family for the whole ladder. Mixing a small MP4 with a
  // larger GIF would make the picker download a multi-megabyte GIF whenever
  // the provider omits the next MP4 size.
  const collect = (formats) => {
    for (const format of formats) {
      const renditions = PICKER_SIZES.map((size) =>
        pickRendition(file, size, [format])
      ).filter(Boolean);
      if (renditions.length > 0) return renditions;
    }
    return [];
  };

  return {
    animated: collect(PICKER_ANIMATED_FORMATS),
    // Small animated image used only when a video cannot start (autoplay
    // block or decode error). Kept separate from the MP4 family so there is
    // always something an <img> can actually animate.
    animatedFallback: collect(["webp", "gif"]),
    still: collect(PICKER_STILL_FORMATS),
  };
};

/**
 * Reduces a Klipy result to exactly what the picker and message bubble need.
 * Returns null for anything that fails our URL allowlist or shape checks.
 *
 * `url` / `previewUrl` are the existing full GIF and static poster. The two
 * animated fields are additive: the picker uses the small `animatedPreviewUrl`
 * and a sent message uses the larger `animatedUrl` (an MP4 when the provider
 * has one, otherwise an animated GIF). Old stored messages have neither field
 * and keep rendering from `url`.
 */
const normalizeGif = (item) => {
  if (!item || typeof item !== "object") return null;

  const file = item.file && typeof item.file === "object" ? item.file : {};
  const full = pickAllowed(
    file.md?.gif,
    file.hd?.gif,
    file.sm?.gif,
    file.xs?.gif
  );
  const preview = pickAllowed(
    file.sm?.jpg,
    file.xs?.jpg,
    file.md?.jpg,
    file.hd?.jpg,
    file.sm?.webp,
    file.xs?.webp
  );
  // Small looping rendition for the picker grid. Prefer the extra-small MP4;
  // never load a full-size file into a grid of thumbnails.
  const animatedPreview = pickAllowed(
    file.xs?.mp4,
    file.sm?.mp4,
    file.xs?.gif,
    file.sm?.gif
  );
  // Larger (but still bounded) rendition for a sent message bubble.
  const animated =
    pickAllowed(file.sm?.mp4, file.md?.mp4, file.sm?.gif, file.md?.gif) ||
    full;

  const url = full?.url;
  const previewUrl = preview?.url || url;

  if (!isAllowedGifUrl(url) || !isAllowedGifUrl(previewUrl)) return null;

  const sized = animated || full || preview;
  const width = toDimension(sized?.width ?? full?.width ?? preview?.width);
  const height = toDimension(sized?.height ?? full?.height ?? preview?.height);
  if (!width || !height) return null;

  const animatedUrl = animated?.url && animated.url !== url ? animated.url : null;
  const animatedPreviewUrl = animatedPreview?.url || null;

  const picker = buildPickerRenditions(file);

  return {
    id: String(item.id ?? item.slug ?? url),
    previewUrl,
    url,
    ...(animatedUrl ? { animatedUrl } : {}),
    ...(animatedPreviewUrl ? { animatedPreviewUrl } : {}),
    ...(picker.animated.length > 0 ||
    picker.animatedFallback.length > 0 ||
    picker.still.length > 0
      ? { picker }
      : {}),
    width,
    height,
  };
};

const requestKlipy = async (endpoint, params) => {
  if (!env.KLIPY_API_KEY) {
    throw new GifServiceError("GIF search is not configured", 503);
  }

  let response;
  try {
    response = await fetch(buildKlipyUrl(endpoint, params), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    // Never log the URL: the Klipy app key is part of the path.
    console.error(
      `[Gifs] Klipy request failed (${err?.name === "TimeoutError" ? "timeout" : "network"})`
    );
    throw new GifServiceError("GIF search is unavailable right now");
  }

  if (!response.ok) {
    console.error(`[Gifs] Klipy responded with status ${response.status}`);
    throw new GifServiceError("GIF search is unavailable right now");
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new GifServiceError("GIF search is unavailable right now");
  }

  const page = payload?.data;
  const rows = Array.isArray(page?.data) ? page.data : null;
  if (!rows) {
    throw new GifServiceError("GIF search is unavailable right now");
  }

  return {
    gifs: rows.map(normalizeGif).filter(Boolean),
    hasNext: page?.has_next === true,
  };
};

const readTrendingCache = (page) => {
  const now = Date.now();

  for (const [key, entry] of trendingCache) {
    if (entry.expiresAt <= now) trendingCache.delete(key);
  }

  const entry = trendingCache.get(page);
  return entry ? entry.data : null;
};

const writeTrendingCache = (page, data) => {
  trendingCache.set(page, {
    expiresAt: Date.now() + KLIPY_TRENDING_CACHE_TTL_MS,
    data,
  });
};

/**
 * GET /api/gifs/search proxy.
 *
 * @param {string} query
 * @param {number|string} page
 * @returns {Promise<{ gifs: object[], page: number, hasNext: boolean }>}
 */
export const searchGifs = async (query, page) => {
  const requestedPage = clampPage(page);
  const result = await requestKlipy("search", {
    q: query,
    page: requestedPage,
  });

  return { ...result, page: requestedPage };
};

/**
 * GET /api/gifs/trending proxy with a short-lived metadata cache.
 *
 * @param {number|string} page
 * @returns {Promise<{ gifs: object[], page: number, hasNext: boolean }>}
 */
export const getTrendingGifs = async (page) => {
  const requestedPage = clampPage(page);
  const cached = readTrendingCache(requestedPage);
  if (cached) return { ...cached, page: requestedPage };

  const result = await requestKlipy("trending", { page: requestedPage });
  writeTrendingCache(requestedPage, result);

  return { ...result, page: requestedPage };
};
