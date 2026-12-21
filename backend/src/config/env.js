import net from "node:net";

/**
 * Centralized environment configuration.
 * All env variables are read and validated here so the rest of the app
 * never calls process.env directly.
 */

const required = (key) => {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
};

const truthy = (value) =>
  ["true", "1", "yes", "on"].includes(String(value || "").trim().toLowerCase());

/**
 * Parse comma-separated host suffixes an operator adds through
 * PUSH_ALLOWED_ENDPOINT_HOSTS. Entries are lowercased, stripped of a leading
 * dot, and rejected unless they look like a DNS hostname with at least one dot
 * (no scheme, port, path, whitespace, IP literals, or localhost).
 */
const parseHostSuffixList = (raw) =>
  String(raw || "")
    .split(",")
    .map((value) => value.trim().toLowerCase().replace(/^\.+/, ""))
    .filter(
      (value) =>
        net.isIP(value) === 0 &&
        /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(
          value
        )
    );

const env = {
  PORT: parseInt(process.env.PORT || "3000", 10),
  MONGO_URI: required("MONGO_URI"),
  JWT_SECRET: required("JWT_SECRET"),
  REFRESH_TOKEN_SECRET: required("REFRESH_TOKEN_SECRET"),
  // Restrict CORS in production — set CLIENT_ORIGIN in your .env
  CLIENT_ORIGIN: required("CLIENT_ORIGIN"),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || "15m",
  NODE_ENV: process.env.NODE_ENV || "development",
  MESSAGE_ENCRYPTION_KEY: required("MESSAGE_ENCRYPTION_KEY"),

  // ── Email (Brevo HTTP API) ────────────────────────────────────────────────
  BREVO_API_KEY: required("BREVO_API_KEY"),
  EMAIL_FROM: process.env.EMAIL_FROM || "noreply@campuschat.app",
  ADMIN_EMAIL: required("ADMIN_EMAIL"),

  // ── App URL (used to build verification links) ───────────────────────────
  APP_URL: process.env.APP_URL || "http://localhost:5173",

  // ── Web Push (VAPID) ─────────────────────────────────────────────────────
  VAPID_PUBLIC_KEY: required("VAPID_PUBLIC_KEY"),
  VAPID_PRIVATE_KEY: required("VAPID_PRIVATE_KEY"),
  VAPID_EMAIL: required("VAPID_EMAIL"),

  // ── Web Push endpoint allowlist ──────────────────────────────────────────
  // Allowed endpoint host suffixes. A hostname must match an entry exactly or
  // be a subdomain of it (`host === suffix || host.endsWith("." + suffix)`).
  // These cover the push services browsers emit for Web Push subscriptions:
  //   - Chrome / Chromium / Edge (Chromium) / Android: fcm.googleapis.com
  //   - Firefox / Mozilla autopush: *.push.services.mozilla.com
  //     (includes updates.push.services.mozilla.com and autopush subdomains)
  //   - Safari / iOS / macOS web apps: *.push.apple.com (web.push.apple.com)
  //   - Edge / Windows Push Notification Services: *.notify.windows.com
  // The optional PUSH_ALLOWED_ENDPOINT_HOSTS env variable is a comma-separated
  // list of extra host suffixes (for example a self-hosted push gateway) that
  // is appended to this constant without code changes.
  PUSH_ALLOWED_ENDPOINT_HOSTS: Object.freeze([
    "fcm.googleapis.com",
    "push.services.mozilla.com",
    "push.apple.com",
    "notify.windows.com",
    ...parseHostSuffixList(process.env.PUSH_ALLOWED_ENDPOINT_HOSTS),
  ]),

  // ── Google Sign-In ───────────────────────────────────────────────────────
  // Deliberately OPTIONAL: a missing client id must never crash the server.
  // POST /google returns 503 until it is configured.
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID?.trim() || "",
  GOOGLE_REQUIRE_HD:
    (process.env.GOOGLE_REQUIRE_HD || "false").trim().toLowerCase() === "true",

  // ── Klipy GIF API ────────────────────────────────────────────────────────
  // OPTIONAL: missing key disables GIF search (503) but never crashes the
  // server. This value is only ever read server-side.
  KLIPY_API_KEY: process.env.KLIPY_API_KEY?.trim() || "",

  // ── Maintenance mode ─────────────────────────────────────────────────────
  // Emergency FORCE-ON override. The real toggle lives in the AppSettings
  // document so it can be changed without a redeploy. Both the backend-only
  // name and the legacy Vite name are accepted so existing deployments keep
  // working after this change.
  MAINTENANCE_FORCE_ON: truthy(
    process.env.MAINTENANCE_FORCE_ON || process.env.VITE_MAINTENANCE_MODE
  ),
  // Grace period before non-admin sockets are disconnected after maintenance
  // is switched on. Kept short so clients can show the maintenance screen.
  MAINTENANCE_GRACE_MS: parseInt(
    process.env.MAINTENANCE_GRACE_MS || "4000",
    10
  ),
};

if (!env.GOOGLE_CLIENT_ID) {
  console.warn(
    "[Startup] GOOGLE_CLIENT_ID is not set — Google sign-in is disabled (POST /google will return 503)."
  );
}

if (!env.KLIPY_API_KEY) {
  console.warn(
    "[Startup] KLIPY_API_KEY is not set — GIF search is disabled (GET /api/gifs/* will return 503)."
  );
}

export default env;
