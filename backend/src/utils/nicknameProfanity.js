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

// ── NO THERI external Manglish profanity API ─────────────────────────────────
const DEFAULT_NO_THERI_URL = "https://profanity.abhix.me/check";
// Short timeout (3-5s) so a dead/unmaintained service can never block the
// nickname UI for long. Kept well under typical client/proxy timeouts.
const DEFAULT_NO_THERI_TIMEOUT_MS = 4000;

/**
 * Reads the API configuration at call time (not import time) so tests can
 * point at a mock without module-cache tricks.
 */
function getNoTheriConfig() {
  const url = process.env.NO_THERI_API_URL || DEFAULT_NO_THERI_URL;
  const parsed = Number.parseInt(process.env.NO_THERI_TIMEOUT_MS, 10);
  const timeoutMs =
    Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_NO_THERI_TIMEOUT_MS;
  return { url, timeoutMs };
}

function logServiceFailure(reason) {
  // Never log the nickname or any matched words — only the failure category.
  if (process.env.NODE_ENV === "test") return;
  console.error(
    `[Profanity] NO THERI check failed (${reason}); applying fail-closed policy.`
  );
}

/**
 * Error raised when the external NO THERI service cannot be used (timeout,
 * network failure, non-success status, invalid JSON or an unexpected shape).
 * Callers use this to apply the documented fail-closed policy instead of
 * silently letting a nickname through.
 */
export class ProfanityServiceError extends Error {
  constructor(reason) {
    super(`NO THERI profanity service unavailable: ${reason}`);
    this.name = "ProfanityServiceError";
    this.reason = reason;
  }
}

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
 * Synchronous, offline profanity check using only the local layers:
 *   1. English profanity via glin-profanity (whole-word, case-insensitive).
 *   2. Manglish (Malayalam written in English letters) via the custom dictionary,
 *      matched whole-word.
 *
 * Both tolerate capitalization, punctuation/whitespace, and repeated-letter
 * obfuscation, without aggressive substring matching.
 *
 * @param {string} nickname
 * @returns {boolean} true if profane
 */
export function hasLocalProfanity(nickname) {
  if (!nickname || typeof nickname !== "string") return false;

  const spaced = toSpaced(nickname);
  if (!spaced) return false;

  // ── 1. English check ────────────────────────────────────────────────────────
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
  const words = spaced.split(/\s+/).filter(Boolean);
  for (const word of words) {
    if (MANGLISH_TERMS.has(word) || MANGLISH_TERMS.has(collapseRepeats(word))) {
      return true;
    }
  }

  return false;
}

/**
 * Calls the NO THERI API for an additional Manglish check.
 *
 * Only the nickname is sent (in the `text` field). Throws ProfanityServiceError
 * on timeout, network error, non-2xx status, invalid JSON, or an unexpected
 * response shape. `contains_profanity` is the sole detection signal;
 * `profane_words` is not relied upon.
 *
 * @returns {Promise<boolean>}
 */
async function checkNoTheri(nickname, { url, timeoutMs }) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ text: nickname }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // Timeout (AbortSignal.timeout → TimeoutError), DNS/connection failure, etc.
    throw new ProfanityServiceError(
      err?.name === "TimeoutError" ? "timeout" : "network error"
    );
  }

  if (!response.ok) {
    throw new ProfanityServiceError(`non-success status ${response.status}`);
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new ProfanityServiceError("invalid JSON response");
  }

  if (
    !data ||
    typeof data !== "object" ||
    typeof data.contains_profanity !== "boolean"
  ) {
    throw new ProfanityServiceError("unexpected response shape");
  }

  return data.contains_profanity === true;
}

/**
 * Checks whether a nickname contains profanity using all three layers:
 *   1. Local English filter (glin-profanity).
 *   2. Local custom Manglish dictionary.
 *   3. The external NO THERI Manglish API.
 *
 * Layers 1-2 run first and short-circuit: a locally-detected term never
 * triggers an external request. If the NO THERI call fails in any way this
 * function throws a {@link ProfanityServiceError} — it never silently reports a
 * failed request as clean.
 *
 * @param {string} nickname
 * @returns {Promise<boolean>} true if profane
 * @throws {ProfanityServiceError} when the external service cannot be used
 */
export async function isProfane(nickname) {
  if (!nickname || typeof nickname !== "string") return false;

  // Local layers — always available, never depend on the network.
  if (hasLocalProfanity(nickname)) return true;

  // External layer.
  try {
    return await checkNoTheri(nickname, getNoTheriConfig());
  } catch (err) {
    if (err instanceof ProfanityServiceError) {
      logServiceFailure(err.reason);
    }
    throw err;
  }
}

// ── Message masking ──────────────────────────────────────────────────────────
//
// Masking reuses the SAME local detection rules as the nickname filter above:
// glin-profanity (English, whole-word) + the custom Manglish dictionary, with
// the same case/punctuation/repeated-letter normalization. It deliberately does
// NOT call the external NO THERI service: masking needs to locate exact spans,
// the API returns no positions, and a per-message network dependency would make
// message delivery slow/fail. The local layers are deterministic and always
// available, so a message is never rejected or delayed because of the filter.

const WORD_PART = /^[A-Za-z0-9]+$/;
// Bound for the single-character obfuscation scan; no real term is this long.
const MAX_OBFUSCATED_CHARS = 32;

/**
 * True when a single alphanumeric word is profane under the same rules as
 * {@link hasLocalProfanity}: whole-word English + whole-word Manglish,
 * case-insensitive, tolerant of repeated letters.
 */
function isProfaneWordToken(token) {
  const lower = token.toLowerCase();

  if (checkProfanity(lower, ENGLISH_CONFIG).containsProfanity) return true;

  const collapsed = collapseRepeats(lower);
  if (
    collapsed !== lower &&
    checkProfanity(collapsed, ENGLISH_CONFIG).containsProfanity
  ) {
    return true;
  }

  return MANGLISH_TERMS.has(lower) || MANGLISH_TERMS.has(collapsed);
}

/**
 * Masks profanity in free-form chat text.
 *
 * Every detected profane word is replaced with `****`; non-profane words,
 * punctuation, whitespace and casing are preserved. Detection matches the
 * nickname filter (English + Manglish, whole-word, case-insensitive, repeated
 * letters) and also handles terms split across single characters, e.g.
 * `f.u.c.k` or `f u c k`.
 *
 * Underscores are treated as word separators (as the nickname filter does), so
 * `thayoli_2004` becomes `****_2004`.
 *
 * The function is idempotent: masking already-masked text leaves it unchanged.
 *
 * @param {string} text
 * @returns {string} text with profane words replaced by `****`
 */
export function maskProfanity(text) {
  if (!text || typeof text !== "string") return text;

  const parts = text.match(/[A-Za-z0-9]+|[^A-Za-z0-9]+/g);
  if (!parts) return text;

  const isWord = (part) => WORD_PART.test(part);

  // Pass 1 — mask each wholly-profane word, keeping its surrounding separators.
  const masked = parts.map((part) =>
    isWord(part) && isProfaneWordToken(part) ? "****" : part
  );

  // Pass 2 — mask terms obfuscated as separated single characters ("f u c k",
  // "f.u.c.k"). This mirrors the joined/spaced normalization used for nicknames.
  const isSingleCharWord = (index) =>
    index >= 0 &&
    index < parts.length &&
    isWord(parts[index]) &&
    parts[index].length === 1;

  let index = 0;
  while (index < parts.length) {
    if (!isSingleCharWord(index)) {
      index += 1;
      continue;
    }

    // Maximal run of single-character words joined by non-word separators.
    let runEnd = index;
    while (
      runEnd + 2 < parts.length &&
      !isWord(parts[runEnd + 1]) &&
      isSingleCharWord(runEnd + 2)
    ) {
      runEnd += 2;
    }

    // Look for a contiguous window inside the run that spells a profane term.
    let windowStart = index;
    while (windowStart <= runEnd) {
      let chars = "";
      let matchedEnd = -1;

      for (let stop = windowStart; stop <= runEnd; stop += 2) {
        chars += parts[stop];
        if (chars.length < 3) continue;
        if (chars.length > MAX_OBFUSCATED_CHARS) break;

        if (isProfaneWordToken(chars)) {
          matchedEnd = stop;
          break;
        }
      }

      if (matchedEnd !== -1) {
        // Collapse the whole obfuscated span into one mask.
        for (let k = windowStart; k <= matchedEnd; k += 1) masked[k] = "";
        masked[windowStart] = "****";
        windowStart = matchedEnd + 2;
      } else {
        windowStart += 2;
      }
    }

    index = runEnd + 1;
  }

  return masked.join("");
}
