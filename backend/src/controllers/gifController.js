import { getTrendingGifs, searchGifs, GifServiceError } from "../services/gifService.js";
import { hasLocalProfanity, maskProfanity } from "../utils/nicknameProfanity.js";
import { sendError, sendSuccess } from "../utils/response.js";

const MAX_QUERY_LENGTH = 100;

const readQuery = (value) => {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, MAX_QUERY_LENGTH + 1);
};

/**
 * GET /api/gifs/search?q=&page=
 * Server-side Klipy proxy. Requires auth (enforced by the router).
 */
export const handleSearchGifs = async (req, res, next) => {
  try {
    const query = readQuery(req.query.q);

    if (!query) {
      return sendError(res, "Search query is required", 400);
    }
    if (query.length > MAX_QUERY_LENGTH) {
      return sendError(res, "Search query is too long", 400);
    }
    // Reject blocked terms before they ever reach Klipy. maskProfanity also
    // catches joined/obfuscated variants that the boolean check misses.
    if (hasLocalProfanity(query) || maskProfanity(query) !== query) {
      return sendError(res, "This search term is not allowed", 400);
    }

    const result = await searchGifs(query, req.query.page);
    return sendSuccess(res, result);
  } catch (err) {
    if (err instanceof GifServiceError) {
      return sendError(res, err.message, err.statusCode);
    }
    next(err);
  }
};

/**
 * GET /api/gifs/trending?page=
 * Server-side Klipy proxy with a short in-memory cache.
 */
export const handleTrendingGifs = async (req, res, next) => {
  try {
    const result = await getTrendingGifs(req.query.page);
    return sendSuccess(res, result);
  } catch (err) {
    if (err instanceof GifServiceError) {
      return sendError(res, err.message, err.statusCode);
    }
    next(err);
  }
};
