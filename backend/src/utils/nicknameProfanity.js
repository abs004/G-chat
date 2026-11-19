/**
 * Backwards-compatible re-export.
 *
 * The shared profanity module lives in ./profanity.js. Chat masking, nickname
 * detection and the external Manglish layer all use that one implementation so
 * their word lists and normalisation cannot drift apart.
 */
export {
  ProfanityServiceError,
  containsProfanity,
  hasLocalProfanity,
  isProfane,
  maskProfanity,
} from "./profanity.js";
