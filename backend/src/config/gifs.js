/**
 * GIF provider configuration.
 *
 * These values are shared by the server-side Klipy proxy and the socket
 * send-message validator, so the client can never widen either one.
 */

// Klipy API base URL. The app key is appended server-side and never sent to
// the client.
export const KLIPY_API_BASE_URL = "https://api.klipy.com";

// Strictest content filter Klipy exposes (off | low | medium | high).
export const KLIPY_CONTENT_FILTER = "high";

// Klipy media is always served from these hosts. Keep this list small: it is
// the allowlist used to reject arbitrary remote URLs in gif messages.
export const KLIPY_MEDIA_HOSTS = Object.freeze([
  "static.klipy.com",
  "static1.klipy.com",
  "static2.klipy.com",
]);

// The provider value persisted with every gif message.
export const GIF_PROVIDER = "klipy";

// Stored as the (encrypted) content of a gif message. The UI renders the gif
// attachment instead of this text, but the field stays required so text and
// gif rows keep the same shape.
export const GIF_MESSAGE_PLACEHOLDER = "[GIF]";

// How long a trending page may be served from memory.
export const KLIPY_TRENDING_CACHE_TTL_MS = 60 * 1000;

// Page size requested from Klipy (Klipy allows 1–50 for trending, 8–50 for
// search).
export const KLIPY_PAGE_SIZE = 24;

// Maximum number of results returned to the client per page.
export const GIF_MAX_PAGE = 50;
