import { THREAD_ROOM } from "../sockets/threadHandler.js";

export const THREAD_FRIEND_REQUEST_RECEIVED = "thread-friend-request-received";
export const THREAD_FRIEND_REQUEST_CLOSED = "thread-friend-request-closed";

/**
 * Returns the given user's sockets that are currently joined to the public
 * Campus Thread room. Everyone else must not receive a live popup.
 */
const threadSocketsForUser = async (io, userId) => {
  if (!io || typeof io.in !== "function" || !userId) return [];

  try {
    const sockets = await io.in(THREAD_ROOM).fetchSockets();
    return sockets.filter(
      (socket) => socket.userId && String(socket.userId) === String(userId)
    );
  } catch {
    // Room lookup is best-effort; the Friends tab remains the fallback.
    return [];
  }
};

/**
 * Sends a live thread-request popup to the recipient's thread sockets only.
 * The payload deliberately contains no user ids, account identifiers or
 * message preview.
 */
export const emitThreadFriendRequestReceived = async (
  io,
  recipientId,
  payload
) => {
  const sockets = await threadSocketsForUser(io, recipientId);
  for (const socket of sockets) {
    socket.emit(THREAD_FRIEND_REQUEST_RECEIVED, payload);
  }
  return sockets.length;
};

/**
 * Closes the popup on every thread socket the recipient currently has open.
 * Safe to call even when no popup was shown.
 */
export const emitThreadFriendRequestClosed = async (
  io,
  recipientId,
  friendshipId
) => {
  const sockets = await threadSocketsForUser(io, recipientId);
  for (const socket of sockets) {
    socket.emit(THREAD_FRIEND_REQUEST_CLOSED, {
      friendshipId: String(friendshipId),
    });
  }
  return sockets.length;
};
