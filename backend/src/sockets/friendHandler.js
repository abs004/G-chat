import mongoose from "mongoose";
import Conversation from "../models/Conversation.js";
import Friendship from "../models/Friendship.js";
import User from "../models/User.js";
import { checkBanStatus } from "../utils/banCheck.js";

const MAX_FRIENDS = 50;
const MAX_REQUESTS_PER_HOUR = 10;
const REQUEST_WINDOW_MS = 60 * 60 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;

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
    });
    return false;
  }

  socket.nickname = user.nickname;
  return true;
};

const fail = (socket, message) => {
  socket.emit("friend-error", { message });
};

const emitInternalError = (socket, event, err) => {
  console.error(`[Socket] ${event} error:`, err?.message || "Unknown error");
  socket.emit("friend-error", {
    message: "Something went wrong. Please try again.",
  });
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
      $set: { status: "accepted", acceptedAt: new Date() },
      // Accepted friendships must never be removed by the TTL index.
      $unset: { pendingExpiresAt: 1 },
    },
    { returnDocument: "after" }
  );

  if (!accepted) return null;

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

      if (!mongoose.isValidObjectId(conversationId)) {
        return fail(socket, "Invalid conversation");
      }

      const conversation = await Conversation.findById(conversationId).select(
        "participants isActive"
      );
      if (!conversation) return fail(socket, "Conversation not found");
      if (!conversation.isActive) {
        return fail(socket, "This chat is no longer active");
      }

      const participants = conversation.participants.map((p) => p.toString());
      if (!participants.includes(me)) {
        return fail(socket, "You are not a participant in this conversation");
      }

      const others = participants.filter((p) => p !== me);
      if (others.length !== 1) return fail(socket, "Conversation not found");
      const partnerId = others[0];

      // The partner must still be connected to this conversation's room.
      const roomId = conversation._id.toString();
      const roomSockets = await io.in(roomId).fetchSockets();
      const partnerSockets = roomSockets.filter((s) => s.userId === partnerId);
      if (partnerSockets.length === 0) {
        return fail(socket, "Your chat partner is no longer connected");
      }

      const pair = buildPair(me, partnerId);
      const existing = await Friendship.findOne({ pairKey: pair.pairKey });

      if (existing?.status === "accepted") {
        return fail(socket, "You are already friends");
      }

      // Do not let a request reach a currently banned user. Use a generic
      // message so the requester learns nothing about the ban details.
      const { banned } = await checkBanStatus(partnerId);
      if (banned) return fail(socket, "This user is currently unavailable");

      const [myFriendCount, partnerFriendCount] = await Promise.all([
        countAcceptedFriends(me),
        countAcceptedFriends(partnerId),
      ]);
      if (myFriendCount >= MAX_FRIENDS || partnerFriendCount >= MAX_FRIENDS) {
        return fail(socket, "Friend limit reached");
      }

      if (existing?.status === "pending") {
        // The partner already sent a request → mutual request, accept now.
        if (existing.requestedBy.toString() !== me) {
          const accepted = await acceptFriendship(existing, io);
          if (!accepted) return fail(socket, "Request already sent");
          return;
        }
        return fail(socket, "Request already sent");
      }

      if (hasExceededRequestLimit(me)) {
        return fail(socket, "Too many friend requests. Please try again later.");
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
        return fail(socket, "Request already sent");
      }
      emitInternalError(socket, "send-friend-request", err);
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

      const conversation = await Conversation.findById(
        friendship.conversationId
      ).select("isActive");
      if (!conversation || !conversation.isActive) {
        return fail(socket, "This chat has ended");
      }

      if (!accept) {
        const deleted = await Friendship.findOneAndDelete({
          _id: friendship._id,
          status: "pending",
          requestedBy: friendship.requestedBy,
        });
        if (!deleted) return fail(socket, "Friend request not found");

        await emitToUserSockets(
          io,
          friendship.requestedBy.toString(),
          "friend-request-declined",
          { friendshipId: friendship._id }
        );
        return;
      }

      const accepted = await acceptFriendship(friendship, io);
      if (!accepted) return fail(socket, "Friend request not found");
    } catch (err) {
      emitInternalError(socket, "respond-friend-request", err);
    }
  });

  // ── cancel-friend-request ────────────────────────────────────────────────
  // Payload: { friendshipId }. Only the original requester may cancel.
  socket.on("cancel-friend-request", async ({ friendshipId } = {}) => {
    try {
      if (!(await ensureNickname(socket))) return;

      if (!mongoose.isValidObjectId(friendshipId)) {
        return fail(socket, "Friend request not found");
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
      if (friendship.requestedBy.toString() !== me) {
        return fail(socket, "Only the requester can cancel this request");
      }

      const deleted = await Friendship.findOneAndDelete({
        _id: friendship._id,
        status: "pending",
        requestedBy: me,
      });
      if (!deleted) return fail(socket, "Friend request not found");

      const partnerId = members.find((id) => id !== me);
      if (partnerId) {
        await emitToUserSockets(
          io,
          partnerId,
          "friend-request-cancelled",
          { friendshipId: friendship._id }
        );
      }
    } catch (err) {
      emitInternalError(socket, "cancel-friend-request", err);
    }
  });
};

export default registerFriendHandlers;
