import sanitize from "mongo-sanitize";

// The user-visible limit: 1000 characters of *plaintext*.
export const MAX_CONTENT_LENGTH = 1000;

// Encrypted payload format produced by utils/crypto.js:
//   iv (12 bytes = 24 hex) : authTag (16 bytes = 32 hex) : ciphertext (hex)
const ENCRYPTED_CONTENT_RE = /^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/i;

/** True when `value` is an encrypted message payload rather than plaintext. */
export function isEncryptedContent(value) {
  return typeof value === "string" && ENCRYPTED_CONTENT_RE.test(value);
}

/**
 * Sanitizes, trims and validates plaintext message content.
 *
 * @param {unknown} content
 * @returns {string} the trimmed plaintext
 * @throws {Error} "Message cannot be empty" or "Message too long"
 */
export function validatePlaintextContent(content) {
  const sanitized = sanitize(content);
  const trimmed = typeof sanitized === "string" ? sanitized.trim() : "";

  if (!trimmed) {
    throw new Error("Message cannot be empty");
  }
  if (trimmed.length > MAX_CONTENT_LENGTH) {
    throw new Error("Message too long");
  }

  return trimmed;
}

/**
 * Model-level pre-save guard.
 *
 * Plaintext content (direct service calls / future REST routes) is normalized
 * and size-checked. Encrypted content is passed through unchanged: the send
 * path already enforced the 1000-character plaintext limit *before* encryption,
 * and applying that limit to ciphertext (IV + auth tag + hex overhead) would
 * reject otherwise valid messages.
 *
 * @param {unknown} content
 * @returns {string}
 */
export function prepareMessageContent(content) {
  if (isEncryptedContent(content)) return content;
  return validatePlaintextContent(content);
}
