import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import Conversation from "../models/Conversation.js";
import Friendship from "../models/Friendship.js";
import ThreadMessage from "../models/ThreadMessage.js";
import User from "../models/User.js";
import { checkBanStatus } from "../utils/banCheck.js";
import {
  logServiceUnavailable,
  socketServiceUnavailablePayload,
} from "../utils/serviceUnavailable.js";
import { emitToUser, getUserSockets, isOnline } from "./presence.js";
import { removeUserFromQueue } from "./matchHandler.js";
import { sendFriendInvitePush } from "../controllers/pushController.js";
import { getThreadPreview } from "../services/threadService.js";
import {
  assertConversationParticipant,
  ConversationAccessError,
  CONVERSATION_NOT_FOUND_MESSAGE,
} from "../services/conversationAccessService.js";
import {
  THREAD_FRIEND_REQUEST_TTL_MS,
  THREAD_PENDING_REQUEST_LIMIT,
  THREAD_REQUEST_DAILY_LIMIT,
} from "../config/thread.js";
import {
  clearThreadDecline,
  findThreadDeclineBlock,
  recordThreadDecline,
} from "../services/threadDeclineService.js";
import {
  emitThreadFriendRequestClosed,
  emitThreadFriendRequestReceived,
} from "../services/threadFriendRequestLive.js";

const MAX_FRIENDS = 50;
const MAX_REQUESTS_PER_HOUR = 10;
const REQUEST_WINDOW_MS = 60 * 60 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_INVITES_PER_HOUR = 20;
const INVITE_TTL_MS = 30 * 1000;
const OFFLINE_INVITE_TTL_MS = 2 * 60 * 1000;
const FRIEND_UNREACHABLE_MESSAGE = "Couldn't reach this friend right now";

// ── Campus Thread friend-request protections ─────────────────────────────────
// Thread requests are capped separately from direct-chat requests so one
// surface cannot exhaust the other's budget. Both caps are DB-backed counts
// over Friendship documents with origin "thread"; they survive restarts.
const startOfUtcDay = () => {
  const now = new Date();
  now.setUTCHours(0, 0, 0, 0);
  return now;
};

/**
 * In-memory rate limit: Map<userId, timestamps[]> of friend requests sent in
 * the last hour. NOTE: this resets whenever the server restarts, so it is a
 * best-effort spam guard rather than a durable quota.
 */
const requestLog = new Map();

const pruneRequestLog = (userId) => {
  const now = Date.now();
  const recent = (requestLog.get(userId) || []).filter(
    (timestamp) => now - timestamp < REQUEST_WINDOW_MS
  );
  if (recent.length === 0) requestLog.delete(userId);
  else requestLog.set(userId, recent);
  return recent;
};

const hasExceededRequestLimit = (userId) =>
  pruneRequestLog(userId).length >= MAX_REQUESTS_PER_HOUR;

const recordRequest = (userId) => {
  const recent = pruneRequestLog(userId);
  recent.push(Date.now());
  requestLog.set(userId, recent);
};

/**
 * Outstanding direct-chat invites, keyed by inviteId.
 * Entry: { inviteId, inviterId, friendId, friendshipId, expiresAt, offline,
 *          inviterNickname, inviterAvatarSeed, timer }.
 * Purely in-memory: server restarts drop all invites.
 */
const invites = new Map();

/**
 * In-memory invite rate limit: Map<userId, timestamps[]> of invites sent in
 * the last hour. NOTE: this resets whenever the server restarts.
 */
const inviteLog = new Map();

const pruneInviteLog = (userId) => {
  const now = Date.now();
  const recent = (inviteLog.get(userId) || []).filter(
    (timestamp) => now - timestamp < REQUEST_WINDOW_MS
  );
  if (recent.length === 0) inviteLog.delete(userId);
  else inviteLog.set(userId, recent);
  return recent;
};

const hasExceededInviteLimit = (userId) =>
  pruneInviteLog(userId).length >= MAX_INVITES_PER_HOUR;

const recordInvite = (userId) => {
  const recent = pruneInviteLog(userId);
  recent.push(Date.now());
  inviteLog.set(userId, recent);
};

/** Finds any pending invite the user is part of (as inviter or invitee). */
const findInviteForUser = (userId) => {
  for (const invite of invites.values()) {
    if (invite.inviterId === userId || invite.friendId === userId) {
      return invite;
    }
  }
  return null;
};

/** Removes an invite from the map and clears its expiry timer. */
const disposeInvite = (inviteId) => {
  const invite = invites.get(inviteId);
  if (!invite) return null;

  invites.delete(inviteId);
  if (invite.timer) {
    clearTimeout(invite.timer);
    invite.timer = null;
  }
  return invite;
};

/** Called by the invite timer: delete the invite and notify both sides. */
const expireInvite = (inviteId) => {
  const invite = disposeInvite(inviteId);
  if (!invite) return;

  emitToUser(invite.inviterId, "friend-chat-invite-expired", { inviteId });
  emitToUser(invite.friendId, "friend-chat-invite-expired", { inviteId });
};

/**
 * Clears every invite involving a user and notifies the other side.
 * Used when that user's last socket disconnects.
 */
const clearInvitesForUser = (userId, eventName) => {
  for (const invite of [...invites.values()]) {
    if (invite.inviterId !== userId && invite.friendId !== userId) continue;

    disposeInvite(invite.inviteId);
    const otherId =
      invite.inviterId === userId ? invite.friendId : invite.inviterId;
    emitToUser(otherId, eventName, { inviteId: invite.inviteId });
  }
};

/**
 * Cancels every invite a user is part of and notifies the other participant.
 * Exported for admin ban handling, where the banned user may be offline and
 * therefore has no disconnect event to trigger the normal cleanup.
 */
export const cancelInvitesForUser = (userId) => {
  const id = userId?.toString();
  if (!id) return;
  clearInvitesForUser(id, "friend-chat-invite-cancelled");
};

/**
 * Cancels any outstanding invite between two users (both sides notified).
 * Exported so the unfriend controller can clean up invites without touching
 * the invite Map directly.
 */
export const cancelInvitesBetween = (userOne, userTwo) => {
  const first = userOne?.toString();
  const second = userTwo?.toString();
  if (!first || !second) return;

  for (const invite of [...invites.values()]) {
    const members = [invite.inviterId, invite.friendId];
    if (!members.includes(first) || !members.includes(second)) continue;

    disposeInvite(invite.inviteId);
    emitToUser(invite.inviterId, "friend-chat-invite-cancelled", {
      inviteId: invite.inviteId,
    });
    emitToUser(invite.friendId, "friend-chat-invite-cancelled", {
      inviteId: invite.inviteId,
    });
  }
};

/**
 * One query for all active conversations involving the given users.
 * Returns the set of user IDs that are currently in an active conversation.
 */
const getUsersInActiveChat = async (userIds) => {
  if (userIds.length === 0) return new Set();

  const conversations = await Conversation.find({
    participants: { $in: userIds },
    isActive: true,
  })
    .select("participants")
    .lean();

  const busy = new Set();
  for (const conversation of conversations) {
    for (const participant of conversation.participants) {
      busy.add(participant.toString());
    }
  }
  return busy;
};

/** Sorted user pair + pairKey. A↔B and B↔A always resolve to the same values. */
const buildPair = (userOne, userTwo) => {
  const ids = [userOne.toString(), userTwo.toString()].sort();
  return { userA: ids[0], userB: ids[1], pairKey: `${ids[0]}_${ids[1]}` };
};

const countAcceptedFriends = (userId) =>
  Friendship.countDocuments({
    status: "accepted",
    $or: [{ userA: userId }, { userB: userId }],
  });

/**
 * Same nickname rule as the chat handlers. The match handler's guard runs
 * asynchronously on connection, so we re-check per event (cached on the socket
 * afterwards) instead of assuming socket.nickname is already populated.
 */
const ensureNickname = async (socket) => {
  if (socket.nickname) return true;

  const user = await User.findById(socket.userId).select("nickname").lean();
  if (!user?.nickname) {
    socket.emit("friend-error", {
      message: "Please set a nickname before chatting",
      code: "GENERIC",
    });
    return false;
  }

  socket.nickname = user.nickname;
  return true;
};

const fail = (socket, message, code = "GENERIC") => {
  socket.emit("friend-error", { message, code });
};

/**
 * One generic reply for every "we cannot deliver this" case. Using the same
 * text everywhere prevents an inviter from learning whether the friend
 * enabled notifications. The internal reason is logged by sendFriendInvitePush.
 */
const failUnreachable = (socket) => {
  socket.emit("friend-error", {
    message: FRIEND_UNREACHABLE_MESSAGE,
    code: "FRIEND_UNREACHABLE",
  });
};

const emitInternalError = (socket, event, err) => {
  // Unexpected errors here are database/eligibility lookup failures: fail
  // closed with the retryable service code instead of a generic rejection.
  logServiceUnavailable(`socket ${event}`, err, { userId: socket.userId });
  socket.emit("friend-error", socketServiceUnavailablePayload());
};

/** Emits an event to every connected socket belonging to a user (all tabs). */
const emitToUserSockets = async (io, userId, event, payload) => {
  const sockets = await io.fetchSockets();
  for (const s of sockets) {
    if (s.userId === userId) s.emit(event, payload);
  }
};

/**
 * Emits "friend-request-accepted" to both members. Each user only receives the
 * OTHER user's nickname and avatarSeed — never email, ban data, or history.
 */
const emitAccepted = async (io, friendship) => {
  const userAId = friendship.userA.toString();
  const userBId = friendship.userB.toString();

  const [userA, userB] = await Promise.all([
    User.findById(userAId).select("nickname avatarSeed").lean(),
    User.findById(userBId).select("nickname avatarSeed").lean(),
  ]);

  const sockets = await io.fetchSockets();
  for (const s of sockets) {
    if (s.userId === userAId) {
      s.emit("friend-request-accepted", {
        friendshipId: friendship._id,
        friend: {
          nickname: userB?.nickname ?? null,
          avatarSeed: userB?.avatarSeed || "default",
        },
      });
    } else if (s.userId === userBId) {
      s.emit("friend-request-accepted", {
        friendshipId: friendship._id,
        friend: {
          nickname: userA?.nickname ?? null,
          avatarSeed: userA?.avatarSeed || "default",
        },
      });
    }
  }
};

/**
 * Marks a pending friendship accepted and notifies both users.
 * The conditional update prevents a double-accept race; returns null if the
 * document was no longer pending.
 */
const acceptFriendship = async (friendship, io) => {
  const accepted = await Friendship.findOneAndUpdate(
    { _id: friendship._id, status: "pending" },
    {
      $set: {
        status: "accepted",
        acceptedAt: new Date(),
        // Pending requests cannot change these flags, so accepting is a safe
        // point to apply the "alerts on by default" behaviour even to requests
        // created before the model defaults changed.
        notifyOnlineA: true,
        notifyOnlineB: true,
      },
      // Accepted friendships must never be removed by the TTL index.
      $unset: { pendingExpiresAt: 1 },
    },
    { returnDocument: "after" }
  );

  if (!accepted) return null;

  // A completed relationship supersedes any directional strike memory, so a
  // later re-request after unfriending is not pre-blocked by an old decline.
  if (accepted.origin === "thread") {
    const recipient =
      accepted.requestedBy.toString() === accepted.userA.toString()
        ? accepted.userB
        : accepted.userA;
    await clearThreadDecline(accepted.requestedBy, recipient);
    // The pending request no longer exists, so every thread popup for the
    // recipient (including other tabs/devices) must close.
    await emitThreadFriendRequestClosed(io, recipient, accepted._id);
  }

  await emitAccepted(io, accepted);
  return accepted;
};

/**
 * Registers the friend-request socket handlers for a connected socket.
 *
 * Registered from sockets/index.js after the match handlers (which perform the
 * nickname guard on connection). The per-event guard above keeps the rule
 * enforced even though that connection-time guard is asynchronous.
 *
 * @param {import('socket.io').Socket} socket
 * @param {import('socket.io').Server} io
 */
const registerFriendHandlers = (socket, io) => {
  // ── send-friend-request ──────────────────────────────────────────────────
  // Payload: { conversationId }. All identity/state comes from the server;
  // the client can never choose the partner.
  socket.on("send-friend-request", async ({ conversationId } = {}) => {
    try {
      const me = socket.userId;

      if (!(await ensureNickname(socket))) return;

      let conversation;
      try {
        conversation = await assertConversationParticipant(
          me,
          conversationId,
          { requireActive: true }
        );
      } catch (err) {
        if (err instanceof ConversationAccessError) {
          console.warn(
            `[Socket] send-friend-request denied for user ${socket.userId}`
          );
          return fail(socket, CONVERSATION_NOT_FOUND_MESSAGE);
        }
        throw err;
      }

      const participants = conversation.participants.map((p) => p.toString());
      const others = participants.filter((p) => p !== me);
      if (others.length !== 1) return fail(socket, "Conversation not found");
      const partnerId = others[0];

      // The partner must still be connected to this conversation's room.
      const roomId = conversation._id.toString();
      const roomSockets = await io.in(roomId).fetchSockets();
      const partnerSockets = roomSockets.filter((s) => s.userId === partnerId);
      if (partnerSockets.length === 0) {
        return fail(
          socket,
          "Your chat partner is no longer connected",
          "PARTNER_UNAVAILABLE"
        );
      }

      const pair = buildPair(me, partnerId);
      const existing = await Friendship.findOne({ pairKey: pair.pairKey });

      if (existing?.status === "accepted") {
        return fail(socket, "You are already friends", "ALREADY_FRIENDS");
      }

      // Do not let a request reach a currently banned user. Use a generic
      // message so the requester learns nothing about the ban details.
      const { banned } = await checkBanStatus(partnerId);
      if (banned) {
        return fail(
          socket,
          "This user is currently unavailable",
          "PARTNER_UNAVAILABLE"
        );
      }

      const [myFriendCount, partnerFriendCount] = await Promise.all([
        countAcceptedFriends(me),
        countAcceptedFriends(partnerId),
      ]);
      if (myFriendCount >= MAX_FRIENDS || partnerFriendCount >= MAX_FRIENDS) {
        return fail(socket, "Friend limit reached", "FRIEND_LIMIT");
      }

      if (existing?.status === "pending") {
        // The partner already sent a request → mutual request, accept now.
        if (existing.requestedBy.toString() !== me) {
          const accepted = await acceptFriendship(existing, io);
          if (!accepted) {
            return fail(socket, "Request already sent", "REQUEST_ALREADY_SENT");
          }
          return;
        }
        return fail(socket, "Request already sent", "REQUEST_ALREADY_SENT");
      }

      if (hasExceededRequestLimit(me)) {
        return fail(
          socket,
          "Too many friend requests. Please try again later.",
          "RATE_LIMITED"
        );
      }

      const friendship = new Friendship({
        userA: pair.userA,
        userB: pair.userB,
        pairKey: pair.pairKey,
        status: "pending",
        requestedBy: me,
        conversationId: conversation._id,
        pendingExpiresAt: new Date(Date.now() + PENDING_TTL_MS),
      });

      await friendship.save();
      recordRequest(me);

      socket.emit("friend-request-sent", { friendshipId: friendship._id });
      // Only the partner's sockets in this room, never the requester's.
      for (const partnerSocket of partnerSockets) {
        partnerSocket.emit("friend-request-received", {
          friendshipId: friendship._id,
        });
      }
    } catch (err) {
      if (err?.code === 11000) {
        // Unique pairKey race or an already-pending request.
        return fail(socket, "Request already sent", "REQUEST_ALREADY_SENT");
      }
      emitInternalError(socket, "send-friend-request", err);
    }
  });

  // ── send-friend-request-from-thread ──────────────────────────────────────
  // Payload: { messageId } only. The server resolves the sender from the
  // thread message, so the client never learns or supplies an account id.
  //
  // Protections:
  //   - recipient opt-out setting;
  //   - existing friendship / mutual-request auto-accept;
  //   - global ban check on the recipient;
  //   - daily outgoing cap (5) and pending-per-sender cap (5), both counted
  //     from Friendship rows so they survive restarts;
  //   - friend-list limit on both sides;
  //   - 72-hour pending TTL and directional decline strikes (the first decline
  //     does not block; a second decline within the strike window blocks for
  //     5 days);
  //   - no push notification is sent for thread-originated requests.
  socket.on("send-friend-request-from-thread", async ({ messageId } = {}, ack) => {
    const respond = typeof ack === "function" ? ack : () => {};
    const failThread = (message, code = "GENERIC", extra = {}) => {
      fail(socket, message, code);
      respond({ ok: false, code, message, ...extra });
    };

    try {
      const me = socket.userId;

      if (!(await ensureNickname(socket))) {
        respond({ ok: false, code: "GENERIC" });
        return;
      }

      if (typeof messageId !== "string" || !mongoose.isValidObjectId(messageId)) {
        return failThread("Message not found", "NOT_FOUND");
      }

      // Deliberately no createdAt window filter: a request may be sent after
      // the public 72-hour window, as long as the message row still exists.
      const threadMessage = await ThreadMessage.findById(messageId)
        .select(
          "sender nickname avatarSeed avatarOptions handle content deletedByUser deletedByAdmin autoHidden"
        )
        .lean();

      if (
        !threadMessage ||
        threadMessage.deletedByUser ||
        threadMessage.deletedByAdmin ||
        threadMessage.autoHidden
      ) {
        return failThread("Message not found", "NOT_FOUND");
      }

      const partnerId = threadMessage.sender.toString();
      if (partnerId === me) {
        return failThread("You can't send a friend request to yourself", "SELF");
      }

      const { banned } = await checkBanStatus(partnerId);
      if (banned) {
        return failThread(
          "This user is currently unavailable",
          "PARTNER_UNAVAILABLE"
        );
      }

      const partner = await User.findById(partnerId)
        .select("threadFriendRequestsOptOut")
        .lean();
      if (partner?.threadFriendRequestsOptOut === true) {
        return failThread(
          "This person isn't accepting friend requests from the thread.",
          "THREAD_REQUESTS_OPTED_OUT"
        );
      }

      // Only needed for legacy thread messages created before nickname
      // snapshots existed.
      const senderProfile = await User.findById(me)
        .select("nickname avatarSeed avatarOptions")
        .lean();

      const pair = buildPair(me, partnerId);
      const existing = await Friendship.findOne({ pairKey: pair.pairKey });

      if (existing?.status === "accepted") {
        return failThread("You are already friends", "ALREADY_FRIENDS");
      }

      if (existing?.status === "pending") {
        // The other side already asked — treat this as a mutual request.
        if (existing.requestedBy.toString() !== me) {
          const accepted = await acceptFriendship(existing, io);
          if (!accepted) {
            return failThread("Request already sent", "REQUEST_ALREADY_SENT");
          }
          respond({ ok: true, accepted: true, friendshipId: existing._id });
          return;
        }
        // Not a failure from the user's point of view: the card must show
        // "Request sent" + Cancel. Include the opaque request id so the client
        // can offer Cancel without another round-trip.
        return failThread("Request already sent", "REQUEST_ALREADY_SENT", {
          friendshipId: existing._id,
        });
      }

      // A second decline inside the strike window silently blocks new requests
      // for five days. A first strike (or an ended block) does not block. The
      // rejection is byte-for-byte identical to the opt-out one so the sender
      // cannot tell a block from an opt-out, or learn the strike count/date.
      const blocked = await findThreadDeclineBlock(me, partnerId);
      if (blocked) {
        return failThread(
          "This person isn't accepting friend requests from the thread.",
          "THREAD_REQUESTS_OPTED_OUT"
        );
      }

      // The checks above return before any friendship row is created, so a
      // blocked attempt never consumes the daily or pending thread-request
      // quota (both are counted from Friendship rows).

      const [
        myFriendCount,
        partnerFriendCount,
        pendingMine,
        sentToday,
      ] = await Promise.all([
        countAcceptedFriends(me),
        countAcceptedFriends(partnerId),
        Friendship.countDocuments({
          requestedBy: me,
          status: "pending",
          origin: "thread",
        }),
        // DB-backed so it survives restarts, unlike the previous in-memory
        // counter. UTC midnight bounds the "day".
        Friendship.countDocuments({
          requestedBy: me,
          origin: "thread",
          createdAt: { $gte: startOfUtcDay() },
        }),
      ]);

      if (myFriendCount >= MAX_FRIENDS || partnerFriendCount >= MAX_FRIENDS) {
        return failThread("Friend limit reached", "FRIEND_LIMIT");
      }

      if (pendingMine >= THREAD_PENDING_REQUEST_LIMIT) {
        return failThread(
          "You already have too many pending thread friend requests.",
          "THREAD_PENDING_LIMIT"
        );
      }

      if (sentToday >= THREAD_REQUEST_DAILY_LIMIT) {
        return failThread(
          "Too many thread friend requests today. Please try again later.",
          "RATE_LIMITED"
        );
      }

      const friendship = new Friendship({
        userA: pair.userA,
        userB: pair.userB,
        pairKey: pair.pairKey,
        status: "pending",
        requestedBy: me,
        origin: "thread",
        threadMessageId: threadMessage._id,
        // Snapshot the public thread identity the recipient already saw.
        // Falls back to the sender's current profile for legacy rows.
        threadNickname:
          threadMessage.nickname || threadMessage.handle || senderProfile?.nickname || null,
        threadAvatarSeed:
          threadMessage.avatarSeed || senderProfile?.avatarSeed || "default",
        threadAvatarOptions:
          threadMessage.avatarOptions ||
          senderProfile?.avatarOptions ||
          null,
        // Moderation-only context. The recipient card never receives this;
        // GET /friends/thread-requests deliberately omits it.
        threadPreview: getThreadPreview(threadMessage, 80),
        pendingExpiresAt: new Date(Date.now() + THREAD_FRIEND_REQUEST_TTL_MS),
      });

      await friendship.save();

      socket.emit("friend-request-sent", { friendshipId: friendship._id });
      // Recipient's live tabs get the badge/event only; no push is sent.
      emitToUser(partnerId, "friend-request-received", {
        friendshipId: friendship._id,
      });

      // Live popup only for the recipient's sockets that have Campus Thread
      // open. Payload uses the requester's current public profile (the same
      // resolution as the Friends tab card) and carries no message preview or
      // account ids.
      const liveAvatarOptions =
        senderProfile?.avatarOptions &&
        typeof senderProfile.avatarOptions === "object"
          ? senderProfile.avatarOptions
          : friendship.threadAvatarOptions &&
              typeof friendship.threadAvatarOptions === "object"
            ? friendship.threadAvatarOptions
            : {};
      await emitThreadFriendRequestReceived(io, partnerId, {
        friendshipId: friendship._id,
        nickname:
          senderProfile?.nickname ||
          friendship.threadNickname ||
          friendship.threadHandle ||
          "Someone",
        avatarSeed:
          senderProfile?.avatarSeed || friendship.threadAvatarSeed || "default",
        avatarOptions: liveAvatarOptions,
        expiresAt: friendship.pendingExpiresAt,
      });

      respond({ ok: true, friendshipId: friendship._id });
    } catch (err) {
      if (err?.code === 11000) {
        return failThread("Request already sent", "REQUEST_ALREADY_SENT");
      }
      emitInternalError(socket, "send-friend-request-from-thread", err);
      respond({ ok: false, code: "SERVICE_UNAVAILABLE" });
    }
  });

  // ── respond-friend-request ───────────────────────────────────────────────
  // Payload: { friendshipId, accept }. Only the non-requester member may
  // respond, and only while the original conversation is still active.
  socket.on("respond-friend-request", async ({ friendshipId, accept } = {}) => {
    try {
      if (!(await ensureNickname(socket))) return;

      if (!mongoose.isValidObjectId(friendshipId)) {
        return fail(socket, "Friend request not found");
      }
      if (typeof accept !== "boolean") {
        return fail(socket, "Invalid response");
      }

      const me = socket.userId;
      const friendship = await Friendship.findById(friendshipId);
      if (!friendship || friendship.status !== "pending") {
        return fail(socket, "Friend request not found");
      }

      const members = [
        friendship.userA.toString(),
        friendship.userB.toString(),
      ];
      if (!members.includes(me)) {
        return fail(socket, "Friend request not found");
      }
      if (friendship.requestedBy.toString() === me) {
        return fail(socket, "You cannot respond to your own request");
      }

      // Thread-originated requests are not tied to an active 1v1 chat; they
      // remain answerable from the Friends tab for their normal pending TTL.
      if (friendship.origin !== "thread") {
        const conversation = await Conversation.findById(
          friendship.conversationId
        ).select("isActive");
        if (!conversation || !conversation.isActive) {
          return fail(socket, "This chat has ended");
        }
      }

      if (!accept) {
        const deleted = await Friendship.findOneAndDelete({
          _id: friendship._id,
          status: "pending",
          requestedBy: friendship.requestedBy,
        });
        if (!deleted) return fail(socket, "Friend request not found");

        // Thread-origin declines are remembered directionally. The first
        // decline is only strike 1; a second decline within the strike window
        // starts the 5-day block. The requester still receives the same event
        // as before, so this memory is never surfaced.
        if (deleted.origin === "thread") {
          await recordThreadDecline({
            sender: deleted.requestedBy,
            recipient: me,
          });
        }

        await emitToUserSockets(
          io,
          friendship.requestedBy.toString(),
          "friend-request-declined",
          { friendshipId: friendship._id }
        );

        if (friendship.origin === "thread") {
          // Close the popup on every thread tab/device of the decliner.
          await emitThreadFriendRequestClosed(io, me, friendship._id);
        }
        return;
      }

      const accepted = await acceptFriendship(friendship, io);
      if (!accepted) return fail(socket, "Friend request not found");
    } catch (err) {
      emitInternalError(socket, "respond-friend-request", err);
    }
  });

  // ── cancel-friend-request ────────────────────────────────────────────────
  // Payload: { friendshipId } or { partnerUserId } (userId is also accepted).
  // Only the original requester may cancel. The ack mirrors the result so the
  // client can keep its spinner until the server has actually deleted it.
  socket.on("cancel-friend-request", async (payload = {}, ack) => {
    const respond = typeof ack === "function" ? ack : () => {};
    const reject = (message, code = "GENERIC") => {
      fail(socket, message, code);
      respond({ ok: false, code });
    };

    try {
      if (!(await ensureNickname(socket))) {
        respond({ ok: false, code: "GENERIC" });
        return;
      }

      const me = socket.userId;
      const friendshipId = payload?.friendshipId;
      const targetUserId = payload?.partnerUserId || payload?.userId;

      let friendship = null;
      if (mongoose.isValidObjectId(friendshipId)) {
        friendship = await Friendship.findById(friendshipId);
      }

      // A stale/missing id can still be resolved from the pair, but only for a
      // pending request the current user sent.
      const usableById =
        friendship &&
        friendship.status === "pending" &&
        friendship.requestedBy?.toString() === me;

      if (!usableById && mongoose.isValidObjectId(targetUserId)) {
        const pair = buildPair(me, targetUserId);
        friendship = await Friendship.findOne({
          pairKey: pair.pairKey,
          status: "pending",
          requestedBy: me,
        });
      }

      if (!friendship || friendship.status !== "pending") {
        return reject("Friend request not found", "NOT_FOUND");
      }

      const members = [
        friendship.userA.toString(),
        friendship.userB.toString(),
      ];
      if (!members.includes(me)) {
        return reject("Friend request not found", "NOT_FOUND");
      }
      if (friendship.requestedBy.toString() !== me) {
        return reject(
          "Only the requester can cancel this request",
          "NOT_REQUESTER"
        );
      }

      const deleted = await Friendship.findOneAndDelete({
        _id: friendship._id,
        status: "pending",
        requestedBy: me,
      });
      if (!deleted) return reject("Friend request not found", "NOT_FOUND");

      const partnerId = members.find((id) => id !== me);
      if (partnerId) {
        try {
          await emitToUserSockets(
            io,
            partnerId,
            "friend-request-cancelled",
            { friendshipId: friendship._id }
          );
          if (friendship.origin === "thread") {
            await emitThreadFriendRequestClosed(
              io,
              partnerId,
              friendship._id
            );
          }
        } catch (notifyErr) {
          // The delete already succeeded; a notification failure must not make
          // the requester believe the cancellation failed.
          console.error(
            "[Socket] cancel-friend-request notify error:",
            notifyErr?.message || "Unknown error"
          );
        }
      }

      respond({ ok: true });
    } catch (err) {
      emitInternalError(socket, "cancel-friend-request", err);
      respond({ ok: false, code: "SERVICE_UNAVAILABLE" });
    }
  });

  // ── invite-friend-chat ───────────────────────────────────────────────────
  // Payload: { friendshipId }. Invites an accepted friend into a private chat.
  // Waiting in the matchmaking queue does NOT count as busy; it is not an
  // active Conversation, so those friends are ideal invite candidates.
  socket.on("invite-friend-chat", async ({ friendshipId } = {}) => {
    try {
      const me = socket.userId;
      if (!(await ensureNickname(socket))) return;

      if (!mongoose.isValidObjectId(friendshipId)) {
        return fail(socket, "Friend not found");
      }

      const friendship = await Friendship.findById(friendshipId);
      if (!friendship || friendship.status !== "accepted") {
        return fail(socket, "Friend not found");
      }

      const members = [
        friendship.userA.toString(),
        friendship.userB.toString(),
      ];
      if (!members.includes(me)) {
        return fail(socket, "Friend not found");
      }
      const friendId = members.find((id) => id !== me);
      if (!friendId) return fail(socket, "Friend not found");

      const { banned } = await checkBanStatus(friendId);
      if (banned) {
        return fail(
          socket,
          "This user is currently unavailable",
          "PARTNER_UNAVAILABLE"
        );
      }

      // "Appear offline" must be indistinguishable from actually being
      // offline to the inviter. It drives every branch below: the `offline`
      // flag, the TTL, push-only delivery, and the busy check.
      const friendPresence = await User.findById(friendId)
        .select("appearOffline")
        .lean();
      const friendAppearsOffline = friendPresence?.appearOffline === true;

      const friendOnline = isOnline(friendId) && !friendAppearsOffline;

      const busy = await getUsersInActiveChat([me, friendId]);
      // An appear-offline friend can be in an active chat while looking
      // offline to everyone else, so this check would leak their presence.
      if (!friendAppearsOffline && busy.has(friendId)) {
        return fail(
          socket,
          "This friend is already in a chat",
          "PARTNER_UNAVAILABLE"
        );
      }
      if (busy.has(me)) {
        return fail(socket, "You are already in a chat");
      }

      if (findInviteForUser(me)) {
        return fail(socket, "You already have a pending chat invite");
      }
      if (findInviteForUser(friendId)) {
        return fail(
          socket,
          "This friend already has a pending chat invite",
          "PARTNER_UNAVAILABLE"
        );
      }

      if (hasExceededInviteLimit(me)) {
        return fail(
          socket,
          "Too many chat invites. Please try again later.",
          "RATE_LIMITED"
        );
      }

      // A decline no longer blocks re-inviting; only the recipient's hourly
      // push cap can reject an offline invite below.
      const offline = !friendOnline;

      const inviter = await User.findById(me)
        .select("nickname avatarSeed")
        .lean();

      const inviterNickname =
        inviter?.nickname ?? socket.nickname ?? null;
      const inviterAvatarSeed = inviter?.avatarSeed || "default";
      const ttl = offline ? OFFLINE_INVITE_TTL_MS : INVITE_TTL_MS;
      const expiresAt = Date.now() + ttl;

      const inviteId = randomUUID();
      const invite = {
        inviteId,
        inviterId: me,
        friendId,
        friendshipId: friendship._id.toString(),
        expiresAt,
        offline,
        inviterNickname,
        inviterAvatarSeed,
        timer: null,
      };

      // For an offline friend there are no sockets to receive the event, so
      // the push is the only delivery attempt. If it fails or is throttled,
      // do not leave a dangling invite behind.
      if (offline) {
        const pushed = await sendFriendInvitePush(
          friendId,
          inviterNickname,
          me
        );
        if (!pushed) return failUnreachable(socket);
      }

      invite.timer = setTimeout(() => expireInvite(inviteId), ttl);
      invites.set(inviteId, invite);
      recordInvite(me);

      socket.emit("friend-chat-invite-sent", {
        inviteId,
        expiresAt,
        offline,
      });

      // Online friends get the invite on every open tab. Offline friends
      // receive it through request-pending-invites once they reconnect.
      if (!offline) {
        emitToUser(friendId, "friend-chat-invite", {
          inviteId,
          expiresAt,
          offline,
          friend: {
            nickname: inviterNickname,
            avatarSeed: inviterAvatarSeed,
          },
        });
      }
    } catch (err) {
      emitInternalError(socket, "invite-friend-chat", err);
    }
  });

  // ── respond-friend-chat-invite ───────────────────────────────────────────
  // Payload: { inviteId, accept }. Only the invited user may respond.
  socket.on(
    "respond-friend-chat-invite",
    async ({ inviteId, accept } = {}) => {
      try {
        if (!(await ensureNickname(socket))) return;

        if (typeof inviteId !== "string" || typeof accept !== "boolean") {
          return fail(socket, "Invalid invite response");
        }

        const me = socket.userId;
        const invite = invites.get(inviteId);
        if (!invite) {
          return fail(socket, "This invite is no longer available");
        }
        if (invite.friendId !== me) {
          return fail(socket, "You cannot respond to this invite");
        }

        // Claim the invite before any await so concurrent tabs cannot both
        // act on it. First valid response wins.
        disposeInvite(inviteId);

        if (!accept) {
          emitToUser(invite.inviterId, "friend-chat-invite-declined", {
            inviteId,
          });
          return;
        }

        // ── Re-validate everything before creating the private chat ────────
        const friendship = await Friendship.findById(invite.friendshipId);
        if (!friendship || friendship.status !== "accepted") {
          return fail(socket, "You are no longer friends");
        }
        const members = [
          friendship.userA.toString(),
          friendship.userB.toString(),
        ];
        if (
          !members.includes(invite.inviterId) ||
          !members.includes(invite.friendId)
        ) {
          return fail(socket, "You are no longer friends");
        }

        if (!isOnline(invite.inviterId) || !isOnline(invite.friendId)) {
          return fail(socket, "This friend is offline", "PARTNER_UNAVAILABLE");
        }

        const [inviterBan, friendBan] = await Promise.all([
          checkBanStatus(invite.inviterId),
          checkBanStatus(invite.friendId),
        ]);
        if (inviterBan.banned || friendBan.banned) {
          return fail(
            socket,
            "This chat is no longer available",
            "PARTNER_UNAVAILABLE"
          );
        }

        const busy = await getUsersInActiveChat([
          invite.inviterId,
          invite.friendId,
        ]);
        if (busy.has(invite.inviterId) || busy.has(invite.friendId)) {
          return fail(
            socket,
            "One of you is already in a chat",
            "PARTNER_UNAVAILABLE"
          );
        }

        // Both users stop waiting for a random match.
        removeUserFromQueue(invite.inviterId);
        removeUserFromQueue(invite.friendId);

        // A fresh private conversation. match-found is intentionally NOT
        // emitted here: the client navigates to /chat and the existing
        // match-me rejoin path emits it from the active room.
        const conversation = await Conversation.create({
          participants: [invite.inviterId, invite.friendId],
        });
        const roomId = conversation._id.toString();

        const sockets = [
          ...getUserSockets(invite.inviterId),
          ...getUserSockets(invite.friendId),
        ];
        await Promise.all(sockets.map((s) => s.join(roomId)));

        emitToUser(invite.inviterId, "friend-chat-ready", {
          conversationId: conversation._id,
        });
        emitToUser(invite.friendId, "friend-chat-ready", {
          conversationId: conversation._id,
        });
      } catch (err) {
        emitInternalError(socket, "respond-friend-chat-invite", err);
      }
    }
  );

  // ── cancel-friend-chat-invite ────────────────────────────────────────────
  // Payload: { inviteId }. Only the inviter may cancel.
  socket.on("cancel-friend-chat-invite", async ({ inviteId } = {}) => {
    try {
      if (!(await ensureNickname(socket))) return;

      if (typeof inviteId !== "string") {
        return fail(socket, "Invalid invite");
      }

      const invite = invites.get(inviteId);
      if (!invite) {
        return fail(socket, "This invite is no longer available");
      }
      if (invite.inviterId !== socket.userId) {
        return fail(socket, "Only the inviter can cancel this invite");
      }

      disposeInvite(inviteId);
      emitToUser(invite.friendId, "friend-chat-invite-cancelled", {
        inviteId,
      });
    } catch (err) {
      emitInternalError(socket, "cancel-friend-chat-invite", err);
    }
  });

  // ── request-pending-invites ───────────────────────────────────────────────
  // The client emits this after attaching its friend-chat-invite listener.
  // This covers offline invites: when the friend reconnects, they pull any
  // still-unexpired invite with its original expiresAt. Each tab asks for
  // itself, so multi-tab delivery and first-response-wins are preserved.
  socket.on("request-pending-invites", () => {
    try {
      const userId = socket.userId;
      if (!userId) return;

      const now = Date.now();
      for (const invite of invites.values()) {
        if (invite.friendId !== userId) continue;
        if (invite.expiresAt <= now) continue;

        socket.emit("friend-chat-invite", {
          inviteId: invite.inviteId,
          expiresAt: invite.expiresAt,
          offline: invite.offline,
          friend: {
            nickname: invite.inviterNickname || "A friend",
            avatarSeed: invite.inviterAvatarSeed || "default",
          },
        });
      }
    } catch (err) {
      console.error(
        "[Socket] request-pending-invites error:",
        err?.message || "Unknown error"
      );
    }
  });

  // ── disconnect cleanup ───────────────────────────────────────────────────
  // Only when the user's LAST socket goes away: clear any outstanding invites
  // involving them and tell the other participant. Compare socket IDs so a
  // second open tab keeps its invites alive.
  socket.on("disconnect", () => {
    try {
      const userId = socket.userId;
      if (!userId) return;

      const hasOtherSocket = getUserSockets(userId).some(
        (s) => s.id !== socket.id
      );
      if (hasOtherSocket) return;

      clearInvitesForUser(userId, "friend-chat-invite-cancelled");
    } catch (err) {
      console.error(
        "[Socket] friend invite disconnect cleanup error:",
        err?.message || "Unknown error"
      );
    }
  });
};

export default registerFriendHandlers;
