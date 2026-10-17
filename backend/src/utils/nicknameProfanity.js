import { checkProfanity } from "glin-profanity";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const manglishList = require("../data/manglish-profanity.json");

/**
 * Checks whether a nickname contains profanity.
 *
 * Two checks are performed:
 *   1. English profanity via glin-profanity (with obfuscation detection).
 *   2. Manglish (Malayalam written in English letters) profanity via a
 *      custom word list using whole-word matching.
 *
 * @param {string} nickname
 * @returns {boolean} true if profane
 */
export function isProfane(nickname) {
  if (!nickname || typeof nickname !== "string") return false;

  // ── 1. English check ────────────────────────────────────────────────────────
  const englishResult = checkProfanity(nickname, {
    languages: ["english"],
    allowObfuscatedMatch: true,
  });

  if (englishResult?.hasProfanity) return true;

  // ── 2. Manglish check ───────────────────────────────────────────────────────
  const normalized = nickname.toLowerCase();

  for (const word of manglishList) {
    // Whole-word aware match: word must not be a substring of a longer token.
    // We split the nickname on non-alphanumeric characters and compare tokens.
    const tokens = normalized.split(/[^a-z0-9]+/);
    if (tokens.includes(word.toLowerCase())) return true;
  }

  return false;
}
