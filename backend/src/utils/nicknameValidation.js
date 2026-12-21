import { isProfane } from "./profanity.js";

const NICKNAME_REGEX = /^[a-zA-Z0-9_]+$/;
const MIN_LENGTH = 3;
const MAX_LENGTH = 20;

export const PROFANITY_MESSAGE = "That name isn't allowed, please choose another";

/**
 * Validates a proposed nickname.
 *
 * Rules (in order):
 *   1. Must be a non-empty string after trimming.
 *   2. At least 3 characters long.
 *   3. At most 20 characters long.
 *   4. Only alphanumeric characters and underscores (a-z, A-Z, 0-9, _).
 *   5. Must not contain profanity (English, local Manglish dictionary, or the
 *      external NO THERI Manglish API).
 *
 * Format rules are checked first and are fully synchronous, so no external
 * request is made for input that already fails them.
 *
 * @param {string} nickname
 * @returns {Promise<{ valid: boolean, message?: string, code?: string }>}
 */
export async function validateNickname(nickname) {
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

  // Profanity check (local layers + external API). Awaited so the caller never
  // persists a nickname before the check has completed. If the external API
  // fails, isProfane warns and falls back to the local check result.
  if (await isProfane(trimmed)) {
    return { valid: false, message: PROFANITY_MESSAGE, code: "PROFANITY" };
  }

  return { valid: true };
}
