import { isProfane, ProfanityServiceError } from "./nicknameProfanity.js";

const NICKNAME_REGEX = /^[a-zA-Z0-9_]+$/;
const MIN_LENGTH = 3;
const MAX_LENGTH = 20;

export const PROFANITY_MESSAGE = "Nickname contains inappropriate language.";

/**
 * Shown when the external NO THERI service cannot be reached. We apply a
 * fail-CLOSED policy: rather than risk letting a profane nickname through when
 * the remote filter is unavailable, the submission is rejected with a clear,
 * retryable message. Local English/Manglish checks still run first, so obvious
 * profanity is rejected with the normal profanity message even while the
 * service is down.
 */
export const SERVICE_UNAVAILABLE_MESSAGE =
  "Nickname validation is temporarily unavailable. Please try again.";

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
  // persists a nickname before the check has completed.
  try {
    if (await isProfane(trimmed)) {
      return { valid: false, message: PROFANITY_MESSAGE, code: "PROFANITY" };
    }
  } catch (err) {
    if (err instanceof ProfanityServiceError) {
      return {
        valid: false,
        message: SERVICE_UNAVAILABLE_MESSAGE,
        code: "SERVICE_UNAVAILABLE",
      };
    }
    throw err;
  }

  return { valid: true };
}
