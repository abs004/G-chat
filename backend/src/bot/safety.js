import { createRequire } from "module";
import { containsProfanity } from "../utils/profanity.js";

const require = createRequire(import.meta.url);
const BLOCKED_PHRASES = require("../data/botBlockedPhrases.json");
const CRISIS_TERMS = require("../data/botCrisisTerms.json");

export const MAX_BOT_REPLY_LENGTH = 240;

/**
 * Normalizes text for phrase matching: lower-case, strip punctuation and
 * collapse whitespace, while keeping word boundaries. Single terms are padded
 * so "die" never matches inside "diet".
 */
const normalize = (text) =>
  String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const NORMALIZED_BLOCKED = BLOCKED_PHRASES.map(normalize).filter(Boolean);
const NORMALIZED_CRISIS = CRISIS_TERMS.map(normalize).filter(Boolean);

const containsNormalizedPhrase = (normalized, phrase) => {
  if (!normalized || !phrase) return false;
  return ` ${normalized} `.includes(` ${phrase} `);
};

/** True when the bot reply contains a phrase that violates the product rules. */
export function containsBlockedPhrase(text) {
  const normalized = normalize(text);
  return NORMALIZED_BLOCKED.some((phrase) =>
    containsNormalizedPhrase(normalized, phrase)
  );
}

/** True when the user's text mentions self-harm or hopelessness. */
export function containsCrisisLanguage(text) {
  const normalized = normalize(text);
  return NORMALIZED_CRISIS.some((phrase) =>
    containsNormalizedPhrase(normalized, phrase)
  );
}

/**
 * Cleans and validates a model reply before it is shown to the user.
 *
 * Rejects empty output, output over 240 characters, blocked phrases and any
 * local profanity. The external NO THERI service is never called here.
 *
 * @param {unknown} raw
 * @returns {{ ok: true, text: string } | { ok: false, reason: string }}
 */
export function prepareBotReply(raw) {
  if (typeof raw !== "string") {
    return { ok: false, reason: "empty" };
  }

  const text = raw
    .normalize("NFKC")
    // Strip common markdown decoration: emphasis, code ticks, headings and
    // list dashes at the start of a line.
    .replace(/[*`#]+/g, "")
    .replace(/^[ \t]*[-–—]+[ \t]*/gm, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!text) return { ok: false, reason: "empty" };
  if (text.length > MAX_BOT_REPLY_LENGTH) {
    return { ok: false, reason: "too-long" };
  }
  if (containsBlockedPhrase(text)) {
    return { ok: false, reason: "blocked-phrase" };
  }
  if (containsProfanity(text)) {
    return { ok: false, reason: "profanity" };
  }

  return { ok: true, text };
}

export default {
  containsBlockedPhrase,
  containsCrisisLanguage,
  prepareBotReply,
  MAX_BOT_REPLY_LENGTH,
};
