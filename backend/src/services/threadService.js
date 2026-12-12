import mongoose from "mongoose";
import Friendship from "../models/Friendship.js";
import Report from "../models/Report.js";
import ThreadMessage from "../models/ThreadMessage.js";
import ThreadSettings from "../models/ThreadSettings.js";
import User from "../models/User.js";
import { decryptMessage } from "../utils/crypto.js";
import { maskProfanity } from "../utils/profanity.js";
import { toClientReactionSummary } from "../config/reactions.js";
import {
  THREAD_RETENTION_MS,
  THREAD_FRIEND_REQUEST_TTL_MS,
} from "../config/thread.js";

export { THREAD_RETENTION_MS, THREAD_FRIEND_REQUEST_TTL_MS };
export const THREAD_PAGE_SIZE = 50;
export const THREAD_SLOW_MODE_INTERVAL_MS = 10 * 1000;

/**
 * Per-viewer relationship between the viewer and a message sender.
 *
 * Only these four values ever leave the server. A declined or opted-out
 * relationship is intentionally indistinguishable from "none": no Friendship
 * row exists for a decline, and the opt-out flag is never consulted while
 * shaping thread payloads.
 */
export const THREAD_RELATIONSHIP = Object.freeze({
  FRIEND: "friend",
  PENDING_SENT: "pending_sent",
  PENDING_RECEIVED: "pending_received",
  NONE: "none",
});

/**
 * Reads the singleton thread settings.
 *
 * Documents created before admin-only posting existed have no `adminOnly`
 * field, so both switches default to off when absent.
 */
export const getThreadSettings = async () => {
  const doc = await ThreadSettings.findOne({ key: "global" }).lean();
  return {
    slowMode: doc?.slowMode === true,
    adminOnly: doc?.adminOnly === true,
    // Older singleton documents predate this switch; treat them as enabled.
    autoHideEnabled: doc ? doc.autoHideEnabled !== false : true,
    updatedAt: doc?.updatedAt || null,
    updatedBy: doc?.updatedBy ? doc.updatedBy.toString() : null,
    updatedByName: doc?.updatedByName || null,
  };
};

/**
 * Updates the singleton thread settings and returns the saved values.
 *
 * When at least one switch changes, the audit snapshot (`updatedBy` /
 * `updatedByName`) is refreshed too. Mongoose timestamps keep `updatedAt`
 * current automatically.
 */
export const setThreadSettings = async ({
  slowMode,
  adminOnly,
  autoHideEnabled,
  updatedBy = null,
  updatedByName = null,
} = {}) => {
  const update = {};
  if (typeof slowMode === "boolean") update.slowMode = slowMode;
  if (typeof adminOnly === "boolean") update.adminOnly = adminOnly;
  if (typeof autoHideEnabled === "boolean") {
    update.autoHideEnabled = autoHideEnabled;
  }

  if (Object.keys(update).length > 0) {
    update.updatedBy = updatedBy;
    update.updatedByName = updatedByName || null;
  }

  const doc = await ThreadSettings.findOneAndUpdate(
    { key: "global" },
    { $set: update, $setOnInsert: { key: "global" } },
    { returnDocument: "after", upsert: true }
  ).lean();

  return {
    slowMode: doc?.slowMode === true,
    adminOnly: doc?.adminOnly === true,
    autoHideEnabled: doc ? doc.autoHideEnabled !== false : true,
    updatedAt: doc?.updatedAt || null,
    updatedBy: doc?.updatedBy ? doc.updatedBy.toString() : null,
    updatedByName: doc?.updatedByName || null,
  };
};

/**
 * Reads a user's thread access state plus the public profile snapshot used
 * for new messages.
 *
 * - `threadBanned` blocks both reading and posting.
 * - `threadMutedUntil` (in the future) blocks posting but still allows reading.
 */
export const getThreadState = async (userId) => {
  const user = await User.findById(userId)
    .select(
      "nickname avatarSeed avatarOptions threadBanned threadMutedUntil isAdmin"
    )
    .lean();

  if (!user) {
    return {
      banned: true,
      mutedUntil: null,
      canRead: false,
      canPost: false,
      isAdmin: false,
      nickname: null,
      avatarSeed: "default",
      avatarOptions: {},
    };
  }

  const banned = user.threadBanned === true;
  const mutedUntil =
    user.threadMutedUntil && new Date(user.threadMutedUntil).getTime() > Date.now()
      ? user.threadMutedUntil
      : null;

  return {
    banned,
    mutedUntil,
    canRead: !banned,
    canPost: !banned && !mutedUntil,
    // Read at the same time as the access state so the send handler can gate
    // admin-only posting on the database instead of a cached socket flag.
    isAdmin: user.isAdmin === true,
    nickname: user.nickname || null,
    avatarSeed: user.avatarSeed || "default",
    avatarOptions:
      user.avatarOptions && typeof user.avatarOptions === "object"
        ? user.avatarOptions
        : {},
  };
};

/** True when a message is still visible inside the 72-hour window. */
export const isWithinThreadWindow = (createdAt) =>
  Boolean(createdAt) &&
  new Date(createdAt).getTime() >= Date.now() - THREAD_RETENTION_MS;

/** Decrypts and masks a stored thread message body. */
export const readThreadContent = (doc, maxLength = null) => {
  const text = maskProfanity(decryptMessage(doc?.content || ""));
  return maxLength ? text.slice(0, maxLength) : text;
};

const normalizeAvatarOptions = (options) =>
  options && typeof options === "object" && !Array.isArray(options)
    ? options
    : {};

/** Public identity frozen on a message at post time (legacy fallback). */
const identityFromSnapshot = (doc) => ({
  nickname: doc?.nickname || doc?.handle || null,
  avatarSeed: doc?.avatarSeed || "default",
  avatarOptions: normalizeAvatarOptions(doc?.avatarOptions),
});

/** Public identity read from the user's current profile. */
const identityFromUser = (user) => ({
  nickname: user?.nickname || null,
  avatarSeed: user?.avatarSeed || "default",
  avatarOptions: normalizeAvatarOptions(user?.avatarOptions),
});

/**
 * Loads the CURRENT public profile identity for a set of thread senders.
 *
 * The 1v1 chat renders the partner from the live User profile (`avatarSeed`,
 * `avatarOptions`, `nickname`) rather than from a per-message snapshot. Thread
 * messages keep their post-time snapshot only as a fallback for deleted users,
 * so history is always shaped from this map when the account still exists.
 *
 * The returned Map is keyed by user id server-side; ids are never included in
 * any client payload.
 */
export const loadThreadIdentities = async (ids = []) => {
  const unique = [
    ...new Set(
      ids
        .map((id) => id?.toString())
        .filter((id) => id && mongoose.isValidObjectId(id))
    ),
  ];

  if (unique.length === 0) return new Map();

  const users = await User.find({ _id: { $in: unique } })
    .select("nickname avatarSeed avatarOptions")
    .lean();

  return new Map(
    users.map((user) => [user._id.toString(), identityFromUser(user)])
  );
};

/** Matches how Friendship stores pairKey: the two ids sorted and joined. */
const friendshipPairKey = (a, b) =>
  [a?.toString(), b?.toString()].filter(Boolean).sort().join("_");

/** Turns a stored friendship row into the viewer-relative state. */
const relationshipFromFriendship = (friendship, viewerId) => {
  if (!friendship) return { relationship: THREAD_RELATIONSHIP.NONE };

  if (friendship.status === "accepted") {
    return { relationship: THREAD_RELATIONSHIP.FRIEND };
  }

  if (friendship.status === "pending") {
    // The TTL index removes stale rows eventually, but a row that is already
    // past its expiry must behave exactly like an absent one immediately.
    const expiresAt = friendship.pendingExpiresAt
      ? new Date(friendship.pendingExpiresAt)
      : null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) {
      return { relationship: THREAD_RELATIONSHIP.NONE };
    }

    const sentByViewer =
      friendship.requestedBy?.toString() === viewerId?.toString();
    return {
      relationship: sentByViewer
        ? THREAD_RELATIONSHIP.PENDING_SENT
        : THREAD_RELATIONSHIP.PENDING_RECEIVED,
      // The id is opaque and already known to the requesting client; it never
      // identifies an account and is what Cancel needs for history rows.
      friendshipId: friendship._id ? friendship._id.toString() : null,
      expiresAt: expiresAt || null,
    };
  }

  return { relationship: THREAD_RELATIONSHIP.NONE };
};

const RELATIONSHIP_SELECT =
  "userA userB pairKey status requestedBy pendingExpiresAt";

const validIds = (ids = []) => [
  ...new Set(
    ids
      .map((id) => id?.toString())
      .filter((id) => id && mongoose.isValidObjectId(id))
  ),
];

/**
 * Loads the viewer's relationship with a set of message senders in ONE
 * Friendship query. Used for a history page.
 *
 * Returns Map<senderId, { relationship, friendshipId?, expiresAt? }>. The ids
 * are server-side only and never serialized into a client payload.
 */
export const loadThreadRelationships = async (viewerId, senderIds = []) => {
  const result = new Map();
  const viewer = validIds([viewerId])[0];
  const senders = validIds(senderIds);
  if (!viewer || senders.length === 0) return result;

  const pairKeys = senders.map((sender) => friendshipPairKey(viewer, sender));

  const rows = await Friendship.find({ pairKey: { $in: pairKeys } })
    .select(RELATIONSHIP_SELECT)
    .lean();

  const byPair = new Map(rows.map((row) => [row.pairKey, row]));

  for (const sender of senders) {
    if (sender === viewer) {
      // Own messages never carry a relationship; skip the lookup entirely.
      continue;
    }
    result.set(
      sender,
      relationshipFromFriendship(
        byPair.get(friendshipPairKey(viewer, sender)),
        viewer
      )
    );
  }

  return result;
};

/**
 * Same lookup from the other direction: one sender and every viewer in a live
 * broadcast batch (one query for the whole room). Returns Map<viewerId, ...>.
 */
export const loadThreadRelationshipsByViewer = async (
  senderId,
  viewerIds = []
) => {
  const result = new Map();
  const sender = validIds([senderId])[0];
  const viewers = validIds(viewerIds);
  if (!sender || viewers.length === 0) return result;

  const pairKeys = viewers.map((viewer) => friendshipPairKey(sender, viewer));

  const rows = await Friendship.find({ pairKey: { $in: pairKeys } })
    .select(RELATIONSHIP_SELECT)
    .lean();

  const byPair = new Map(rows.map((row) => [row.pairKey, row]));

  for (const viewer of viewers) {
    if (viewer === sender) continue;
    result.set(
      viewer,
      relationshipFromFriendship(
        byPair.get(friendshipPairKey(sender, viewer)),
        viewer
      )
    );
  }

  return result;
};

const toClientGif = (gif) => {
  if (!gif?.url) return null;
  return {
    url: gif.url,
    previewUrl: gif.previewUrl || null,
    animatedUrl: gif.animatedUrl || null,
    animatedPreviewUrl: gif.animatedPreviewUrl || null,
    width: gif.width || null,
    height: gif.height || null,
    provider: gif.provider || null,
  };
};

const toClientReplyTo = (
  replyTo,
  viewerId,
  authorIdentity = null,
  quotedRemoved = false
) => {
  if (!replyTo?.content && !replyTo?.messageId) return null;

  // Thread replies are shaped per viewer so the shared bubble can show "You"
  // when the viewer authored the quoted message, without exposing its sender.
  const viewerRelative = Boolean(replyTo.sender);
  const senderIsYou =
    typeof replyTo.senderIsYou === "boolean" ? replyTo.senderIsYou : null;
  const viewerIsAuthor =
    viewerRelative && viewerId != null && replyTo.sender?.toString() === viewerId.toString();

  // A moderator-removed quote must not leak the original text or GIF, even if
  // the reply snapshot was captured before the removal.
  if (quotedRemoved) {
    return {
      messageId: replyTo.messageId || null,
      content: null,
      type: "text",
      removed: true,
      senderIsYou: viewerRelative ? viewerIsAuthor : senderIsYou,
      viewerRelative,
      nickname: authorIdentity?.nickname || replyTo.nickname || null,
    };
  }

  return {
    messageId: replyTo.messageId || null,
    content: replyTo.content
      ? maskProfanity(decryptMessage(replyTo.content))
      : null,
    type: replyTo.type === "gif" ? "gif" : "text",
    removed: false,
    senderIsYou: viewerRelative ? viewerIsAuthor : senderIsYou,
    viewerRelative,
    // Prefer the quoted author's current profile nickname; fall back to the
    // stored snapshot for deleted users.
    nickname: authorIdentity?.nickname || replyTo.nickname || null,
  };
};

/**
 * Shapes a stored row for a specific viewer without ever exposing `sender`.
 * `mine` is computed by the server so the client never needs a user id.
 *
 * The author identity is normally the CURRENT profile identity loaded by the
 * caller (see `loadThreadIdentities`), matching how the 1v1 chat renders the
 * partner. The post-time snapshot is only a fallback for deleted accounts or
 * legacy rows that still have `handle` instead of `nickname`.
 *
 * Moderator removal is handled here, not in the UI:
 *   - regular users get `content: null`, `gif: null`, `replyTo: null` and no
 *     reactions, so the original payload never reaches their client;
 *   - admins get the original body plus `adminView`, removal metadata and the
 *     quoted content, so moderation evidence stays available.
 */
export const toClientThreadMessage = (
  doc,
  viewerId,
  authorIdentity = null,
  replyAuthorIdentity = null,
  {
    viewerIsAdmin = false,
    quotedRemoved = false,
    moderatorNickname = null,
    autoHiddenReportCount = null,
    reportedByMe = false,
    relationship = THREAD_RELATIONSHIP.NONE,
    friendshipId = null,
    relationshipExpiresAt = null,
  } = {}
) => {
  const type = doc.type === "gif" ? "gif" : "text";
  const author = authorIdentity || identityFromSnapshot(doc);
  const moderatorRemoved = doc.deletedByAdmin === true;
  const autoHidden = doc.autoHidden === true;
  const autoHideDismissed = doc.autoHideDismissed === true;
  // Both states hide the original payload from regular users. Admins keep the
  // evidence and a badge explaining whether a moderator or the report threshold
  // caused the hold.
  const moderated = moderatorRemoved || autoHidden;
  const hiddenFromUser = moderated && !viewerIsAdmin;
  const mine =
    Boolean(viewerId) && doc.sender?.toString() === viewerId.toString();

  // Own messages and moderator placeholders never carry a relationship. The
  // value is always one of the four public states; declined/opted-out senders
  // arrive as "none" so no extra information leaks.
  const allowed = Object.values(THREAD_RELATIONSHIP);
  const relationshipValue = allowed.includes(relationship)
    ? relationship
    : THREAD_RELATIONSHIP.NONE;
  const showRelationship = Boolean(viewerId) && !mine && !moderated;
  const isPending =
    relationshipValue === THREAD_RELATIONSHIP.PENDING_SENT ||
    relationshipValue === THREAD_RELATIONSHIP.PENDING_RECEIVED;

  return {
    _id: doc._id,
    nickname: author.nickname || doc.nickname || doc.handle || "Anonymous",
    avatarSeed: author.avatarSeed || doc.avatarSeed || "default",
    avatarOptions: normalizeAvatarOptions(
      author.avatarOptions ?? doc.avatarOptions
    ),
    content: hiddenFromUser ? null : readThreadContent(doc),
    type: hiddenFromUser ? "text" : type,
    gif: hiddenFromUser
      ? null
      : type === "gif"
        ? toClientGif(doc.gif)
        : null,
    replyTo: hiddenFromUser
      ? null
      : toClientReplyTo(
          doc.replyTo,
          viewerId,
          replyAuthorIdentity,
          quotedRemoved
        ),
    // Reactions on a removed message are hidden for everyone, including admins.
    reactions: moderated ? [] : toClientReactionSummary(doc.reactions, viewerId),
    createdAt: doc.createdAt,
    mine,
    // True only when THIS viewer has a pending report on this message. The
    // server resolves it per viewer; no reporter id, count or list is exposed.
    reportedByMe: Boolean(reportedByMe),
    // Viewer-relative friend state for the sender profile card. Own messages
    // and moderated placeholders omit it entirely. `friendshipId` is an opaque
    // request id (never an account id) used by Cancel.
    ...(showRelationship
      ? {
          relationship: relationshipValue,
          ...(isPending
            ? {
                friendshipId: friendshipId || null,
                relationshipExpiresAt: relationshipExpiresAt || null,
              }
            : {}),
        }
      : {}),
    // State flags consumed by the shared thread UI.
    moderated,
    adminView: Boolean(viewerIsAdmin),
    deletedByUser: doc.deletedByUser === true,
    postedInAdminOnly: doc.postedInAdminOnly === true,
    // Only present when relevant, keeping the normal message shape unchanged.
    ...(autoHidden ? { autoHidden: true } : {}),
    ...(viewerIsAdmin
      ? {
          // Dismissal is moderation-only state; regular users simply see the
          // restored message again.
          ...(autoHideDismissed ? { autoHideDismissed: true } : {}),
          // Moderator removal metadata stays separate from the auto-hide hold,
          // so the dashboard can tell the two states apart.
          ...(moderatorRemoved
            ? {
                removedAt: doc.deletedByAdminAt || null,
                removedBy: moderatorNickname || null,
                removedReason: doc.deletedByAdminReason || null,
              }
            : {}),
          ...(autoHidden
            ? {
                autoHiddenAt: doc.autoHiddenAt || null,
                // Admins see "Auto-hidden: N reports". The count never reaches
                // regular users.
                autoHiddenReportCount:
                  autoHiddenReportCount == null
                    ? null
                    : Number(autoHiddenReportCount),
              }
            : {}),
          deletedAt: doc.deletedAt || null,
        }
      : {}),
  };
};

/**
 * Returns one page of visible history, newest page first internally but
 * ascending for rendering. `before` is the oldest message's createdAt from the
 * previous page (load-older cursor).
 */
export const getThreadHistory = async (
  {
    before = null,
    limit = THREAD_PAGE_SIZE,
    viewerId,
    viewerIsAdmin = false,
  } = {}
) => {
  const cutoff = new Date(Date.now() - THREAD_RETENTION_MS);
  const createdAt = { $gte: cutoff };

  if (before) {
    const beforeDate = new Date(before);
    if (!Number.isNaN(beforeDate.getTime())) createdAt.$lt = beforeDate;
  }

  // Moderator-removed rows stay in history so every viewer sees a placeholder;
  // their content is stripped by `toClientThreadMessage` for non-admins. Author
  // unsends stay hidden from the thread exactly as before; admins can still
  // review them through report context, which keeps the stored evidence.
  const visibility = { deletedByUser: { $ne: true } };

  const rows = await ThreadMessage.find({
    ...visibility,
    createdAt,
  })
    .sort({ createdAt: -1 })
    .limit(limit + 1)
    .lean();

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();

  // Resolve the current profile identity for every sender (and quoted author)
  // in one batch. No user ids leave the server.
  const identityIds = [];
  for (const row of page) {
    if (row.sender) identityIds.push(row.sender);
    if (row.replyTo?.sender) identityIds.push(row.replyTo.sender);
    // Admins see who removed a message; load that moderator's current identity
    // so the thread can show a readable name instead of an account id.
    if (viewerIsAdmin && row.deletedByAdmin && row.deletedByAdminId) {
      identityIds.push(row.deletedByAdminId);
    }
  }
  const identities = await loadThreadIdentities(identityIds);

  // One batched Friendship query for the whole page. Own messages and
  // moderator placeholders are skipped because they never show a relationship.
  const relationshipSenders = [];
  for (const row of page) {
    if (
      !row.sender ||
      row.deletedByAdmin === true ||
      row.autoHidden === true
    ) {
      continue;
    }
    if (viewerId && row.sender.toString() === viewerId.toString()) continue;
    relationshipSenders.push(row.sender);
  }
  const relationships = await loadThreadRelationships(
    viewerId,
    relationshipSenders
  );

  // A reply snapshot may still contain the text of a message that was removed
  // after the reply was posted. Look up those quoted rows in one batch and
  // replace the snapshot with a neutral "removed" quote.
  const quotedIds = [
    ...new Set(
      page
        .map((row) => row.replyTo?.messageId?.toString())
        .filter((id) => id && mongoose.isValidObjectId(id))
    ),
  ];
  // Admins see \"Auto-hidden: N reports\". Count distinct reporters for the
  // auto-hidden rows on this page in a single aggregation. Regular users never
  // receive this metadata.
  const autoHideCounts = new Map();
  if (viewerIsAdmin) {
    const autoHiddenIds = page
      .filter((row) => row.autoHidden === true)
      .map((row) => row._id);
    if (autoHiddenIds.length > 0) {
      const counts = await Report.aggregate([
        { $match: { threadMessageId: { $in: autoHiddenIds } } },
        {
          $group: {
            _id: "$threadMessageId",
            reporters: { $addToSet: "$reporter" },
          },
        },
        { $project: { count: { $size: "$reporters" } } },
      ]);
      for (const row of counts) {
        autoHideCounts.set(row._id.toString(), row.count);
      }
    }
  }

  // One batched Report query for the whole page. It answers only "does this
  // viewer have a pending report on this row?"; reporter identities and report
  // counts never leave the server.
  const reportedByMeIds = new Set();
  if (viewerId && page.length > 0) {
    const viewerReports = await Report.find({
      reporter: viewerId,
      threadMessageId: { $in: page.map((row) => row._id) },
      status: "pending",
    })
      .select("threadMessageId")
      .lean();
    for (const report of viewerReports) {
      if (report.threadMessageId) {
        reportedByMeIds.add(report.threadMessageId.toString());
      }
    }
  }

  const quotedRemovedIds = new Set();
  if (quotedIds.length > 0) {
    const quotedRows = await ThreadMessage.find({ _id: { $in: quotedIds } })
      .select("deletedByAdmin autoHidden")
      .lean();
    for (const quoted of quotedRows) {
      if (quoted.deletedByAdmin === true || quoted.autoHidden === true) {
        quotedRemovedIds.add(quoted._id.toString());
      }
    }
  }

  return {
    messages: page.map((row) => {
      const authorId = row.sender?.toString();
      const replyAuthorId = row.replyTo?.sender?.toString();
      const quotedId = row.replyTo?.messageId?.toString();
      const moderatorId = row.deletedByAdminId?.toString();
      const relationshipEntry = authorId ? relationships.get(authorId) : null;
      return toClientThreadMessage(
        row,
        viewerId,
        authorId ? identities.get(authorId) : null,
        replyAuthorId ? identities.get(replyAuthorId) : null,
        {
          viewerIsAdmin,
          quotedRemoved: Boolean(quotedId && quotedRemovedIds.has(quotedId)),
          moderatorNickname: moderatorId
            ? identities.get(moderatorId)?.nickname || null
            : null,
          relationship: relationshipEntry?.relationship,
          friendshipId: relationshipEntry?.friendshipId,
          relationshipExpiresAt: relationshipEntry?.expiresAt,
          autoHiddenReportCount: row.autoHidden
            ? autoHideCounts.get(row._id.toString()) || 0
            : null,
          reportedByMe: reportedByMeIds.has(row._id.toString()),
        }
      );
    }),
    hasMore,
    nextBefore: page.length > 0 ? page[0].createdAt : null,
  };
};

/** Short plaintext preview for a pending friend request / report card. */
export const getThreadPreview = (doc, maxLength = 80) =>
  readThreadContent(doc, maxLength);
