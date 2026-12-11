/**
 * Emoji reactions.
 *
 * This is the single backend source of truth for the allowlist. The frontend
 * keeps the same list in `frontend/src/constants/reactions.js` because the two
 * packages are built separately; keep them in sync.
 */
export const ALLOWED_REACTIONS = Object.freeze([
  "👍",
  "❤️",
  "😂",
  "😮",
  "😢",
  "🔥",
]);

const ALLOWED_REACTION_SET = new Set(ALLOWED_REACTIONS);

/** True only for an exact string from the allowlist. */
export const isAllowedReaction = (emoji) =>
  typeof emoji === "string" && ALLOWED_REACTION_SET.has(emoji);

/**
 * Shapes stored reactions for ONE viewer. The output deliberately contains no
 * user identifiers: { emoji, mine } is all the client needs.
 *
 * Old messages that predate the field, or documents with missing/partial
 * entries, are normalized to a safe array.
 *
 * @param {Array<{ user?: unknown, emoji?: string }>|undefined|null} reactions
 * @param {string|import("mongoose").Types.ObjectId} viewerId
 * @returns {Array<{ emoji: string, mine: boolean }>}
 */
export const toClientReactions = (reactions, viewerId) => {
  if (!Array.isArray(reactions)) return [];
  const viewer = viewerId == null ? null : viewerId.toString();

  const shaped = [];
  for (const reaction of reactions) {
    if (typeof reaction?.emoji !== "string") continue;
    if (!isAllowedReaction(reaction.emoji)) continue;
    shaped.push({
      emoji: reaction.emoji,
      mine:
        viewer !== null &&
        reaction.user != null &&
        reaction.user.toString() === viewer,
    });
  }
  return shaped;
};

/**
 * Aggregated variant for public surfaces such as Campus Thread:
 * `[{ emoji, count, mine }]`. No user identifiers are included, and the
 * viewer's own reaction is marked with `mine`.
 *
 * @param {Array<{ user?: unknown, emoji?: string }>|undefined|null} reactions
 * @param {string|import("mongoose").Types.ObjectId} viewerId
 * @returns {Array<{ emoji: string, count: number, mine: boolean }>}
 */
export const toClientReactionSummary = (reactions, viewerId) => {
  if (!Array.isArray(reactions)) return [];
  const viewer = viewerId == null ? null : viewerId.toString();
  const groups = new Map();

  for (const reaction of reactions) {
    if (typeof reaction?.emoji !== "string") continue;
    if (!isAllowedReaction(reaction.emoji)) continue;

    const group = groups.get(reaction.emoji) || {
      emoji: reaction.emoji,
      count: 0,
      mine: false,
    };
    group.count += 1;
    if (
      viewer !== null &&
      reaction.user != null &&
      reaction.user.toString() === viewer
    ) {
      group.mine = true;
    }
    groups.set(reaction.emoji, group);
  }

  return [...groups.values()];
};

export default ALLOWED_REACTIONS;
