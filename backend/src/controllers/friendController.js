import mongoose from "mongoose";
import Friendship from "../models/Friendship.js";
import User from "../models/User.js";
import Conversation from "../models/Conversation.js";
import { sendSuccess, sendError } from "../utils/response.js";
import { isOnline, emitToUser } from "../sockets/presence.js";
import { cancelInvitesBetween } from "../sockets/friendHandler.js";

/**
 * GET /friends
 * Returns the authenticated user's accepted friendships.
 *
 * Each item exposes ONLY:
 *   { friendshipId, nickname, avatarSeed, online, inChat, notifyOnline }
 * Never email, userId, ban details, or any other private field.
 *
 * `online` and `inChat` are always false for a friend whose "appear offline"
 * setting is on, so they look exactly like a genuinely offline friend.
 * `notifyOnline` is the requester's own side of the pair opt-in.
 *
 * Banned friends and friends without a nickname are excluded. `inChat` comes
 * from ONE query over all visible friend IDs, never one query per friend.
 */
export const handleGetFriends = async (req, res, next) => {
  try {
    const userId = req.user.userId;

    const friendships = await Friendship.find({
      status: "accepted",
      $or: [{ userA: userId }, { userB: userId }],
    })
      .select("userA userB notifyOnlineA notifyOnlineB")
      .lean();

    if (friendships.length === 0) {
      return sendSuccess(res, { friends: [] });
    }

    const friendshipIdByFriendId = new Map();
    const notifyOnlineByFriendId = new Map();
    const friendIds = [];

    for (const friendship of friendships) {
      const memberA = friendship.userA.toString();
      const requesterIsA = memberA === userId.toString();
      const friendId = requesterIsA
        ? friendship.userB.toString()
        : memberA;

      friendIds.push(friendId);
      friendshipIdByFriendId.set(friendId, friendship._id);
      notifyOnlineByFriendId.set(
        friendId,
        requesterIsA
          ? Boolean(friendship.notifyOnlineA)
          : Boolean(friendship.notifyOnlineB)
      );
    }

    const users = await User.find({ _id: { $in: friendIds } })
      .select("nickname avatarSeed isBanned banExpiresAt appearOffline")
      .lean();

    const now = new Date();
    const visibleFriends = users.filter(
      (user) =>
        !!user.nickname &&
        !(
          user.isBanned &&
          (!user.banExpiresAt || user.banExpiresAt > now)
        )
    );

    const visibleIds = visibleFriends.map((user) => user._id.toString());

    // ONE query for the active-chat state of every visible friend.
    const activeConversations = visibleIds.length > 0
      ? await Conversation.find({
          participants: { $in: visibleIds },
          isActive: true,
        })
          .select("participants")
          .lean()
      : [];

    const inChatIds = new Set();
    for (const conversation of activeConversations) {
      for (const participant of conversation.participants) {
        inChatIds.add(participant.toString());
      }
    }

    const friends = visibleFriends.map((user) => {
      const friendId = user._id.toString();
      return {
        friendshipId: friendshipIdByFriendId.get(friendId),
        nickname: user.nickname,
        avatarSeed: user.avatarSeed || "default",
        online: user.appearOffline !== true && isOnline(friendId),
        inChat: user.appearOffline !== true && inChatIds.has(friendId),
        notifyOnline: Boolean(notifyOnlineByFriendId.get(friendId)),
      };
    });

    // Online first, then nickname (case-insensitive).
    friends.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.nickname.localeCompare(b.nickname, undefined, {
        sensitivity: "base",
      });
    });

    return sendSuccess(res, { friends });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /friends/thread-requests
 *
 * Pending friend requests that originated from a Campus Thread message and
 * were sent TO the authenticated user. Each item exposes only the sender's
 * current public nickname/avatar — never the triggering message text, the
 * sender's user id, email, or private profile fields.
 */
export const handleGetThreadFriendRequests = async (req, res, next) => {
  try {
    const userId = req.user.userId;

    const requests = await Friendship.find({
      status: "pending",
      origin: "thread",
      requestedBy: { $ne: userId },
      $or: [{ userA: userId }, { userB: userId }],
    })
      .select(
        "requestedBy threadNickname threadAvatarSeed threadAvatarOptions threadHandle createdAt pendingExpiresAt"
      )
      .sort({ createdAt: -1 })
      .lean();

    // A card is answered by the message author, so it must show the person
    // who sent the request. Resolve the requester's CURRENT profile in one
    // batch (the same source the 1v1 friends list uses). The stored thread
    // snapshot remains the fallback for accounts that no longer exist.
    const requesterIds = [
      ...new Set(
        requests
          .map((request) => request.requestedBy?.toString())
          .filter(Boolean)
      ),
    ];
    const requesters = requesterIds.length
      ? await User.find({ _id: { $in: requesterIds } })
          .select("nickname avatarSeed avatarOptions")
          .lean()
      : [];
    const requesterById = new Map(
      requesters.map((user) => [user._id.toString(), user])
    );

    return sendSuccess(res, {
      requests: requests.map((request) => {
        const requester = requesterById.get(request.requestedBy?.toString());
        return {
          friendshipId: request._id,
          nickname:
            requester?.nickname ||
            request.threadNickname ||
            request.threadHandle ||
            "Someone",
          avatarSeed: requester?.avatarSeed || request.threadAvatarSeed || "default",
          avatarOptions:
            requester?.avatarOptions &&
            typeof requester.avatarOptions === "object"
              ? requester.avatarOptions
              : request.threadAvatarOptions &&
                  typeof request.threadAvatarOptions === "object"
                ? request.threadAvatarOptions
                : {},
          createdAt: request.createdAt,
          expiresAt: request.pendingExpiresAt || null,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /friends/:friendshipId/notify
 * Body: { enabled: boolean }
 *
 * Turns the requester's own "friend is online" push opt-in on or off for this
 * friendship. The other side's preference is never touched.
 */
export const handleUpdateNotifyOnline = async (req, res, next) => {
  try {
    const { friendshipId } = req.params;
    const userId = req.user.userId.toString();
    const { enabled } = req.body ?? {};

    if (typeof enabled !== "boolean") {
      return sendError(res, "enabled must be true or false", 400);
    }

    if (!mongoose.isValidObjectId(friendshipId)) {
      return sendError(res, "Invalid friendship ID", 400);
    }

    const friendship = await Friendship.findOne({
      _id: friendshipId,
      status: "accepted",
    });

    // Same 404 for "doesn't exist" and "not your friendship" so a caller
    // cannot probe other users' friendship IDs.
    if (!friendship) {
      return sendError(res, "Friendship not found", 404);
    }

    const requesterIsA = friendship.userA.toString() === userId;
    if (friendship.userB.toString() !== userId && !requesterIsA) {
      return sendError(res, "Friendship not found", 404);
    }

    const field = requesterIsA ? "notifyOnlineA" : "notifyOnlineB";
    friendship[field] = enabled;
    await friendship.save();

    return sendSuccess(res, {
      friendshipId: friendship._id,
      notifyOnline: enabled,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * DELETE /friends/:friendshipId
 * Removes an ACCEPTED friendship. Either member may do this.
 * Cancels any outstanding direct-chat invite between the two users and
 * notifies the other member's live sockets.
 */
export const handleRemoveFriend = async (req, res, next) => {
  try {
    const { friendshipId } = req.params;
    const userId = req.user.userId.toString();

    if (!mongoose.isValidObjectId(friendshipId)) {
      return sendError(res, "Invalid friendship ID", 400);
    }

    const friendship = await Friendship.findOne({
      _id: friendshipId,
      status: "accepted",
    });

    // Use the same 404 for "doesn't exist" and "not your friendship" so a
    // caller cannot probe other users' friendship IDs.
    if (!friendship) {
      return sendError(res, "Friendship not found", 404);
    }

    const members = [
      friendship.userA.toString(),
      friendship.userB.toString(),
    ];
    if (!members.includes(userId)) {
      return sendError(res, "Friendship not found", 404);
    }

    const otherId = members.find((id) => id !== userId);

    await Friendship.deleteOne({ _id: friendship._id });

    // Drop any invite that was still ringing between these two users.
    cancelInvitesBetween(userId, otherId);

    emitToUser(otherId, "friend-removed", { friendshipId: friendship._id });

    return res.status(200).json({ message: "Friend removed" });
  } catch (err) {
    next(err);
  }
};
