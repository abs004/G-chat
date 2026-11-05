import mongoose from "mongoose";
import Friendship from "../models/Friendship.js";
import User from "../models/User.js";
import Conversation from "../models/Conversation.js";
import { sendSuccess, sendError } from "../utils/response.js";
import { isOnline, emitToUser } from "../sockets/presence.js";
import { cancelInvitesBetween } from "../sockets/friendHandler.js";
import { clearInviteThrottlesBetween } from "../services/inviteThrottle.js";

/**
 * GET /friends
 * Returns the authenticated user's accepted friendships.
 *
 * Each item exposes ONLY:
 *   { friendshipId, nickname, avatarSeed, online, inChat }
 * Never email, userId, ban details, or any other private field.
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
      .select("userA userB")
      .lean();

    if (friendships.length === 0) {
      return sendSuccess(res, { friends: [] });
    }

    const friendshipIdByFriendId = new Map();
    const friendIds = [];

    for (const friendship of friendships) {
      const memberA = friendship.userA.toString();
      const friendId = memberA === userId.toString()
        ? friendship.userB.toString()
        : memberA;

      friendIds.push(friendId);
      friendshipIdByFriendId.set(friendId, friendship._id);
    }

    const users = await User.find({ _id: { $in: friendIds } })
      .select("nickname avatarSeed isBanned banExpiresAt")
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
        online: isOnline(friendId),
        inChat: inChatIds.has(friendId),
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
    // Forget any invite-push throttle/cooldown for the deleted relationship.
    clearInviteThrottlesBetween(userId, otherId);

    emitToUser(otherId, "friend-removed", { friendshipId: friendship._id });

    return res.status(200).json({ message: "Friend removed" });
  } catch (err) {
    next(err);
  }
};
