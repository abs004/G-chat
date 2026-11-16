import { API_BASE_URL } from "../../constants/config.js";
import { getToken } from "../../utils/token.js";

const requestGifs = async (path, authenticatedFetch) => {
  const res = await authenticatedFetch(`${API_BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });

  const data = await res.json();

  if (!res.ok) {
    const err = new Error(data.message || "Failed to load GIFs");
    err.status = res.status;
    throw err;
  }

  // Standardized { success, data: { gifs, page, hasNext } } envelope.
  return data.data;
};

/**
 * Searches Klipy GIFs through the authenticated backend proxy.
 *
 * @param {string} query
 * @param {number} page
 * @param {Function} authenticatedFetch
 */
export const searchGifs = (query, page, authenticatedFetch) =>
  requestGifs(
    `/api/gifs/search?q=${encodeURIComponent(query)}&page=${page}`,
    authenticatedFetch
  );

/**
 * Fetches trending Klipy GIFs through the authenticated backend proxy.
 *
 * @param {number} page
 * @param {Function} authenticatedFetch
 */
export const fetchTrendingGifs = (page, authenticatedFetch) =>
  requestGifs(`/api/gifs/trending?page=${page}`, authenticatedFetch);
