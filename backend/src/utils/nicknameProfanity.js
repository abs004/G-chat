import { checkProfanity, collapseSpacedCharacters } from "glin-profanity";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const manglishList = require("../data/manglish-profanity.json");

// Lower-cased Manglish terms for O(1) whole-word lookups.
const MANGLISH_TERMS = new Set(manglishList.map((term) => term.toLowerCase()));

/**
 * English detection config for glin-profanity.
 *
 * - `languages: ["english"]` — English only. No other language dictionary is
 *   enabled (Hindi and the rest stay off).
 * - `wordBoundaries: true` — required so detection is whole-word. Without it,
 *   glin falls back to substring matching and flags innocent nicknames such as
 *   "class", "grass", "pass", "bass" or "scunthorpe".
 * - `allowObfuscatedMatch: false` — this option ALSO forces substring matching
 *   internally (it ignores `wordBoundaries`), which produces the same excessive
 *   false positives. Repeated-letter obfuscation is handled explicitly below
 *   instead, which is both safer and predictable.
 */
const ENGLISH_CONFIG = {
  languages: ["english"],
  wordBoundaries: true,
  allowObfuscatedMatch: false,
};

/**
 * Collapses any run of repeated characters to a single character
 * ("fuuuck" -> "fuck", "thayoliii" -> "thayoli").
 *
 * The raw (uncollapsed) form is always checked too, so legitimate double
 * letters are never lost ("ass" -> "ass", never "as").
 */
const collapseRepeats = (text) => text.replace(/(.)\1+/g, "$1");

/**
 * Normalizes raw input into space-separated words:
 *   - lower-cases it,
 *   - replaces any punctuation / whitespace / underscore with a space,
 *   - collapses single characters that were spaced out ("f u c k" -> "fuck").
 */
const toSpaced = (text) =>
  collapseSpacedCharacters(text.toLowerCase().replace(/[^a-z0-9]+/g, " ")).trim();

/** Removes all separators entirely ("f_uck" -> "fuck"). */
const toJoined = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Checks whether a nickname contains profanity.
 *
 * Two checks are performed:
 *   1. English profanity via glin-profanity (whole-word, case-insensitive).
 *   2. Manglish (Malayalam written in English letters) profanity via a custom
 *      dictionary using whole-word matching.
 *
 * Both checks tolerate capitalization and are resilient to repeated-letter
 * obfuscation, without the aggressive substring matching that would reject
 * harmless nicknames.
 *
 * @param {string} nickname
 * @returns {boolean} true if profane
 */
export function isProfane(nickname) {
  if (!nickname || typeof nickname !== "string") return false;

  const spaced = toSpaced(nickname);
  if (!spaced) return false;

  // ── 1. English check ────────────────────────────────────────────────────────
  // Check the normalized text as-is and with repeated letters collapsed, in both
  // the space-separated and fully-joined forms.
  const joined = toJoined(nickname);
  const englishInputs = [
    spaced,
    collapseRepeats(spaced),
    joined,
    collapseRepeats(joined),
  ];

  for (const input of englishInputs) {
    if (input && checkProfanity(input, ENGLISH_CONFIG).containsProfanity) {
      return true;
    }
  }

  // ── 2. Manglish check (whole-word) ──────────────────────────────────────────
  // Compare each word individually so a prohibited term is only rejected when it
  // IS the word — innocent words that merely contain it as a substring pass.
  const words = spaced.split(/\s+/).filter(Boolean);
  for (const word of words) {
    if (MANGLISH_TERMS.has(word) || MANGLISH_TERMS.has(collapseRepeats(word))) {
      return true;
    }
  }

  return false;
}
