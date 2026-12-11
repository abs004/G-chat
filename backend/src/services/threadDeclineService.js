import mongoose from "mongoose";
import ThreadFriendRequestDecline from "../models/ThreadFriendRequestDecline.js";
import {
  THREAD_DECLINE_BLOCK_MS,
  THREAD_DECLINE_STRIKES_BEFORE_BLOCK,
  THREAD_DECLINE_STRIKE_WINDOW_MS,
} from "../config/thread.js";

const pairKeyFor = (sender, recipient) =>
  `${sender?.toString()}_${recipient?.toString()}`;

const hasValidIds = (sender, recipient) =>
  Boolean(
    sender &&
      recipient &&
      mongoose.isValidObjectId(sender) &&
      mongoose.isValidObjectId(recipient)
  );

/**
 * Returns the active block for a directional pair, if any.
 *
 * Only `blockedUntil > now` blocks. A record with strikeCount 1 has no
 * `blockedUntil`, so a single decline never prevents another request. Old
 * 30-day records also have no `blockedUntil`, so they do not block either.
 */
export const findThreadDeclineBlock = async (
  sender,
  recipient,
  now = new Date()
) => {
  if (!hasValidIds(sender, recipient)) return null;

  return ThreadFriendRequestDecline.findOne({
    pairKey: pairKeyFor(sender, recipient),
    blockedUntil: { $gt: now },
  })
    .select("_id blockedUntil strikeCount")
    .lean();
};

/** True when the sender is inside the 5-day post-second-decline block. */
export const isThreadRequestBlocked = async (
  sender,
  recipient,
  now = new Date()
) => Boolean(await findThreadDeclineBlock(sender, recipient, now));

/**
 * Records a decline atomically and returns the resulting strike state.
 *
 * A single `findOneAndUpdate`/upsert pipeline makes the read-modify-write
 * race-free: concurrent declines cannot both read the same count and overwrite
 * each other. A unique-key race on the first insert is retried without upsert
 * so the other writer's row is incremented instead of failing the request.
 *
 * Transition:
 *   missing / window passed / block ended / legacy row → strikeCount 1, no block
 *   otherwise                                          → strikeCount + 1
 *   strikeCount >= THREAD_DECLINE_STRIKES_BEFORE_BLOCK  → blockedUntil = now + 5 days
 */
export const recordThreadDecline = async ({
  sender,
  recipient,
  now = new Date(),
}) => {
  if (!hasValidIds(sender, recipient)) return null;

  const pairKey = pairKeyFor(sender, recipient);
  const nowDate = new Date(now);
  const windowStart = new Date(
    nowDate.getTime() - THREAD_DECLINE_STRIKE_WINDOW_MS
  );
  const blockEnd = new Date(
    nowDate.getTime() + THREAD_DECLINE_BLOCK_MS
  );
  const expiresAt = new Date(
    Math.max(
      nowDate.getTime() + THREAD_DECLINE_STRIKE_WINDOW_MS,
      blockEnd.getTime()
    )
  );

  const pipeline = [
    {
      $set: {
        // Upserts seed themselves from the equality filter (pairKey); these
        // fallbacks make the inserted row complete.
        sender: { $ifNull: ["$sender", new mongoose.Types.ObjectId(sender)] },
        recipient: {
          $ifNull: ["$recipient", new mongoose.Types.ObjectId(recipient)],
        },
        pairKey: { $ifNull: ["$pairKey", pairKey] },
        declinedAt: nowDate,
        expiresAt,
        strikeCount: {
          $cond: [
            {
              $or: [
                // Legacy rows (pre-strike-count) count as a first decline only;
                // they must never jump straight to a block.
                { $eq: [{ $type: "$strikeCount" }, "missing"] },
                {
                  $lte: [
                    { $ifNull: ["$declinedAt", new Date(0)] },
                    windowStart,
                  ],
                },
                // A previous block has ended: start fresh.
                {
                  $and: [
                    { $ne: [{ $ifNull: ["$blockedUntil", null] }, null] },
                    { $lte: ["$blockedUntil", nowDate] },
                  ],
                },
              ],
            },
            1,
            { $add: [{ $ifNull: ["$strikeCount", 1] }, 1] },
          ],
        },
      },
    },
    {
      $set: {
        blockedUntil: {
          $cond: [
            {
              $gte: [
                "$strikeCount",
                THREAD_DECLINE_STRIKES_BEFORE_BLOCK,
              ],
            },
            blockEnd,
            null,
          ],
        },
      },
    },
  ];

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await ThreadFriendRequestDecline.findOneAndUpdate(
        { pairKey },
        pipeline,
        {
          upsert: attempt === 0,
          returnDocument: "after",
          updatePipeline: true,
        }
      ).lean();
    } catch (err) {
      // Another concurrent first decline inserted the row. Retry without
      // upsert so this decline increments the winner's count.
      if (err?.code === 11000 && attempt === 0) continue;
      throw err;
    }
  }

  return null;
};

/** Clears the directional strike record, e.g. after the recipient accepts. */
export const clearThreadDecline = async (sender, recipient) => {
  if (!hasValidIds(sender, recipient)) return { deletedCount: 0 };
  return ThreadFriendRequestDecline.deleteOne({
    pairKey: pairKeyFor(sender, recipient),
  });
};

/**
 * Startup migration for pre-strike-count documents.
 *
 * Old records encoded a single 30-day block. Under the new rule they are a
 * first strike only (count 1, no block), so the sender may immediately ask
 * again; a second decline then starts the 5-day block. Existing fields
 * (`declinedAt`, `expiresAt`) stay untouched and remain readable by the TTL
 * index, so no old document keeps its 30-day block.
 */
export const migrateLegacyThreadDeclines = async () => {
  const result = await ThreadFriendRequestDecline.updateMany(
    { strikeCount: { $exists: false } },
    { $set: { strikeCount: 1, blockedUntil: null } }
  );
  return result.modifiedCount ?? 0;
};
