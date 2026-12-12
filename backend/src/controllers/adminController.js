import mongoose from "mongoose";
import User from "../models/User.js";
import Conversation from "../models/Conversation.js";
import Report from "../models/Report.js";
import Message from "../models/Message.js";
import ThreadMessage from "../models/ThreadMessage.js";
import Friendship from "../models/Friendship.js";
import Feedback from "../models/Feedback.js";
import { decryptMessage } from "../utils/crypto.js";
import { maskProfanity } from "../utils/profanity.js";
import { getIo } from "../sockets/socketRegistry.js";
import { cancelInvitesForUser } from "../sockets/friendHandler.js";
import {
  broadcastThreadMessageModerated,
  broadcastThreadMessageRestored,
  broadcastThreadMessagesModerated,
  broadcastThreadSettings,
} from "../sockets/threadHandler.js";
import {
  getThreadSettings,
  setThreadSettings,
} from "../services/threadService.js";
import { THREAD_RETENTION_MS } from "../config/thread.js";

// ── GET /admin/stats ──────────────────────────────────────────────────────────

/**
 * Returns high-level platform statistics.
 */
export const handleGetStats = async (req, res, next) => {
  try {
    const [totalUsers, activeChats, totalReports, pendingReports, bannedUsers] =
      await Promise.all([
        User.countDocuments(),
        Conversation.countDocuments({ isActive: true }),
        Report.countDocuments(),
        Report.countDocuments({ status: "pending" }),
        User.countDocuments({ isBanned: true }),
      ]);

    return res.json({ totalUsers, activeChats, totalReports, pendingReports, bannedUsers });
  } catch (err) {
    next(err);
  }
};

// ── GET /admin/reports ────────────────────────────────────────────────────────

/**
 * Returns all reports, optionally filtered by status.
 * Populates reporter and reported email fields.
 */
export const handleGetReports = async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.status) filter.status = req.query.status;

    const reports = await Report.find(filter)
      .populate("reporter", "email")
      .populate("reported", "email")
      .populate("conversationId", "retainUntil")
      .populate({
        path: "threadMessageId",
        select:
          "nickname avatarSeed avatarOptions handle type gif content createdAt deletedByUser deletedByAdmin deletedByAdminAt deletedByAdminReason deletedByAdminId sender autoHidden autoHiddenAt autoHideDismissed",
        // Live author profile, matching the thread and 1v1 avatar source.
        populate: [
          {
            path: "sender",
            select: "nickname avatarSeed avatarOptions",
          },
          {
            path: "deletedByAdminId",
            select: "nickname email",
          },
        ],
      })
      .sort({ createdAt: -1 });

    // One aggregation for all thread reports on this page. The card shows how
    // many distinct accounts reported the message, matching the auto-hide
    // threshold semantics (repeat reports from one account count once).
    const threadMessageIds = [
      ...new Set(
        reports
          .map((r) => r.threadMessageId?._id || r.threadMessageId)
          .filter(Boolean)
          .map((id) => id.toString())
      ),
    ];
    const threadReportCounts = new Map();
    if (threadMessageIds.length > 0) {
      const counts = await Report.aggregate([
        {
          $match: {
            threadMessageId: {
              $in: threadMessageIds.map(
                (id) => new mongoose.Types.ObjectId(id)
              ),
            },
          },
        },
        { $group: { _id: "$threadMessageId", reporters: { $addToSet: "$reporter" } } },
        { $project: { count: { $size: "$reporters" } } },
      ]);
      for (const row of counts) {
        threadReportCounts.set(row._id.toString(), row.count);
      }
    }

    const formatted = reports.map(r => {
      const threadMessage = r.threadMessageId;
      const threadAuthor =
        threadMessage?.sender && typeof threadMessage.sender === "object"
          ? threadMessage.sender
          : null;

      return {
        ...r.toObject(),
        conversationRetainUntil: r.conversationId?.retainUntil || null,
        conversationId: r.conversationId?._id || r.conversationId,
        // Thread report context. Messages are decrypted server-side and masked
        // exactly like the conversation report viewer.
        threadMessageId: threadMessage?._id || r.threadMessageId || null,
        // Prefer the author's current profile fields; fall back to the
        // post-time snapshot for deleted accounts / legacy rows with `handle`.
        threadNickname:
          threadAuthor?.nickname ||
          threadMessage?.nickname ||
          threadMessage?.handle ||
          null,
        threadAvatarSeed:
          threadAuthor?.avatarSeed || threadMessage?.avatarSeed || "default",
        threadAvatarOptions:
          threadAuthor?.avatarOptions ||
          (threadMessage?.avatarOptions &&
          typeof threadMessage.avatarOptions === "object"
            ? threadMessage.avatarOptions
            : {}),
        threadHandle: threadMessage?.handle || null,
        threadPreview: threadMessage?.content
          ? maskProfanity(decryptMessage(threadMessage.content))
          : null,
        threadType: threadMessage?.type || "text",
        threadGif: threadMessage?.type === "gif" && threadMessage.gif?.url
          ? {
              url: threadMessage.gif.url,
              previewUrl: threadMessage.gif.previewUrl || null,
              animatedUrl: threadMessage.gif.animatedUrl || null,
              animatedPreviewUrl:
                threadMessage.gif.animatedPreviewUrl || null,
              width: threadMessage.gif.width || null,
              height: threadMessage.gif.height || null,
              provider: threadMessage.gif.provider || null,
            }
          : null,
        threadMessageDeleted: Boolean(
          threadMessage?.deletedByUser || threadMessage?.deletedByAdmin
        ),
        threadDeletedByUser: threadMessage?.deletedByUser === true,
        threadDeletedByAdmin: threadMessage?.deletedByAdmin === true,
        // Automatic hold vs. a moderator action: separate flags so the card
        // can show "Auto-hidden pending review" and the distinct reporter count.
        threadAutoHidden: threadMessage?.autoHidden === true,
        threadAutoHiddenAt: threadMessage?.autoHiddenAt || null,
        threadAutoHideDismissed: threadMessage?.autoHideDismissed === true,
        threadReportCount:
          threadReportCounts.get(
            String(threadMessage?._id || r.threadMessageId || "")
          ) ?? 0,
        threadRemovedAt: threadMessage?.deletedByAdminAt || null,
        threadRemovedBy:
          threadMessage?.deletedByAdminId &&
          typeof threadMessage.deletedByAdminId === "object"
            ? threadMessage.deletedByAdminId.nickname ||
              (typeof threadMessage.deletedByAdminId.email === "string"
                ? threadMessage.deletedByAdminId.email.split("@")[0]
                : null)
            : null,
        threadRemovedReason: threadMessage?.deletedByAdminReason || null,
        isThreadReport: Boolean(r.threadMessageId),
      };
    });

    return res.json(formatted);
  } catch (err) {
    next(err);
  }
};

// ── GET /admin/reports/:conversationId/messages ───────────────────────────────

/**
 * Returns messages for a reported conversation.
 * Rejects non-reported conversations to prevent privacy abuse.
 */
export const handleGetReportMessages = async (req, res, next) => {
  try {
    const { conversationId } = req.params;

    const conversation = await Conversation.findById(conversationId);
    if (!conversation) {
      return res.status(404).json({ message: "Conversation not found" });
    }
    if (!conversation.reported &&
      (!conversation.retainUntil || conversation.retainUntil < new Date())) {
      return res.status(403).json({ message: "This conversation has not been reported or its retention period has expired" });
    }

    const messages = await Message.find({ conversation: conversationId })
      .sort({ createdAt: 1 })
      .populate("sender", "email nickname avatarSeed avatarOptions");

    const formatted = messages.map(msg => ({
      _id: msg._id,
      // Mask on read too, so reports never reveal profanity even for rows
      // stored before masking existed. Idempotent for already-masked text.
      content: maskProfanity(decryptMessage(msg.content)),
      type: msg.type || "text",
      gif: msg.type === "gif" && msg.gif?.url
        ? {
            url: msg.gif.url,
            previewUrl: msg.gif.previewUrl || null,
            animatedUrl: msg.gif.animatedUrl || null,
            animatedPreviewUrl: msg.gif.animatedPreviewUrl || null,
            width: msg.gif.width || null,
            height: msg.gif.height || null,
            provider: msg.gif.provider || null,
          }
        : null,
      createdAt: msg.createdAt,
      // Admin reads intentionally include soft-deleted messages so moderation
      // evidence survives a user unsending a message.
      deletedByUser: msg.deletedByUser === true,
      deletedAt: msg.deletedAt || null,
      deletedBy: msg.deletedBy || null,
      sender: msg.sender?.email?.split("@")[0] ?? msg.sender,
    }));

    return res.json(formatted);
  } catch (err) {
    next(err);
  }
};

// ── Campus Thread moderation ─────────────────────────────────────────────────

const shapeAdminThreadMessage = (msg) => {
  const author =
    msg.sender && typeof msg.sender === "object" && msg.sender.email
      ? msg.sender
      : msg.sender && typeof msg.sender === "object" && msg.sender.nickname
        ? msg.sender
        : null;
  const moderator =
    msg.deletedByAdminId && typeof msg.deletedByAdminId === "object"
      ? msg.deletedByAdminId
      : null;

  return {
    _id: msg._id,
    content: maskProfanity(decryptMessage(msg.content)),
    nickname: author?.nickname || msg.nickname || msg.handle || "Anonymous",
    // Kept for older admin UI builds; harmless for new ones.
    handle: msg.handle,
    avatarSeed: author?.avatarSeed || msg.avatarSeed || "default",
    avatarOptions:
      author?.avatarOptions && typeof author.avatarOptions === "object"
        ? author.avatarOptions
        : msg.avatarOptions && typeof msg.avatarOptions === "object"
          ? msg.avatarOptions
          : {},
    type: msg.type || "text",
    gif: msg.type === "gif" && msg.gif?.url
      ? {
          url: msg.gif.url,
          previewUrl: msg.gif.previewUrl || null,
          animatedUrl: msg.gif.animatedUrl || null,
          animatedPreviewUrl: msg.gif.animatedPreviewUrl || null,
          width: msg.gif.width || null,
          height: msg.gif.height || null,
          provider: msg.gif.provider || null,
        }
      : null,
    reactions: Array.isArray(msg.reactions)
      ? Object.entries(
          msg.reactions.reduce((counts, reaction) => {
            if (typeof reaction?.emoji !== "string") return counts;
            counts[reaction.emoji] = (counts[reaction.emoji] || 0) + 1;
            return counts;
          }, {})
        ).map(([emoji, count]) => ({ emoji, count }))
      : [],
    createdAt: msg.createdAt,
    // Admin reads deliberately include removed messages so evidence survives.
    deletedByUser: msg.deletedByUser === true,
    deletedByAdmin: msg.deletedByAdmin === true,
    autoHidden: msg.autoHidden === true,
    autoHiddenAt: msg.autoHiddenAt || null,
    autoHideDismissed: msg.autoHideDismissed === true,
    deletedAt: msg.deletedAt || null,
    deletedByAdminAt: msg.deletedByAdminAt || null,
    deletedByAdminReason: msg.deletedByAdminReason || null,
    deletedByAdminName:
      moderator?.nickname ||
      (typeof moderator?.email === "string"
        ? moderator.email.split("@")[0]
        : null),
    sender:
      typeof author?.email === "string"
        ? author.email.split("@")[0]
        : typeof msg.sender === "string" || msg.sender == null
          ? msg.sender
          : null,
  };
};

/**
 * Notifies a user's live sockets about a thread restriction. Banned users are
 * also removed from the thread room immediately; handlers re-check the
 * database anyway, so this is best-effort UX rather than the enforcement.
 */
const notifyThreadRestriction = async (userId, payload) => {
  try {
    const io = getIo();
    if (!io || typeof io.fetchSockets !== "function") return;

    const sockets = await io.fetchSockets();
    for (const s of sockets) {
      if (s.userId !== userId) continue;
      s.emit("thread-restriction-updated", payload);
      if (payload.banned) s.leave?.("thread");
    }
  } catch (err) {
    console.error("[Admin] Failed to notify thread restriction:", err.message);
  }
};

// ── GET /admin/reports/thread/:messageId ─────────────────────────────────────

/**
 * Returns the reported thread message with one message of previous/next
 * context. Only messages that actually have a report filed against them are
 * exposed, which prevents this endpoint from becoming a general thread reader.
 */
export const handleGetThreadReportContext = async (req, res, next) => {
  try {
    const { messageId } = req.params;

    let message;
    try {
      message = await ThreadMessage.findById(messageId)
        .populate("sender", "email nickname avatarSeed avatarOptions")
        .populate("deletedByAdminId", "nickname email");
    } catch {
      message = null;
    }
    if (!message) {
      return res.status(404).json({ message: "Thread message not found" });
    }

    const reportExists = await Report.exists({ threadMessageId: message._id });
    if (!reportExists) {
      return res.status(403).json({ message: "This thread message has not been reported" });
    }

    // Distinct reporters, excluding the author. This is the same count the
    // auto-hide threshold uses and what the admin badge displays.
    const authorId = message.sender?._id || message.sender || null;
    const reporterIds = await Report.distinct("reporter", {
      threadMessageId: message._id,
      ...(authorId ? { reporter: { $ne: authorId } } : {}),
    });
    const reportCount = Array.isArray(reporterIds) ? reporterIds.length : 0;

    const [previous, nextMessage, threadRequest] = await Promise.all([
      ThreadMessage.findOne({
        createdAt: { $lt: message.createdAt },
        _id: { $ne: message._id },
      })
        .sort({ createdAt: -1 })
        .populate("sender", "email nickname avatarSeed avatarOptions")
        .populate("deletedByAdminId", "nickname email"),
      ThreadMessage.findOne({
        createdAt: { $gt: message.createdAt },
        _id: { $ne: message._id },
      })
        .sort({ createdAt: 1 })
        .populate("sender", "email nickname avatarSeed avatarOptions")
        .populate("deletedByAdminId", "nickname email"),
      // If the reported message triggered a thread-originated friend request,
      // show that context too (admin sees account ids by design).
      Friendship.findOne({ threadMessageId: message._id })
        .select(
          "status origin requestedBy threadNickname threadAvatarSeed threadAvatarOptions threadHandle threadPreview createdAt"
        )
        .lean(),
    ]);

    // The card is about the requester, so show their current profile identity
    // (same source as the Friends page card), not the message author snapshot.
    const threadRequester = threadRequest?.requestedBy
      ? await User.findById(threadRequest.requestedBy)
          .select("nickname avatarSeed avatarOptions")
          .lean()
      : null;

    return res.json({
      reportedId: message._id.toString(),
      reportCount,
      autoHidden: message.autoHidden === true,
      autoHiddenAt: message.autoHiddenAt || null,
      autoHideDismissed: message.autoHideDismissed === true,
      threadFriendRequest: threadRequest
        ? {
            friendshipId: threadRequest._id,
            status: threadRequest.status,
            origin: threadRequest.origin,
            requestedBy: threadRequest.requestedBy,
            nickname:
              threadRequester?.nickname ||
              threadRequest.threadNickname ||
              threadRequest.threadHandle ||
              null,
            avatarSeed:
              threadRequester?.avatarSeed ||
              threadRequest.threadAvatarSeed ||
              "default",
            avatarOptions:
              threadRequester?.avatarOptions ||
              threadRequest.threadAvatarOptions ||
              {},
            handle: threadRequest.threadHandle,
            preview: threadRequest.threadPreview,
            createdAt: threadRequest.createdAt,
          }
        : null,
      messages: [
        ...(previous ? [{ ...shapeAdminThreadMessage(previous), context: "previous" }] : []),
        {
          ...shapeAdminThreadMessage(message),
          context: "reported",
          reported: true,
          autoHideReportCount: reportCount,
        },
        ...(nextMessage ? [{ ...shapeAdminThreadMessage(nextMessage), context: "next" }] : []),
      ],
    });
  } catch (err) {
    next(err);
  }
};

// ── PATCH /admin/thread/messages/:messageId/delete ───────────────────────────

/**
 * Removes a thread message for everyone while keeping the row as moderation
 * evidence. A separate admin flag means the dashboard can distinguish it from
 * a user's own unsend.
 */
export const handleAdminDeleteThreadMessage = async (req, res, next) => {
  try {
    const { messageId } = req.params;
    const rawReason = req.body?.reason;
    const reason =
      typeof rawReason === "string" && rawReason.trim()
        ? rawReason.trim().slice(0, 200)
        : null;

    let message;
    try {
      message = await ThreadMessage.findById(messageId);
    } catch {
      message = null;
    }
    if (!message) {
      return res.status(404).json({ message: "Thread message not found" });
    }

    // Idempotent: repeated removals succeed without changing the first
    // moderator's reason/timestamp or broadcasting again. Still attach the
    // recorded action to any pending report created after the first removal.
    if (message.deletedByAdmin) {
      await Report.updateMany(
        { threadMessageId: message._id, status: "pending" },
        {
          $set: {
            actionTaken: "thread_message_removed",
            actionTakenAt: message.deletedByAdminAt,
            actionTakenBy: message.deletedByAdminId,
            actionTakenReason: message.deletedByAdminReason,
          },
        }
      );
      return res.json({
        message: "Thread message already removed",
        messageId: message._id,
        alreadyRemoved: true,
      });
    }

    message.deletedByAdmin = true;
    message.deletedByAdminAt = new Date();
    message.deletedByAdminId = req.user.userId;
    message.deletedByAdminReason = reason;
    // A moderator removal supersedes an automatic hold; the removal metadata
    // (not the auto-hide badge) is the state the thread and report card show.
    message.autoHidden = false;
    await message.save();

    // Remove copied quote text from replies that referenced this message. The
    // original body stays on the removed row for admins, but a reply snapshot
    // must not keep leaking it after the referenced row is eventually purged.
    await ThreadMessage.updateMany(
      { "replyTo.messageId": message._id },
      { $set: { "replyTo.content": null, "replyTo.type": "text" } }
    );

    // Record the action on any pending report so the dashboard can show the
    // report was acted on. Existing report status is left untouched; the admin
    // still decides whether to mark it reviewed or dismissed.
    await Report.updateMany(
      { threadMessageId: message._id, status: "pending" },
      {
        $set: {
          actionTaken: "thread_message_removed",
          actionTakenAt: message.deletedByAdminAt,
          actionTakenBy: req.user.userId,
          actionTakenReason: reason,
        },
      }
    );

    try {
      const io = getIo();
      if (message.deletedByUser) {
        // The author already unsent this message. It must stay hidden from the
        // thread for everyone; the admin flags are still recorded for the
        // dashboard/report context.
        io?.to?.("thread").emit("thread-message-unsent", {
          messageId: message._id.toString(),
          moderated: true,
        });
      } else {
        const moderator = await User.findById(req.user.userId)
          .select("nickname email")
          .lean();
        await broadcastThreadMessageModerated(
          io,
          message.toObject(),
          moderator?.nickname ||
            (typeof moderator?.email === "string"
              ? moderator.email.split("@")[0]
              : null)
        );
      }
    } catch (err) {
      console.error("[Admin] Failed to broadcast thread removal:", err.message);
    }

    return res.json({ message: "Thread message removed", messageId: message._id });
  } catch (err) {
    next(err);
  }
};

// ── PATCH /admin/thread/messages/:messageId/restore ──────────────────────────

const normalizeThreadReason = (rawReason) =>
  typeof rawReason === "string" && rawReason.trim()
    ? rawReason.trim().slice(0, 200)
    : null;

/**
 * Restores an automatically hidden message. The message becomes visible again
 * and is marked dismissed so a later report cannot hide it automatically.
 * Moderator-removed messages are intentionally not restorable through this
 * endpoint: that would silently undo an explicit moderation decision.
 *
 * Reporting the same restore twice is idempotent and keeps the action record.
 */
export const handleRestoreAutoHiddenThreadMessage = async (req, res, next) => {
  try {
    const { messageId } = req.params;
    const reason = normalizeThreadReason(req.body?.reason);

    let message;
    try {
      message = await ThreadMessage.findById(messageId);
    } catch {
      message = null;
    }
    if (!message) {
      return res.status(404).json({ message: "Thread message not found" });
    }
    if (message.deletedByAdmin === true) {
      return res.status(400).json({
        message: "A moderator-removed message cannot be restored this way",
      });
    }
    if (message.autoHidden !== true && message.autoHideDismissed !== true) {
      return res.status(400).json({ message: "This message is not auto-hidden" });
    }

    const wasHidden = message.autoHidden === true;
    let updated = message.toObject();
    if (wasHidden) {
      const fresh = await ThreadMessage.findOneAndUpdate(
        { _id: message._id, deletedByAdmin: { $ne: true } },
        { $set: { autoHidden: false, autoHideDismissed: true } },
        { returnDocument: "after" }
      ).lean();
      if (!fresh) {
        return res.status(409).json({
          message: "This message was removed by a moderator and cannot be restored",
        });
      }
      updated = fresh;
    }

    // Record the resolution on pending reports. Do not overwrite a stronger
    // "message removed" action if one is already recorded.
    await Report.updateMany(
      {
        threadMessageId: message._id,
        status: "pending",
        actionTaken: { $ne: "thread_message_removed" },
      },
      {
        $set: {
          actionTaken: "thread_auto_hide_dismissed",
          actionTakenAt: new Date(),
          actionTakenBy: req.user.userId,
          actionTakenReason: reason,
        },
      }
    );

    if (wasHidden) {
      try {
        await broadcastThreadMessageRestored(getIo(), updated);
      } catch (err) {
        console.error(
          "[Admin] Failed to broadcast thread restore:",
          err?.message || err
        );
      }
    }

    return res.json({
      message: wasHidden
        ? "Thread message restored"
        : "Thread message already restored",
      messageId: message._id,
      restored: wasHidden,
      alreadyRestored: !wasHidden,
      autoHideDismissed: true,
    });
  } catch (err) {
    next(err);
  }
};

// ── Bulk removal of a user's recent thread messages ──────────────────────────

const HOUR_MS = 60 * 60 * 1000;
const THREAD_REMOVE_WINDOWS = Object.freeze({
  "1h": HOUR_MS,
  "24h": 24 * HOUR_MS,
  "72h": THREAD_RETENTION_MS,
  all: null,
});
export const THREAD_BULK_REMOVE_CAP = 500;

const resolveThreadRemovalWindow = (window) => {
  const key = typeof window === "string" ? window : "24h";
  if (!Object.prototype.hasOwnProperty.call(THREAD_REMOVE_WINDOWS, key)) {
    return null;
  }
  return { key, ms: THREAD_REMOVE_WINDOWS[key] };
};

const buildThreadRemovalFilter = (userId, windowMs, now = Date.now()) => {
  const filter = {
    sender: userId,
    deletedByUser: { $ne: true },
    deletedByAdmin: { $ne: true },
  };
  if (windowMs != null) {
    filter.createdAt = { $gte: new Date(now - windowMs) };
  }
  return filter;
};

/**
 * Removes up to THREAD_BULK_REMOVE_CAP recent messages by one user.
 *
 * The operation is deliberately batched: one capped id query, one updateMany
 * for the messages, one updateMany for copied reply quotes, one updateMany for
 * pending report actions, and one live broadcast. Already-removed and
 * user-unsent rows are skipped. Author admin status is rejected by the caller
 * and re-checked here so this helper cannot remove an admin's messages.
 */
const removeRecentThreadMessages = async ({
  userId,
  window = "24h",
  reason = null,
  adminId,
  dryRun = false,
}) => {
  const windowInfo = resolveThreadRemovalWindow(window);
  if (!windowInfo) {
    const err = new Error("window must be one of 1h, 24h, 72h, all");
    err.status = 400;
    throw err;
  }

  const target = await User.findById(userId).select("isAdmin").lean();
  if (!target) {
    const err = new Error("User not found");
    err.status = 404;
    throw err;
  }
  if (target.isAdmin === true) {
    const err = new Error("Cannot remove another admin's messages");
    err.status = 403;
    throw err;
  }

  const now = Date.now();
  const filter = buildThreadRemovalFilter(userId, windowInfo.ms, now);
  const matchedCount = await ThreadMessage.countDocuments(filter);
  const plannedCount = Math.min(matchedCount, THREAD_BULK_REMOVE_CAP);
  const capped = matchedCount > THREAD_BULK_REMOVE_CAP;

  if (dryRun) {
    return {
      dryRun: true,
      window: windowInfo.key,
      matchedCount,
      removeCount: plannedCount,
      removedCount: 0,
      cap: THREAD_BULK_REMOVE_CAP,
      capped,
    };
  }

  const rows = await ThreadMessage.find(filter)
    .sort({ createdAt: -1 })
    .limit(THREAD_BULK_REMOVE_CAP)
    .select("_id")
    .lean();
  const ids = rows.map((row) => row._id);

  if (ids.length === 0) {
    return {
      dryRun: false,
      window: windowInfo.key,
      matchedCount,
      removeCount: 0,
      removedCount: 0,
      cap: THREAD_BULK_REMOVE_CAP,
      capped,
    };
  }

  const removedAt = new Date();
  await ThreadMessage.updateMany(
    {
      _id: { $in: ids },
      deletedByUser: { $ne: true },
      deletedByAdmin: { $ne: true },
    },
    {
      $set: {
        deletedByAdmin: true,
        deletedByAdminAt: removedAt,
        deletedByAdminId: adminId,
        deletedByAdminReason: reason,
        // A moderator removal supersedes any automatic hold.
        autoHidden: false,
      },
    }
  );

  // Only rows that this operation actually transitioned are broadcast. A
  // concurrent removal keeps its original metadata and is not overwritten.
  const removedDocs = await ThreadMessage.find({
    _id: { $in: ids },
    deletedByAdmin: true,
    deletedByAdminAt: removedAt,
  }).lean();

  // Bulk scrub copied quote text. This covers replies that quoted any of the
  // selected rows, including rows that were silently skipped by the race above.
  await ThreadMessage.updateMany(
    { "replyTo.messageId": { $in: ids } },
    { $set: { "replyTo.content": null, "replyTo.type": "text" } }
  );

  // Record the action on every pending report for the removed rows.
  await Report.updateMany(
    { threadMessageId: { $in: ids }, status: "pending" },
    {
      $set: {
        actionTaken: "thread_message_removed",
        actionTakenAt: removedAt,
        actionTakenBy: adminId,
        actionTakenReason: reason,
      },
    }
  );

  if (removedDocs.length > 0) {
    try {
      const moderator = await User.findById(adminId)
        .select("nickname email")
        .lean();
      await broadcastThreadMessagesModerated(
        getIo(),
        removedDocs,
        moderator?.nickname ||
          (typeof moderator?.email === "string"
            ? moderator.email.split("@")[0]
            : null)
      );
    } catch (err) {
      console.error(
        "[Admin] Failed to broadcast bulk thread removal:",
        err?.message || err
      );
    }
  }

  return {
    dryRun: false,
    window: windowInfo.key,
    matchedCount,
    removeCount: ids.length,
    removedCount: removedDocs.length,
    cap: THREAD_BULK_REMOVE_CAP,
    capped,
  };
};

/** POST /admin/users/:userId/thread-messages/remove */
export const handleRemoveRecentThreadMessages = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const { window, reason, dryRun } = req.body ?? {};
    const result = await removeRecentThreadMessages({
      userId,
      window,
      reason: normalizeThreadReason(reason),
      adminId: req.user.userId,
      dryRun: dryRun === true,
    });
    return res.json(result);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    next(err);
  }
};

/**
 * Best-effort removal used by ban/mute. The account restriction is already
 * saved before this runs, so a removal failure must never undo or fail it.
 */
const removeThreadMessagesSafely = async (options) => {
  try {
    return {
      ok: true,
      ...(await removeRecentThreadMessages(options)),
    };
  } catch (err) {
    console.error(
      "[Admin] Recent thread message removal failed:",
      err?.message || err
    );
    return {
      ok: false,
      error: err?.message || "Failed to remove recent thread messages",
    };
  }
};

// ── PATCH /admin/users/:userId/thread-ban ────────────────────────────────────

/**
 * Blocks a user from reading or posting in Campus Thread.
 */
export const handleSetThreadBan = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const {
      banned,
      removeRecentMessages,
      removalWindow,
      removalReason,
    } = req.body ?? {};

    if (typeof banned !== "boolean") {
      return res.status(400).json({ message: "banned must be true or false" });
    }
    if (req.user.userId === userId) {
      return res.status(400).json({ message: "You cannot restrict yourself" });
    }

    const target = await User.findById(userId).select("isAdmin");
    if (!target) {
      return res.status(404).json({ message: "User not found" });
    }
    if (target.isAdmin && banned) {
      return res.status(403).json({ message: "Cannot thread-ban another admin" });
    }

    const update = { threadBanned: banned };
    if (banned) update.threadMutedUntil = null;

    const updated = await User.findByIdAndUpdate(userId, { $set: update }, {
      returnDocument: "after",
    }).select("threadBanned threadMutedUntil");

    await notifyThreadRestriction(userId, {
      banned: updated.threadBanned === true,
      mutedUntil: updated.threadMutedUntil || null,
    });

    let removal = null;
    if (banned === true && removeRecentMessages === true) {
      removal = await removeThreadMessagesSafely({
        userId,
        window: removalWindow,
        reason: normalizeThreadReason(removalReason),
        adminId: req.user.userId,
      });
    }

    return res.json({
      userId,
      threadBanned: updated.threadBanned === true,
      threadMutedUntil: updated.threadMutedUntil || null,
      ...(removal ? { removal } : {}),
    });
  } catch (err) {
    next(err);
  }
};

// ── PATCH /admin/users/:userId/thread-mute ───────────────────────────────────

const THREAD_MUTE_DURATIONS = {
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

/**
 * Mutes a user in Campus Thread for a fixed duration. Muted users can still
 * read but cannot post. Sending `{ muted: false }` lifts the mute.
 */
export const handleSetThreadMute = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const {
      muted,
      duration,
      reason,
      removalReason,
      removeRecentMessages,
      removalWindow,
    } = req.body ?? {};

    if (req.user.userId === userId) {
      return res.status(400).json({ message: "You cannot restrict yourself" });
    }

    const target = await User.findById(userId).select("isAdmin");
    if (!target) {
      return res.status(404).json({ message: "User not found" });
    }
    if (target.isAdmin) {
      return res.status(403).json({ message: "Cannot thread-mute another admin" });
    }

    let threadMutedUntil = null;
    if (muted !== false) {
      const durationMs = THREAD_MUTE_DURATIONS[duration];
      if (!durationMs) {
        return res.status(400).json({
          message: "duration must be one of 15m, 1h, 24h, 7d",
        });
      }
      threadMutedUntil = new Date(Date.now() + durationMs);
    }

    const updated = await User.findByIdAndUpdate(
      userId,
      { $set: { threadMutedUntil } },
      { returnDocument: "after" }
    ).select("threadBanned threadMutedUntil");

    await notifyThreadRestriction(userId, {
      banned: updated.threadBanned === true,
      mutedUntil: updated.threadMutedUntil || null,
    });

    let removal = null;
    if (muted !== false && removeRecentMessages === true) {
      removal = await removeThreadMessagesSafely({
        userId,
        window: removalWindow,
        reason: normalizeThreadReason(removalReason || reason),
        adminId: req.user.userId,
      });
    }

    return res.json({
      userId,
      threadBanned: updated.threadBanned === true,
      threadMutedUntil: updated.threadMutedUntil || null,
      ...(removal ? { removal } : {}),
    });
  } catch (err) {
    next(err);
  }
};

// ── Campus Thread settings ───────────────────────────────────────────────────

/** GET /admin/thread/settings — slow-mode and admin-only flags. */
export const handleGetThreadSettings = async (_req, res, next) => {
  try {
    return res.json(await getThreadSettings());
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /admin/thread/settings — enable/disable slow mode and/or admin-only
 * posting. Both switches are independent and validated the same way.
 */
export const handleUpdateThreadSettings = async (req, res, next) => {
  try {
    const { slowMode, adminOnly, autoHideEnabled } = req.body ?? {};

    if (slowMode !== undefined && typeof slowMode !== "boolean") {
      return res.status(400).json({ message: "slowMode must be a boolean" });
    }
    if (adminOnly !== undefined && typeof adminOnly !== "boolean") {
      return res.status(400).json({ message: "adminOnly must be a boolean" });
    }
    if (
      autoHideEnabled !== undefined &&
      typeof autoHideEnabled !== "boolean"
    ) {
      return res
        .status(400)
        .json({ message: "autoHideEnabled must be a boolean" });
    }
    if (
      slowMode === undefined &&
      adminOnly === undefined &&
      autoHideEnabled === undefined
    ) {
      return res.status(400).json({
        message:
          "slowMode, adminOnly or autoHideEnabled must be a boolean",
      });
    }

    const admin = await User.findById(req.user?.userId)
      .select("nickname")
      .lean();
    const settings = await setThreadSettings({
      slowMode,
      adminOnly,
      autoHideEnabled,
      updatedBy: req.user?.userId || null,
      updatedByName: admin?.nickname || null,
    });

    // Everyone currently in the thread room must see the new state without a
    // refresh: non-admins lock/unlock their composer and admins see the flag.
    // The setting is already persisted, so a missing socket server must not
    // turn a successful update into a 500.
    try {
      broadcastThreadSettings(getIo(), settings);
    } catch {
      // Best-effort live update.
    }

    return res.json(settings);
  } catch (err) {
    next(err);
  }
};

// ── PATCH /admin/reports/:reportId ────────────────────────────────────────────

/**
 * Updates the status of a report ("reviewed" or "dismissed").
 * If dismissed, resumes the scheduled message deletion timer.
 */
export const handleUpdateReportStatus = async (req, res, next) => {
  try {
    const { reportId } = req.params;
    const { status } = req.body;

    if (!["reviewed", "dismissed"].includes(status)) {
      return res.status(400).json({ message: "Status must be 'reviewed' or 'dismissed'" });
    }

    const report = await Report.findById(reportId);
    if (!report) {
      return res.status(404).json({ message: "Report not found" });
    }

    report.status = status;
    await report.save();

    // Dismissed or Reviewed → schedule deletion after 7 days
    if (status === "dismissed" || status === "reviewed") {
      const report = await Report.findById(reportId);
      if (report?.conversationId) {
        const { scheduleReportedMessageDeletion } = await import("../utils/messageCleanup.js");
        scheduleReportedMessageDeletion(report.conversationId);
      }
    }

    return res.json(report);
  } catch (err) {
    next(err);
  }
};

// ── GET /admin/users ──────────────────────────────────────────────────────────

/**
 * Returns all users, optionally filtered by email search string.
 */
export const handleGetUsers = async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.search?.trim()) {
      const searchTerm = req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

      filter.$or = [
        { email: { $regex: searchTerm, $options: "i" } },
        { nickname: { $regex: searchTerm, $options: "i" } },
      ];
    }

    const [users, reportCounts] = await Promise.all([
      User.find(filter)
        .select("email nickname createdAt isVerified isBanned banExpiresAt banReason isAdmin banHistory threadBanned threadMutedUntil")
        .sort({ createdAt: -1 }),
      Report.aggregate([
        { $group: { _id: "$reported", count: { $sum: 1 } } },
      ]),
    ]);

    // Build a fast lookup map: userId → report count
    const countMap = new Map(
      reportCounts.map((r) => [r._id.toString(), r.count])
    );

    const result = users.map((u) => ({
      ...u.toObject(),
      reportCount: countMap.get(u._id.toString()) ?? 0,
    }));

    return res.json(result);
  } catch (err) {
    next(err);
  }
};

// ── PATCH /admin/users/:userId/ban ────────────────────────────────────────────

/**
 * Bans a user. Duration can be "1d", "7d", or "permanent".
 * Cannot ban yourself or another admin.
 */
export const handleBanUser = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const {
      duration,
      reason,
      removeRecentMessages,
      removalWindow,
      removalReason,
    } = req.body;

    if (!["1d", "7d", "permanent"].includes(duration)) {
      return res.status(400).json({ message: "Duration must be '1d', '7d', or 'permanent'" });
    }

    if (req.user.userId === userId) {
      return res.status(400).json({ message: "You cannot ban yourself" });
    }

    const target = await User.findById(userId);
    if (!target) {
      return res.status(404).json({ message: "User not found" });
    }
    if (target.isAdmin) {
      return res.status(403).json({ message: "Cannot ban another admin" });
    }

    let banExpiresAt = null;
    if (duration === "1d") banExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    if (duration === "7d") banExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    // "permanent" leaves banExpiresAt as null

    const banReason = reason || "Violation of community guidelines";

    const updated = await User.findByIdAndUpdate(
      userId,
      {
        $set: { isBanned: true, banExpiresAt, banReason },
        $push: { banHistory: { duration, bannedAt: new Date(), reason: banReason } },
      },
      { returnDocument: 'after', select: "email createdAt isVerified isBanned banExpiresAt banReason isAdmin banHistory" }
    );

    // Immediately kick all active sockets belonging to the banned user.
    // We do this AFTER the DB write so the ban check in socket middleware
    // blocks any instant reconnect attempt.
    try {
      // Cancel any direct-chat invite involving the banned user even if they
      // are offline and therefore have no disconnect event of their own.
      cancelInvitesForUser(userId);

      const io = getIo();
      const sockets = await io.fetchSockets();
      for (const s of sockets) {
        if (s.userId === userId) {
          s.emit("banned", {
            message: updated.banExpiresAt === null
              ? `Your account has been permanently suspended. Reason: ${updated.banReason}`
              : `Your account has been temporarily suspended until ${updated.banExpiresAt.toLocaleString("en-GB")}. Reason: ${updated.banReason}`,
            reason: updated.banReason,
          });
          s.disconnect(true);
        }
      }
    } catch (kickErr) {
      // Non-fatal — ban is already saved; socket kick is best-effort
      console.error("[Ban] Failed to kick sockets:", kickErr.message);
    }

    // Best-effort cleanup. The ban is already durable; a failed removal is
    // reported in the response but never rolls the ban back.
    let removal = null;
    if (removeRecentMessages === true) {
      removal = await removeThreadMessagesSafely({
        userId,
        window: removalWindow,
        reason:
          normalizeThreadReason(removalReason || reason) || banReason,
        adminId: req.user.userId,
      });
    }

    const payload = updated.toObject ? updated.toObject() : { ...updated };
    if (removal) payload.removal = removal;
    return res.json(payload);
  } catch (err) {
    next(err);
  }
};

// ── PATCH /admin/users/:userId/unban ──────────────────────────────────────────

/**
 * Lifts a ban from a user.
 */
export const handleUnbanUser = async (req, res, next) => {
  try {
    const { userId } = req.params;

    const updated = await User.findByIdAndUpdate(
      userId,
      { isBanned: false, banExpiresAt: null, banReason: null },
      { returnDocument: 'after', select: "email createdAt isVerified isBanned banExpiresAt banReason isAdmin banHistory" }
    );

    if (!updated) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.json(updated);
  } catch (err) {
    next(err);
  }
};

// ── GET /admin/users/:userId/reports ─────────────────────────────────────────

/**
 * Returns all reports filed against a specific user.
 */
export const handleGetUserReports = async (req, res, next) => {
  try {
    const { userId } = req.params;

    const reports = await Report.find({ reported: userId })
      .populate("reporter", "email")
      .sort({ createdAt: -1 });

    return res.json(reports);
  } catch (err) {
    next(err);
  }
};

// ── GET /admin/feedback ───────────────────────────────────────────────────────

/**
 * Returns all user feedback sorted by newest first.
 */
export const handleGetFeedback = async (req, res, next) => {
  try {
    const feedbackList = await Feedback.find()
      .populate("userId", "email")
      .sort({ createdAt: -1 });

    const mapped = feedbackList.map((f) => ({
      _id: f._id,
      comment: f.comment,
      createdAt: f.createdAt,
      username: f.userId?.email ? f.userId.email.split("@")[0] : "Unknown",
    }));

    return res.json(mapped);
  } catch (err) {
    next(err);
  }
};
