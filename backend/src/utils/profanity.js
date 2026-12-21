import {
  checkProfanity,
  collapseSpacedCharacters,
  normalizeUnicode,
} from "glin-profanity";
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
// Third-party, community-run service. No permission, endorsement, affiliation,
// or uptime guarantee is documented in this repository; confirm the operator
// permits your use before relying on it.
// Hardcoded deliberately: the old NO_THERI_API_URL and NO_THERI_TIMEOUT_MS
// environment variables are ignored. See README "Third-party services" before
// replacing or disabling this check.
const NO_THERI_URL = "https://profanity.abhix.me/check";
// Short timeout (3-5s) so a dead/unmaintained service can never block the
// nickname UI for long. Kept well under typical client/proxy timeouts.
const NO_THERI_TIMEOUT_MS = 4000;

/**
 * Returns the fixed third-party API configuration. Kept as a function so the
 * call site remains unchanged; no environment variables are read.
 */
function getNoTheriConfig() {
  return { url: NO_THERI_URL, timeoutMs: NO_THERI_TIMEOUT_MS };
}

function logServiceFailure(reason) {
  // Never log the nickname or any matched words — only the failure category.
  console.warn(
    `[Profanity] NO THERI check failed (${reason}); falling back to local check result.`
  );
}

/**
 * Error raised when the external NO THERI service cannot be used (timeout,
 * network failure, non-success status, invalid JSON or an unexpected shape).
 * `isProfane` catches it, logs the reason, and falls back to the local result.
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

// ── Nickname normalisation ───────────────────────────────────────────────────
//
// Nicknames must not be locked out by obvious obfuscation. These substitutions
// are applied to a COPY of the nickname; the raw form is always checked too so
// a legitimate name is never rejected merely because a digit maps to a letter.
const LEET_SUBSTITUTIONS = {
  0: "o",
  1: "i",
  2: "z",
  3: "e",
  4: "a",
  5: "s",
  6: "g",
  7: "t",
  8: "b",
  9: "g",
  "@": "a",
  $: "s",
  "!": "i",
  "(": "c",
  "<": "c",
  "{": "c",
  "[": "c",
  "+": "t",
  "&": "e",
  "#": "h",
  "|": "i",
  "€": "e",
  "¥": "y",
  "§": "s",
  "®": "r",
  "©": "c",
  "†": "t",
};

const LEET_PATTERN = /[0-9@$!(){}[\]<>+&#|€¥§®©†]/g;
const mapLeet = (text) =>
  text.replace(LEET_PATTERN, (char) => LEET_SUBSTITUTIONS[char] ?? char);

/** Applies Unicode folding (diacritics, fullwidth and homoglyphs) and lowercases. */
const normalizeLookAlikes = (text) => normalizeUnicode(text).toLowerCase();

/** Splits a normalized string into alphanumeric tokens. */
const toAlphanumericTokens = (text) =>
  text.replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);

/**
 * Synchronous, offline profanity check for nicknames.
 *
 * Uses the SAME English + Manglish word lists and the SAME whole-word /
 * compound / inflection rules as {@link maskProfanity}, so a nickname is
 * rejected exactly when the chat filter would mask it as a standalone token.
 *
 * Nicknames additionally tolerate and normalize:
 *   - mixed case,
 *   - repeated characters ("fuuuck"),
 *   - separators / spaced characters ("f_u_c_k", "f u c k", "fu.ck"),
 *   - leetspeak and symbol substitutions ("sh1t", "@ss", "f*ck", "f4ck"),
 *   - accents, fullwidth characters and common Unicode homoglyphs ("fück",
 *     "ｆｕｃｋ").
 *
 * Matching remains whole-word. Combined with the same compound/inflection rules
 * used for chat, harmless words that merely contain a bad substring
 * ("class", "grass", "assassin", "butter", "cocky") are not blocked.
 *
 * This function never calls the external NO THERI service. Callers that want
 * the external Manglish layer should use {@link isProfane}.
 *
 * @param {string} nickname
 * @returns {boolean} true if the nickname contains blocked profanity
 */
export function containsProfanity(nickname) {
  if (!nickname || typeof nickname !== "string") return false;

  const normalized = normalizeLookAlikes(nickname);
  if (!normalized.trim()) return false;

  // Raw form + leetspeak-folded form. The raw form keeps literal dictionary
  // entries such as "f*ck" and "sh!t" intact; the folded form catches "@ss",
  // "$hit", "f4ck" and similar substitutions.
  const forms = new Set([normalized, mapLeet(normalized)]);

  for (const form of forms) {
    // 1. Direct whole-word dictionary check (case-insensitive).
    if (checkProfanity(form, ENGLISH_CONFIG).containsProfanity) return true;

    // 2. Token-by-token check using the exact rules the chat mask uses. This is
    //    what catches compounds ("fuckyou", "badass"), inflections
    //    ("assholes") and Manglish terms.
    const tokens = toAlphanumericTokens(form);
    for (const token of tokens) {
      if (isProfaneWordToken(token)) return true;
    }

    // 3. Joined form catches separators and spaced-out characters
    //    ("f_u_c_k", "f u c k", "fu.ck", "thayoli_2004").
    const joined = tokens.join("");
    if (joined && isProfaneWordToken(joined)) return true;

    const collapsed = collapseRepeats(joined);
    if (collapsed !== joined && isProfaneWordToken(collapsed)) return true;
  }

  return false;
}

/**
 * Backwards-compatible local-only check. Delegates to {@link containsProfanity}
 * so every internal caller (GIF search, nickname validation) shares one rule
 * set with chat masking.
 *
 * @param {string} nickname
 * @returns {boolean} true if profane
 */
export function hasLocalProfanity(nickname) {
  return containsProfanity(nickname);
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
 *   1. Local English/Manglish filter (shared with chat masking).
 *   2. Local custom Manglish dictionary (part of layer 1).
 *   3. The external NO THERI Manglish API.
 *
 * Layers 1-2 run first and short-circuit: a locally-detected term never
 * triggers an external request. If the NO THERI call fails in any way, this
 * function logs the failure reason and falls back to the local result (clean,
 * because the local check already passed before the external call).
 *
 * @param {string} nickname
 * @returns {Promise<boolean>} true if profane
 */
export async function isProfane(nickname) {
  if (!nickname || typeof nickname !== "string") return false;

  // Local layers — always available, never depend on the network.
  if (hasLocalProfanity(nickname)) return true;

  // External layer. The local check above already passed, so a service failure
  // falls back to accepting the local result rather than blocking validation.
  try {
    return await checkNoTheri(nickname, getNoTheriConfig());
  } catch (err) {
    if (err instanceof ProfanityServiceError) {
      logServiceFailure(err.reason);
      return false;
    }
    throw err;
  }
}

// ── Message masking ──────────────────────────────────────────────────────────
//
// Masking builds on the SAME local detection layers as the nickname filter
// above: glin-profanity (English, whole-word) + the custom Manglish dictionary,
// with the same case/punctuation/repeated-letter normalization, plus a small
// joined/inflected variant layer (see isProfaneWordToken). It deliberately does
// NOT call the external NO THERI service: masking needs to locate exact spans,
// the API returns no positions, and a per-message network dependency would make
// message delivery slow/fail. The local layers are deterministic and always
// available, so a message is never rejected or delayed because of the filter.

const WORD_PART = /^[A-Za-z0-9]+$/;
// Bound for the single-character obfuscation scan; no real term is this long.
const MAX_OBFUSCATED_CHARS = 32;
// Guards against pathological recursion on crafted tokens.
const MAX_WORD_DERIVATION_DEPTH = 3;

/**
 * Innocent words that commonly sit on either side of a profane word in a
 * joined form ("fuck" + "you", "bad" + "ass", "horse" + "shit"). A compound is
 * only masked when the *other* side is detected as profane, so innocent words
 * such as "assassin", "peacock" or "butter" are left alone.
 */
const LEADING_PARTICLES = new Set([
  "bad", "big", "bull", "cluster", "crazy", "dip", "dumb", "fat", "half",
  "hard", "horse", "jack", "kick", "lil", "little", "mother", "sad", "smart",
  "sonofa", "stupid", "un",
]);

const TRAILING_PARTICLES = new Set([
  "ass", "bag", "bitch", "boy", "clown", "face", "faced", "fuck", "hat",
  "head", "hole", "holes", "kisser", "kissing", "licker", "licking", "load",
  "mone", "nut", "nuts", "off", "shit", "stain", "stick", "sucker",
  "sucking", "tard", "u", "wad", "weed", "wit", "wipe", "you",
]);

/**
 * Suffixes that only change inflection (plural/past), so they can be stripped
 * from any detected profane stem: "fucks", "fuckers", "assholes", "pussies",
 * "myres".
 */
const INFLECTIONAL_SUFFIXES = ["s", "es", "ies", "ied"];

/**
 * Suffixes that can turn a profane root into an innocent derived word
 * ("cock" + "y" = "cocky", "butt" + "ing" = "butting"). These are only
 * stripped for the unambiguous roots listed below.
 */
const DERIVATIONAL_SUFFIXES = ["ings", "ing", "ed", "y", "ery", "ters", "ter"];

const DERIVATIONAL_ROOTS = new Set([
  "arsehole", "asshole", "badass", "bastard", "bitch", "bollocks",
  "bullshit", "clusterfuck", "cunt", "dickhead",
  "dumbass", "fuck", "fuckface", "fucker", "fucking", "jackass",
  "motherfucker", "pussy", "shit", "shithead", "slut", "sonofabitch",
  "twat", "wank",
]);

/** Removes exactly one doubled trailing letter ("shitt" -> "shit"). */
const stripOneTrailingRepeat = (text) => text.replace(/(.)\1$/, "$1");

/**
 * Base detection: the same whole-word English + Manglish rules used by the
 * nickname filter, tolerant of repeated letters.
 */
function isBaseProfaneWord(lower) {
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
 * True when a known particle plus a detected profane remainder (or vice versa)
 * forms a compound: "fuck"+"you", "bad"+"ass", "horse"+"shit".
 */
function hasProfaneCompound(lower, depth) {
  for (const particle of LEADING_PARTICLES) {
    if (lower.length > particle.length && lower.startsWith(particle)) {
      if (isProfaneWordToken(lower.slice(particle.length), depth + 1)) {
        return true;
      }
    }
  }

  for (const particle of TRAILING_PARTICLES) {
    if (lower.length > particle.length && lower.endsWith(particle)) {
      if (isProfaneWordToken(lower.slice(0, -particle.length), depth + 1)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * True when a single alphanumeric word is profane under the same rules as
 * {@link hasLocalProfanity}: whole-word English + whole-word Manglish,
 * case-insensitive, tolerant of repeated letters.
 *
 * Also recognises common joined forms ("fuckyou", "badass", "horseshit"),
 * plural/inflected forms ("fucks", "assholes", "pussies") and a small set of
 * safe derivations ("bitchy", "shitting", "jackassery"). Innocent look-alikes
 * ("assassin", "classic", "butter", "cocky", "butting") are not masked.
 */
function isProfaneWordToken(token, depth = 0) {
  const lower = token.toLowerCase();
  if (!lower) return false;
  if (isBaseProfaneWord(lower)) return true;
  if (depth >= MAX_WORD_DERIVATION_DEPTH) return false;

  if (hasProfaneCompound(lower, depth)) return true;

  // Inflectional suffixes: safe for any profane stem, including compound stems
  // ("fuckheads", "horseshits", "badasses").
  for (const suffix of INFLECTIONAL_SUFFIXES) {
    if (lower.length <= suffix.length + 2 || !lower.endsWith(suffix)) continue;
    const stem = lower.slice(0, -suffix.length);
    if (isBaseProfaneWord(stem) || hasProfaneCompound(stem, depth + 1)) {
      return true;
    }
    if ((suffix === "ies" || suffix === "ied") && isBaseProfaneWord(stem + "y")) {
      return true;
    }
  }

  // Derivational suffixes: restricted to unambiguous roots so innocent words
  // such as "cocky", "dicky", "butty", "butting" and "butter" are not masked.
  for (const suffix of DERIVATIONAL_SUFFIXES) {
    if (lower.length <= suffix.length + 2 || !lower.endsWith(suffix)) continue;
    const stem = lower.slice(0, -suffix.length);
    const unDoubled = stripOneTrailingRepeat(stem);
    const collapsed = collapseRepeats(stem);
    if (
      DERIVATIONAL_ROOTS.has(stem) ||
      DERIVATIONAL_ROOTS.has(unDoubled) ||
      DERIVATIONAL_ROOTS.has(collapsed) ||
      MANGLISH_TERMS.has(stem) ||
      MANGLISH_TERMS.has(unDoubled) ||
      MANGLISH_TERMS.has(collapsed)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Masks profanity in free-form chat text.
 *
 * Every detected profane word is replaced with `****`; non-profane words,
 * punctuation, whitespace and casing are preserved. Detection uses the same
 * English + Manglish layers as the nickname filter (whole-word, case-
 * insensitive, repeated letters) and additionally handles common joined or
 * inflected forms ("fuckyou", "badass", "assholes", "bitchy") and terms split
 * across single characters, e.g. `f.u.c.k` or `f u c k`.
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
