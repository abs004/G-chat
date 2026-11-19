import { GIF_PROVIDER, KLIPY_MEDIA_HOSTS } from "../config/gifs.js";

const MAX_DIMENSION = 4096;
const allowedHosts = new Set(KLIPY_MEDIA_HOSTS);
const MAX_URL_LENGTH = 2048;

/**
 * True when `value` is an https URL whose hostname is on the Klipy media
 * allowlist. Used for both the full GIF URL and its preview image.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isAllowedGifUrl(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_URL_LENGTH) {
    return false;
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }

  return (
    parsed.protocol === "https:" &&
    !parsed.username &&
    !parsed.password &&
    allowedHosts.has(parsed.hostname.toLowerCase())
  );
}

const toDimension = (value) => {
  const parsed = typeof value === "number" ? value : Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return null;
  const rounded = Math.round(parsed);
  if (rounded < 1 || rounded > MAX_DIMENSION) return null;
  return rounded;
};

/**
 * Validates and normalizes a gif attachment supplied by a socket client.
 *
 * @param {unknown} gif
 * @returns {{ url: string, previewUrl: string, width: number, height: number, provider: string }}
 * @throws {Error} with a user-facing message when invalid
 */
export function validateGifAttachment(gif) {
  if (!gif || typeof gif !== "object" || Array.isArray(gif)) {
    throw new Error("Invalid GIF");
  }

  const { url, previewUrl } = gif;
  if (!isAllowedGifUrl(url) || !isAllowedGifUrl(previewUrl)) {
    throw new Error("Invalid GIF URL");
  }

  const width = toDimension(gif.width);
  const height = toDimension(gif.height);
  if (!width || !height) {
    throw new Error("Invalid GIF dimensions");
  }

  // Provider is assigned server-side; a client-supplied value is ignored so
  // it can never masquerade as another source.
  return {
    url,
    previewUrl,
    width,
    height,
    provider: GIF_PROVIDER,
  };
}
