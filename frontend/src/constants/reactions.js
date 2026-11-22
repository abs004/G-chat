/**
 * Quick reactions shown in the message action menu.
 *
 * Must stay in sync with `backend/src/config/reactions.js`; the frontend and
 * backend are separate packages, so the list is duplicated rather than
 * imported across the build boundary.
 */
export const ALLOWED_REACTIONS = Object.freeze([
  "👍",
  "❤️",
  "😂",
  "😮",
  "😢",
  "🔥",
]);

/** Human-readable names used for aria-labels on buttons and chips. */
export const REACTION_LABELS = Object.freeze({
  "👍": "thumbs up",
  "❤️": "heart",
  "😂": "laughing",
  "😮": "surprised",
  "😢": "sad",
  "🔥": "fire",
});

export const reactionLabel = (emoji) => REACTION_LABELS[emoji] || "reaction";

export default ALLOWED_REACTIONS;
