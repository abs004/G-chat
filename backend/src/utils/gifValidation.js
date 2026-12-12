import { GIF_PROVIDER, KLIPY_MEDIA_HOSTS } from "../config/gifs.js";

const MAX_DIMENSION = 4096;
const allowedHosts = new Set(KLIPY_MEDIA_HOSTS);
const MAX_URL_LENGTH = 2048;

// A client-supplied animated rendition must actually be a playable animation.
// The extension check narrows what an attacker can make the client render
// without widening the host allowlist.
const ANIMATED_EXTENSIONS = new Set([".gif", ".webp", ".mp4", ".webm"]);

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

const getPathExtension = (value) => {
  try {
    const { pathname } = new URL(value);
    const dot = pathname.lastIndexOf(".");
    return dot >= 0 ? pathname.slice(dot).toLowerCase() : "";
  } catch {
    return "";
  }
};

/**
 * Extracts the Klipy asset id shared by every rendition of one GIF.
 *
 * Klipy serves all formats/sizes of an asset from `/ii/<assetId>/...`, e.g.
 * `https://static.klipy.com/ii/935d.../14/af/um0L4dFH.gif`. The filename is
 * different per rendition, so the directory segment is the only stable
 * identifier. Returns null when the URL does not have that shape.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function getGifAssetId(value) {
  if (!isAllowedGifUrl(value)) return null;

  let segments;
  try {
    segments = new URL(value).pathname.split("/").filter(Boolean);
  } catch {
    return null;
  }

  const iiIndex = segments.indexOf("ii");
  // Require `/ii/<assetId>/<something>`: a bare file directly under `/ii/`
  // cannot be attributed to a specific asset.
  if (iiIndex === -1 || iiIndex + 2 >= segments.length) return null;

  const assetId = segments[iiIndex + 1];
  return assetId || null;
}

/**
 * Stricter variant for the animated preview/message renditions: same host
 * allowlist as `isAllowedGifUrl`, plus a supported animation extension.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isAllowedAnimatedGifUrl(value) {
  return (
    isAllowedGifUrl(value) &&
    ANIMATED_EXTENSIONS.has(getPathExtension(value))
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
 * `animatedUrl` and `animatedPreviewUrl` are optional additive renditions. If
 * present they must pass the same host allowlist plus a supported animation
 * extension. A rendition that is allowed but cannot be tied to the same Klipy
 * asset as `url` is dropped (with a content-free warning) so the message still
 * sends; a disallowed host or unsupported format rejects the whole attachment.
 * Attachments without animated fields (old messages) stay valid.
 *
 * @param {unknown} gif
 * @returns {{ url: string, previewUrl: string, animatedUrl?: string, animatedPreviewUrl?: string, width: number, height: number, provider: string }}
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

  const urlAssetId = getGifAssetId(url);
  let droppedAnimatedField = null;

  const readAnimatedUrl = (field, value) => {
    if (value === undefined || value === null || value === "") return null;
    // Host/protocol allowlist failures and non-animation formats stay fatal:
    // the client is trying to attach something we would never render.
    if (!isAllowedGifUrl(value) || !isAllowedAnimatedGifUrl(value)) {
      throw new Error("Invalid GIF URL");
    }
    // The animated rendition is optional. If it cannot be attributed to the
    // same asset as `url`, keep the already-validated still/full URLs and
    // drop just this field instead of rejecting the whole message.
    if (!urlAssetId || getGifAssetId(value) !== urlAssetId) {
      droppedAnimatedField = field;
      return null;
    }
    return value;
  };

  const animatedUrl = readAnimatedUrl("animatedUrl", gif.animatedUrl);
  const animatedPreviewUrl = readAnimatedUrl(
    "animatedPreviewUrl",
    gif.animatedPreviewUrl
  );

  if (droppedAnimatedField) {
    // Deliberately no URL, message text, or identifiers: this log can be
    // triggered by user-supplied content.
    console.warn(
      `[GIF] Dropped ${droppedAnimatedField}: it does not resolve to the attachment's Klipy asset`
    );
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
    ...(animatedUrl ? { animatedUrl } : {}),
    ...(animatedPreviewUrl ? { animatedPreviewUrl } : {}),
    width,
    height,
    provider: GIF_PROVIDER,
  };
}
