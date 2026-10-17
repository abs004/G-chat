import { isProfane } from "./nicknameProfanity.js";

const NICKNAME_REGEX = /^[a-zA-Z0-9_]+$/;
const MIN_LENGTH = 3;
const MAX_LENGTH = 20;

/**
 * Validates a proposed nickname.
 *
 * Rules (in order):
 *   1. Must be a non-empty string after trimming.
 *   2. At least 3 characters long.
 *   3. At most 20 characters long.
 *   4. Only alphanumeric characters and underscores (a-z, A-Z, 0-9, _).
 *   5. Must not contain profanity (English or Manglish).
 *
 * @param {string} nickname
 * @returns {{ valid: boolean, message?: string }}
 */
export function validateNickname(nickname) {
  if (!nickname || typeof nickname !== "string" || nickname.trim().length === 0) {
    return { valid: false, message: "Nickname cannot be empty." };
  }

  const trimmed = nickname.trim();

  if (trimmed.length < MIN_LENGTH) {
    return {
      valid: false,
      message: `Nickname must be at least ${MIN_LENGTH} characters long.`,
    };
  }

  if (trimmed.length > MAX_LENGTH) {
    return {
      valid: false,
      message: `Nickname must be at most ${MAX_LENGTH} characters long.`,
    };
  }

  if (!NICKNAME_REGEX.test(trimmed)) {
    return {
      valid: false,
      message:
        "Nickname can only contain letters, numbers, and underscores.",
    };
  }

  if (isProfane(trimmed)) {
    return {
      valid: false,
      message: "Nickname contains inappropriate language.",
    };
  }

  return { valid: true };
}
