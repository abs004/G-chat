import net from "node:net";
import env from "../config/env.js";
import PushSubscription from "../models/PushSubscription.js";

export const INVALID_PUSH_SUBSCRIPTION_MESSAGE =
  "Invalid push subscription";
export const MAX_PUSH_ENDPOINT_LENGTH = 2048;
export const PUSH_REQUEST_TIMEOUT_MS = 10_000;

const MAX_KEY_LENGTH = 128;
const P256DH_BYTES = 65;
const AUTH_BYTES = 16;
const P256DH_UNCOMPRESSED_PREFIX = 0x04;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;
const ALLOWED_SUBSCRIPTION_FIELDS = new Set([
  "endpoint",
  "expirationTime",
  "keys",
]);
const ALLOWED_KEY_FIELDS = new Set(["p256dh", "auth"]);

const isPlainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Strict base64url decoder for subscription keys. Rejects whitespace, invalid
 * characters, bad padding, non-canonical trailing bits, and wrong byte lengths.
 */
const decodeBase64UrlBytes = (value, expectedBytes) => {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_KEY_LENGTH ||
    !BASE64URL_PATTERN.test(value)
  ) {
    return null;
  }

  const unpadded = value.replace(/=+$/, "");
  const paddingLength = value.length - unpadded.length;
  if (unpadded.length % 4 === 1) return null;

  const requiredPadding = (4 - (unpadded.length % 4)) % 4;
  if (paddingLength !== 0 && paddingLength !== requiredPadding) return null;

  let bytes;
  try {
    bytes = Buffer.from(unpadded, "base64url");
  } catch {
    return null;
  }

  if (bytes.length !== expectedBytes) return null;
  if (bytes.toString("base64url") !== unpadded) return null;
  return bytes;
};

export const isValidPushP256dh = (value) => {
  const bytes = decodeBase64UrlBytes(value, P256DH_BYTES);
  return Boolean(bytes) && bytes[0] === P256DH_UNCOMPRESSED_PREFIX;
};

export const isValidPushAuth = (value) =>
  Boolean(decodeBase64UrlBytes(value, AUTH_BYTES));

export const isPushHostAllowed = (
  hostname,
  allowedHosts = env.PUSH_ALLOWED_ENDPOINT_HOSTS
) => {
  if (typeof hostname !== "string" || hostname.length === 0) return false;
  const host = hostname.toLowerCase();
  return allowedHosts.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`)
  );
};

/**
 * Validates a push endpoint with the WHATWG URL parser and the configured
 * allowlist. Requirements: https only, no credentials, no non-default port,
 * no IP literal, no whitespace/backslash parser tricks, length <= 2048, and a
 * hostname equal to or a subdomain of an allowlisted push service.
 */
export const isAllowedPushEndpoint = (
  endpoint,
  { allowedHosts = env.PUSH_ALLOWED_ENDPOINT_HOSTS } = {}
) => {
  if (
    typeof endpoint !== "string" ||
    endpoint.length === 0 ||
    endpoint.length > MAX_PUSH_ENDPOINT_LENGTH
  ) {
    return false;
  }

  // The WHATWG parser is more permissive than web-push's legacy url.parse for
  // backslashes and control/whitespace characters; reject them up front.
  if (/[\s\\\u0000-\u001f\u007f]/.test(endpoint)) return false;

  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  // WHATWG URL omits the default port, so ":443" and no port are both "".
  if (parsed.port !== "" && parsed.port !== "443") return false;

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname.endsWith(".")) return false;

  const bareHostname = hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(hostname) !== 0 || net.isIP(bareHostname) !== 0) return false;

  return isPushHostAllowed(hostname, allowedHosts);
};

/**
 * Validates and normalizes the browser PushSubscription JSON to the exact
 * fields we store. Returns null for any malformed/unknown field so callers can
 * send one generic error without echoing the submitted endpoint.
 */
export const normalizePushSubscription = (input) => {
  if (!isPlainObject(input)) return null;

  if (Object.keys(input).some((key) => !ALLOWED_SUBSCRIPTION_FIELDS.has(key))) {
    return null;
  }
  if (!isAllowedPushEndpoint(input.endpoint)) return null;
  if (!isPlainObject(input.keys)) return null;
  if (Object.keys(input.keys).some((key) => !ALLOWED_KEY_FIELDS.has(key))) {
    return null;
  }
  if (!isValidPushP256dh(input.keys.p256dh)) return null;
  if (!isValidPushAuth(input.keys.auth)) return null;

  let expirationTime = null;
  if (Object.prototype.hasOwnProperty.call(input, "expirationTime")) {
    const value = input.expirationTime;
    if (
      value !== null &&
      (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    ) {
      return null;
    }
    expirationTime = value;
  }

  return {
    endpoint: input.endpoint,
    expirationTime,
    keys: {
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
    },
  };
};

/**
 * Re-checks a stored subscription's endpoint immediately before web-push.
 * Rows saved before validation existed (or modified out of band) are marked
 * detached so they are skipped now and by future active-subscription queries.
 * Logs only the user id — never the endpoint or keys.
 */
export const ensureStoredSubscriptionEndpointValid = async (
  subscriptionDoc,
  options = {}
) => {
  if (isAllowedPushEndpoint(subscriptionDoc?.subscription?.endpoint, options)) {
    return true;
  }

  const userId = subscriptionDoc?.userId?.toString?.() || "unknown";
  try {
    if (subscriptionDoc?._id) {
      await PushSubscription.updateOne(
        { _id: subscriptionDoc._id },
        { $set: { detached: true } }
      );
    }
  } catch (err) {
    console.error(
      `[Push] Failed to detach subscription with invalid endpoint for user ${userId}: ${err.message}`
    );
  }

  console.warn(
    `[Push] Detached subscription with invalid endpoint for user ${userId}`
  );
  return false;
};

export default {
  INVALID_PUSH_SUBSCRIPTION_MESSAGE,
  MAX_PUSH_ENDPOINT_LENGTH,
  PUSH_REQUEST_TIMEOUT_MS,
  isValidPushP256dh,
  isValidPushAuth,
  isPushHostAllowed,
  isAllowedPushEndpoint,
  normalizePushSubscription,
  ensureStoredSubscriptionEndpointValid,
};
