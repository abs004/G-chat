/**
 * Builds one atomic update pipeline that enforces "one reaction per user".
 *
 * - emoji === null removes the user's reaction.
 * - the same emoji already stored removes it (toggle off).
 * - a different emoji replaces it.
 * - no existing reaction appends one.
 *
 * A single document update cannot observe a half-applied state, so concurrent
 * reaction events cannot produce two entries for the same user. Shared by the
 * 1v1 message handler and the Campus Thread handler so both surfaces use
 * exactly the same reaction semantics.
 */
export const buildReactionPipeline = (userId, emoji) => {
  if (emoji === null) {
    return [
      {
        $set: {
          reactions: {
            $filter: {
              input: { $ifNull: ["$reactions", []] },
              as: "reaction",
              cond: { $ne: ["$$reaction.user", userId] },
            },
          },
        },
      },
    ];
  }

  return [
    {
      $set: {
        reactions: {
          $let: {
            vars: {
              existing: { $ifNull: ["$reactions", []] },
              mine: {
                $filter: {
                  input: { $ifNull: ["$reactions", []] },
                  as: "reaction",
                  cond: { $eq: ["$$reaction.user", userId] },
                },
              },
            },
            in: {
              $cond: [
                { $eq: [{ $arrayElemAt: ["$$mine.emoji", 0] }, emoji] },
                {
                  $filter: {
                    input: "$$existing",
                    as: "reaction",
                    cond: { $ne: ["$$reaction.user", userId] },
                  },
                },
                {
                  $cond: [
                    { $gt: [{ $size: "$$mine" }, 0] },
                    {
                      $map: {
                        input: "$$existing",
                        as: "reaction",
                        in: {
                          $cond: [
                            { $eq: ["$$reaction.user", userId] },
                            { user: userId, emoji },
                            "$$reaction",
                          ],
                        },
                      },
                    },
                    {
                      $concatArrays: [
                        "$$existing",
                        [{ user: userId, emoji }],
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    },
  ];
};

export default buildReactionPipeline;
