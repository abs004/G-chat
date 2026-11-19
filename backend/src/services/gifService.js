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
  url.searchParams.set("format_filter", "gif,jpg");
  url.searchParams.set("per_page", String(KLIPY_PAGE_SIZE));

  return url;
};

const toDimension = (value) => {
  const parsed = typeof value === "number" ? value : Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
};

/**
 * Reduces a Klipy result to exactly what the picker and message bubble need.
 * Returns null for anything that fails our URL allowlist or shape checks.
 */
const normalizeGif = (item) => {
  if (!item || typeof item !== "object") return null;

  const file = item.file && typeof item.file === "object" ? item.file : {};
  const full = file.md?.gif || file.hd?.gif || file.sm?.gif || file.xs?.gif;
  const preview =
    file.sm?.jpg || file.xs?.jpg || file.md?.jpg || file.hd?.jpg || file.sm?.webp || file.xs?.webp;

  const url = full?.url;
  const previewUrl = preview?.url || url;

  if (!isAllowedGifUrl(url) || !isAllowedGifUrl(previewUrl)) return null;

  const width = toDimension(full?.width ?? preview?.width);
  const height = toDimension(full?.height ?? preview?.height);
  if (!width || !height) return null;

  return {
    id: String(item.id ?? item.slug ?? url),
    previewUrl,
    url,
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
