import Conversation from "../models/Conversation.js";
import User from "../models/User.js";
import { scheduleMessageDeletion } from "../utils/messageCleanup.js";
import { sendMatchNotification } from "../controllers/pushController.js";
import { closeRoomGames } from "../games/index.js";
import botService from "../bot/botService.js";
import {
  assertConversationParticipant,
  ConversationAccessError,
} from "../services/conversationAccessService.js";
import {
  logServiceUnavailable,
  socketServiceUnavailablePayload,
} from "../utils/serviceUnavailable.js";

/**
 * In-memory queue of users waiting to be matched.
 * Each entry: { userId: string, socket: Socket }
 */
let waitingQueue = [];

/**
 * Removes every waiting-queue entry belonging to a user and clears any
 * notifyTimer attached to those entries. Exported for the direct-chat invite
 * accept path, where both users must stop waiting before a private chat starts.
 *
 * @param {string} userId
 */
export const removeUserFromQueue = (userId) => {
  const id = userId?.toString();
  if (!id) return;

  waitingQueue = waitingQueue.filter((entry) => {
    if (entry.userId?.toString() !== id) return true;

    if (entry.socket?.notifyTimer) {
      clearTimeout(entry.socket.notifyTimer);
      entry.socket.notifyTimer = null;
    }
    return false;
  });

  // Bot hook: a queued user who is removed (e.g. friend invite accepted) is no
  // longer waiting, so any offer timer or active bot session ends.
  botService.handleQueueCancelled(id);
};

/** Returns true when the user currently has an entry in the matchmaking queue. */
export const isUserWaiting = (userId) => {
  const id = userId?.toString();
  if (!id) return false;
  return waitingQueue.some((entry) => entry.userId?.toString() === id);
};

// Offer timers check this before emitting, so a stale timer can never offer
// the bot to someone who already left the queue.
botService.setQueueChecker(isUserWaiting);

/**
 * Grace-period timers for disconnected users.
 * Keyed by userId → NodeJS.Timeout.
 * If the user reconnects within 10s, the timer is cancelled and the
 * conversation is left intact so both parties can resume.
 */
const disconnectTimers = new Map();

const TWO_MINUTES = 2 * 60 * 1000;

/**
 * Keeps the last 3 recent partners on a socket as { userId, timestamp } objects.
 * Prepends the new entry, deduplicates by userId, caps at 3.
 */
const addRecentPartner = (sock, partnerUserId) => {
  if (!sock.recentPartners) sock.recentPartners = [];
  sock.recentPartners = [
    { userId: partnerUserId, timestamp: Date.now() },
    ...sock.recentPartners.filter((p) => p.userId !== partnerUserId),
  ].slice(0, 3);
};

/**
 * Returns true if the given userId was a partner within the last 2 minutes.
 */
const isHardAvoided = (sock, userId) => {
  const entry = sock.recentPartners?.find((p) => p.userId === userId);
  return entry && Date.now() - entry.timestamp < TWO_MINUTES;
};

/**
 * Returns true if the given userId appears anywhere in the recent partners list.
 */
const isRecentPartner = (sock, userId) =>
  sock.recentPartners?.some((p) => p.userId === userId);

/**
 * Registers match and leave-chat socket event handlers for a connected socket.
 *
 * @param {import('socket.io').Socket} socket
 * @param {import('socket.io').Server} io
 */
const registerMatchHandlers = async (socket, io) => {
  // ── Nickname guard ────────────────────────────────────────────────────────
  // Fetch once on connection. If the user has no nickname yet, reject all
  // match activity immediately so they cannot enter the chat flow.
  // Eligibility checks fail CLOSED: if the lookup itself errors, report a
  // retryable SERVICE_UNAVAILABLE instead of letting the guard throw and
  // leaving the socket unverified.
  let guardUser;
  try {
    guardUser = await User.findById(socket.userId).select("nickname");
  } catch (err) {
    logServiceUnavailable("socket match nickname guard", err, {
      userId: socket.userId,
    });
    socket.emit("error", socketServiceUnavailablePayload());
    return;
  }
  if (!guardUser?.nickname) {
    socket.emit("error", { message: "Please set a nickname before chatting" });
    return;
  }
  socket.nickname = guardUser.nickname;

  // Track recent partners in memory so we can deprioritize rematches
  socket.recentPartners = [];
  // ── match-me ──────────────────────────────────────────────────────────────
  socket.on("match-me", async () => {
    try {
    // Increment epoch to invalidate any pending matches that are awaiting DB saves
    socket.matchEpoch = (socket.matchEpoch || 0) + 1;
    const currentEpoch = socket.matchEpoch;

    const userId = socket.userId;
    console.log(`[PUSH-DBG] match-me received | userId=${userId} socketId=${socket.id} epoch=${currentEpoch}`);

    // ── Cancel any orphaned notify timer from a previous match-me cycle ──────
    // IMPORTANT: this must happen BEFORE the queue removal below.
    // Without it, re-emitting match-me orphans the old timer whose closure
    // sees the user already removed from the queue → stillWaiting is always
    // false → the notification never fires.
    if (socket.notifyTimer) {
      clearTimeout(socket.notifyTimer);
      socket.notifyTimer = null;
      console.log(`[PUSH-DBG] Cancelled orphaned notifyTimer for ${userId}`);
    }

    // Immediately remove self from queue to prevent concurrent pick-ups
    waitingQueue = waitingQueue.filter((u) => u.socket.id !== socket.id);
    // Bot hook: this match-me cycle starts by leaving the queue.
    botService.handleDequeued(userId);

    // If the user reconnects within the grace period, cancel the pending cleanup
    // so the conversation and messages are not wiped.
    if (disconnectTimers.has(userId)) {
      clearTimeout(disconnectTimers.get(userId));
      disconnectTimers.delete(userId);
      console.log(`[Socket] Reconnect within grace period — cancelled cleanup for ${userId}`);
    }

    // If socket is already in a conversation room, do not queue for a new match — just handle as a rejoin
    const activeRooms = [...socket.rooms].filter(r => r !== socket.id);
    if (activeRooms.length > 0) {
      // Socket is already in a room — find the conversation and rejoin
      const roomId = activeRooms[0];
      const roomSockets = await io.in(roomId).fetchSockets();
      if (roomSockets.length > 1) {
        // Partner is still there — emit match-found to rejoin
        const existingConv = await Conversation.findById(roomId);
        if (existingConv?.isActive) {
          const partnerId = existingConv.participants
            .find(p => p.toString() !== userId);
          const partnerUser = await User.findById(partnerId)
            .select("avatarSeed avatarOptions nickname");
          // Bot hook: a real match/rejoin always ends the bot immediately.
          botService.handleMatched(userId);
          return socket.emit("match-found", {
            conversationId: existingConv._id,
            partnerUserId: partnerId,
            partnerAvatarSeed: partnerUser?.avatarSeed || "default",
            partnerAvatarOptions: partnerUser?.avatarOptions || {},
            partnerNickname: partnerUser?.nickname || null
          });
        }
      }
      // Room exists but partner is gone — leave room and continue to normal matching
      socket.leave(roomId);
    }

    // ✅ Step 1: Check for existing active conversation FIRST
    const existingConversation = await Conversation.findOne({
      participants: userId,
      isActive: true,
    });

    // leave-queue / leave-chat / a newer match-me may have bumped the epoch
    // while this handler was awaiting the DB. If so, this attempt is stale.
    if (socket.matchEpoch !== currentEpoch) return;

    if (existingConversation) {
      const roomId = existingConversation._id.toString();
      const roomSockets = await io.in(roomId).fetchSockets();

      if (roomSockets.length > 0) {
        // Partner still in room — rejoin
        const partnerId = existingConversation.participants
          .find(p => p.toString() !== userId);
        const partnerUser = await User.findById(partnerId).select("avatarSeed avatarOptions nickname");
        socket.join(roomId);
        // Bot hook: rejoining an existing real conversation ends the bot.
        botService.handleMatched(userId);
        return socket.emit("match-found", {
          conversationId: existingConversation._id,
          partnerUserId: partnerId,
          partnerAvatarSeed: partnerUser?.avatarSeed || "default",
          partnerAvatarOptions: partnerUser?.avatarOptions || {},
          partnerNickname: partnerUser?.nickname || null,
        });
      } else {
        // Partner gone — mark inactive
        await Conversation.findByIdAndUpdate(existingConversation._id, { isActive: false });
        scheduleMessageDeletion(existingConversation._id);
      }
    }

    // ✅ Step 2: updateMany only runs when no valid conversation to rejoin
    await Conversation.updateMany(
      { participants: userId, isActive: true },
      { isActive: false }
    );

    // Re-check after the second await: another match-me or leave-queue may
    // have superseded this attempt before it could enter the queue.
    if (socket.matchEpoch !== currentEpoch) return;

    // Purge stale entries whose socket has since disconnected.
    waitingQueue = waitingQueue.filter((u) => u.socket.connected);

    if (waitingQueue.length > 0) {
      // Tier 1: prefer someone not in either user's recent partners at all
      const preferred = waitingQueue.find(
        (u) =>
          !isRecentPartner(socket, u.userId) &&
          !isRecentPartner(u.socket, socket.userId)
      );

      // Tier 2: a recent partner, but outside the 2-minute hard-avoid window
      const fallback = !preferred
        ? waitingQueue.find(
          (u) =>
            !isHardAvoided(socket, u.userId) &&
            !isHardAvoided(u.socket, socket.userId)
        )
        : null;

      const partner = preferred ?? fallback;

      // Strict block: if everyone in the queue is within the hard-avoid window,
      // add self to the queue and wait for a new user or the window to expire.
      if (!partner) {
        waitingQueue.push({ userId, socket });
        // Bot hook: the user entered the waiting queue.
        botService.handleEnqueued(userId);
        socket.emit("waiting", { message: "Looking for a match..." });
        console.log(`[PUSH-DBG] User ${userId} entered waiting queue (hard-avoid branch) | queue length=${waitingQueue.length}`);

        // Start a 20-second timer — if the user is still waiting, ping other
        // subscribed users so they come back to the app.
        const notifyTimer = setTimeout(async () => {
          console.log(`[PUSH-DBG] 20 s timer fired for ${userId}`);
          const stillWaiting = waitingQueue.some((u) => u.userId === userId);
          console.log(`[PUSH-DBG] stillWaiting=${stillWaiting} | queue snapshot=[${waitingQueue.map(u => u.userId).join(', ')}]`);
          if (stillWaiting) {
            console.log(`[PUSH-DBG] Calling sendMatchNotification(excludeUserId=${userId})`);
            await sendMatchNotification(userId);
          }
        }, 20000);
        socket.notifyTimer = notifyTimer;
        console.log(`[PUSH-DBG] notifyTimer scheduled (hard-avoid branch) for ${userId}`);
        return;
      }

      waitingQueue.splice(waitingQueue.indexOf(partner), 1);

      // Double-check neither socket is already in an active room
      const socketRooms = [...socket.rooms].filter(r => r !== socket.id);
      const partnerRooms = [...partner.socket.rooms].filter(r => r !== partner.socket.id);

      if (socketRooms.length > 0 || partnerRooms.length > 0) {
        // One of them is already in a conversation — abort this match
        // Put the other back in the queue
        if (socketRooms.length === 0) {
          waitingQueue.unshift(partner); // put partner back at front
          // Bot hook: the partner is queued again after an aborted match.
          botService.handleEnqueued(partner.userId);
        }
        return;
      }

      // Capture the partner's epoch at the moment we pull them from the queue
      const partnerEpoch = partner.socket.matchEpoch;

      const conversation = new Conversation({
        participants: [userId, partner.userId],
      });
      await conversation.save();

      // Ensure we leave any ghost rooms before joining the new one
      for (const room of socket.rooms) {
        if (room !== socket.id) socket.leave(room);
      }

      // If the partner started a new match cycle while we were saving, abort joining them.
      // They have moved on, so we just treat them as instantly disconnected.
      if (partner.socket.matchEpoch !== partnerEpoch) {
        const roomId = conversation._id.toString();
        socket.join(roomId);
        await Conversation.findByIdAndUpdate(conversation._id, { isActive: false });
        // Bot hook: this user is receiving a match-found payload.
        botService.handleMatched(userId);
        socket.emit("match-found", {
          conversationId: conversation._id,
          partnerUserId: partner.userId,
          partnerAvatarSeed: "default",
          partnerAvatarOptions: {},
          partnerNickname: null,
        });
        socket.emit("partner-disconnected");
        return;
      }

      for (const room of partner.socket.rooms) {
        if (room !== partner.socket.id) partner.socket.leave(room);
      }

      const roomId = conversation._id.toString();
      socket.join(roomId);
      partner.socket.join(roomId);

      // Fetch both users' avatarSeed, avatarOptions and nickname to send in the match payload
      const [userA, userB] = await Promise.all([
        User.findById(userId).select("avatarSeed avatarOptions nickname"),
        User.findById(partner.userId).select("avatarSeed avatarOptions nickname"),
      ]);

      // Emit separately so each user receives their own partner's userId and avatar
      // Bot hook: both users have a real match now; end any bot sessions before
      // the existing match-found flow continues unchanged.
      botService.handleMatched(userId);
      socket.emit("match-found", {
        conversationId: conversation._id,
        partnerUserId: partner.userId,
        partnerAvatarSeed: userB?.avatarSeed || "default",
        partnerAvatarOptions: userB?.avatarOptions || {},
        partnerNickname: userB?.nickname || null,
      });

      // Cancel both sockets' pending notify timers — they're now matched
      if (socket.notifyTimer) {
        clearTimeout(socket.notifyTimer);
        socket.notifyTimer = null;
        console.log(`[PUSH-DBG] Cancelled notifyTimer for matched user ${userId}`);
      }
      if (partner.socket.notifyTimer) {
        clearTimeout(partner.socket.notifyTimer);
        partner.socket.notifyTimer = null;
        console.log(`[PUSH-DBG] Cancelled notifyTimer for matched partner ${partner.userId}`);
      }

      // Bot hook: the partner also has a real match now.
      botService.handleMatched(partner.userId);
      partner.socket.emit("match-found", {
        conversationId: conversation._id,
        partnerUserId: userId,
        partnerAvatarSeed: userA?.avatarSeed || "default",
        partnerAvatarOptions: userA?.avatarOptions || {},
        partnerNickname: userA?.nickname || null,
      });
    } else {
      waitingQueue.push({ userId, socket });
      // Bot hook: the user entered the waiting queue.
      botService.handleEnqueued(userId);
      socket.emit("waiting", { message: "Looking for a match..." });
      console.log(`[PUSH-DBG] User ${userId} entered waiting queue (empty-queue branch) | queue length=${waitingQueue.length}`);

      // Start a 10-second timer — if still waiting, send push to other users
      const notifyTimer = setTimeout(async () => {
        console.log(`[PUSH-DBG] 10 s timer fired for ${userId}`);
        const stillWaiting = waitingQueue.some((u) => u.userId === userId);
        console.log(`[PUSH-DBG] stillWaiting=${stillWaiting} | queue snapshot=[${waitingQueue.map(u => u.userId).join(', ')}]`);
        if (stillWaiting) {
          console.log(`[PUSH-DBG] Calling sendMatchNotification(excludeUserId=${userId})`);
          await sendMatchNotification(userId);
        }
      }, 10000);
      socket.notifyTimer = notifyTimer;
      console.log(`[PUSH-DBG] notifyTimer scheduled (empty-queue branch) for ${userId}`);
    }
    } catch (err) {
      // Any database lookup/write failure during matchmaking fails closed with
      // a retryable service error instead of an unhandled rejection.
      logServiceUnavailable("socket match-me", err, { userId: socket.userId });
      socket.emit("error", socketServiceUnavailablePayload());
    }
  });

  // ── leave-chat ────────────────────────────────────────────────────────────
  socket.on("leave-chat", async ({ conversationId } = {}) => {
    try {
    socket.matchEpoch = (socket.matchEpoch || 0) + 1;
    
    if (conversationId) {
      let conversation = null;
      try {
        conversation = await assertConversationParticipant(
          socket.userId,
          conversationId,
          { requireActive: false }
        );
      } catch (err) {
        if (err instanceof ConversationAccessError) {
          console.warn(`[Socket] leave-chat denied for user ${socket.userId}`);
        } else {
          console.error("[Socket] leave-chat error:", err.message);
        }
        // Unauthorized/unknown conversations must not be ended, broadcast to,
        // or scheduled for deletion.
        conversation = null;
      }

      if (conversation) {
        const roomId = conversation._id.toString();

        // In-chat games are ephemeral and must die with the room.
        closeRoomGames(roomId, {
          reason: "partner-left",
          message: "Your partner left",
          excludeUserId: socket.userId,
        });

        const conv = await Conversation.findByIdAndUpdate(
          conversation._id,
          { isActive: false },
          { returnDocument: "after" }
        );
        socket.to(roomId).emit("partner-disconnected");

        // Update recentPartners for both sides before leaving the room
        if (conv) {
          const roomSockets = await io.in(roomId).fetchSockets();
          const partnerSocket = roomSockets.find((s) => s.userId !== socket.userId);
          const partnerIdFromConv = conv.participants
            .find((p) => p.toString() !== socket.userId)?.toString();

          if (partnerIdFromConv) addRecentPartner(socket, partnerIdFromConv);
          if (partnerSocket) addRecentPartner(partnerSocket, socket.userId);
        }

        socket.leave(roomId);
        // Schedule deletion after the grace period so messages are preserved if a report is filed
        scheduleMessageDeletion(roomId);
      }
    }
    // Remove by socket.id (not userId) so a user with two open tabs
    // only loses the tab that actually left, not both queue entries.
    waitingQueue = waitingQueue.filter((u) => u.socket.id !== socket.id);
    // Bot hook: leaving a chat also leaves the queue.
    botService.handleQueueCancelled(socket.userId);

    // Cancel any pending push notification timer for this socket
    if (socket.notifyTimer) {
      clearTimeout(socket.notifyTimer);
      socket.notifyTimer = null;
      console.log(`[PUSH-DBG] Cancelled notifyTimer on leave-chat for ${socket.userId}`);
    }
    } catch (err) {
      logServiceUnavailable("socket leave-chat", err, {
        userId: socket.userId,
      });
      socket.emit("error", socketServiceUnavailablePayload());
    }
  });

  // ── leave-queue ───────────────────────────────────────────────────────────
  // Emitted when the Chat page unmounts while still on the "Finding someone…"
  // screen (browser Back / in-app navigation). Removes only THIS socket's
  // queue entry, exactly like leave-chat does, so another open tab keeps its
  // own entry. It deliberately never touches conversations, rooms, or
  // messages, and is a no-op when this socket is not queued.
  socket.on("leave-queue", () => {
    // Invalidate any match-me that is still awaiting the DB. Without this,
    // a fast leave (or React StrictMode's immediate remount) can let an
    // earlier match-me re-add this socket after we remove it below.
    socket.matchEpoch = (socket.matchEpoch || 0) + 1;

    waitingQueue = waitingQueue.filter((u) => u.socket.id !== socket.id);
    // Bot hook: the Chat page left the waiting screen.
    botService.handleQueueCancelled(socket.userId);

    // Cancel any pending push notification timer for this socket
    if (socket.notifyTimer) {
      clearTimeout(socket.notifyTimer);
      socket.notifyTimer = null;
      console.log(`[PUSH-DBG] Cancelled notifyTimer on leave-queue for ${socket.userId}`);
    }
  });

  // ── disconnect ────────────────────────────────────────────────────────────
  socket.on("disconnect", async () => {
    const userId = socket.userId;
    console.log(`[Socket] User disconnected: ${userId}`);

    // Remove from the waiting queue immediately — no grace period needed here
    // since they haven't matched yet.
    waitingQueue = waitingQueue.filter((u) => u.socket.id !== socket.id);

    // Cancel any pending push notification timer
    if (socket.notifyTimer) {
      clearTimeout(socket.notifyTimer);
      socket.notifyTimer = null;
      console.log(`[PUSH-DBG] Cancelled notifyTimer on disconnect for ${userId}`);
    }

    // If the user has another active socket (e.g. from a fast page reload or strict-mode
    // where the new socket connected before the old socket's disconnect event fired),
    // skip the timer completely so we don't accidentally kill their ongoing session.
    const sockets = await io.fetchSockets();
    const hasActiveSocket = sockets.some((s) => s.userId === userId && s.id !== socket.id);

    if (hasActiveSocket) {
      console.log(`[Socket] User ${userId} has another active socket. Skipping cleanup timer.`);
      return;
    }

    // Defer the active-conversation cleanup by 10s to survive transient network blips.
    const timer = setTimeout(async () => {
      disconnectTimers.delete(userId);
      try {
        const activeConversation = await Conversation.findOneAndUpdate(
          { participants: userId, isActive: true },
          { isActive: false },
          { returnDocument: 'after' }
        );

        if (activeConversation) {
          const roomId = activeConversation._id.toString();

          // Safety net: the game handler already closes on last-socket
          // disconnect, but this keeps games tied to the conversation's
          // existing disconnect lifecycle too.
          closeRoomGames(roomId, {
            reason: "partner-left",
            message: "Your partner left",
            excludeUserId: userId,
          });

          // Notify the partner that the user has truly left
          socket.to(roomId).emit("partner-disconnected");
          console.log(`[Socket] Closed conversation ${roomId} after grace period for ${userId}`);

          // Update recentPartners for both sides
          const partnerIdFromConv = activeConversation.participants
            .find((p) => p.toString() !== userId)?.toString();
          if (partnerIdFromConv) {
            addRecentPartner(socket, partnerIdFromConv);
            // Find the partner's live socket to update their list too
            const allSockets = await io.fetchSockets();
            const partnerSocket = allSockets.find((s) => s.userId === partnerIdFromConv);
            if (partnerSocket) addRecentPartner(partnerSocket, userId);
          }

          // Schedule deletion after the grace period so a report filed during the
          // grace period can still cancel deletion and preserve messages for review.
          scheduleMessageDeletion(activeConversation._id);
        }
      } catch (err) {
        console.error("[Socket] Error during deferred disconnect cleanup:", err.message);
      }
    }, 6000);

    disconnectTimers.set(userId, timer);
  });
};

export default registerMatchHandlers;