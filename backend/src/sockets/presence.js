import { getIo } from "./socketRegistry.js";

/**
 * Live presence registry.
 *
 * Map<userId string, Set<socketId>> — one entry per connected user containing
 * every socket they currently have open (multiple tabs/devices). The map only
 * ever holds IDs, so it cannot leak socket objects; lookups resolve the live
 * Socket instances through the io instance registered in socketRegistry.
 *
 * This is the single source of truth for online status and lets REST
 * controllers emit to a user's sockets without importing io directly.
 */
const onlineUsers = new Map();

const keyFor = (userId) => (userId == null ? null : userId.toString());

/** Records a newly connected socket for a user. */
export const addUserSocket = (userId, socketId) => {
  const key = keyFor(userId);
  if (!key || !socketId) return;

  if (!onlineUsers.has(key)) onlineUsers.set(key, new Set());
  onlineUsers.get(key).add(socketId);
};

/** Removes a disconnected socket; drops the user when it was their last one. */
export const removeUserSocket = (userId, socketId) => {
  const key = keyFor(userId);
  if (!key || !socketId) return;

  const socketIds = onlineUsers.get(key);
  if (!socketIds) return;

  socketIds.delete(socketId);
  if (socketIds.size === 0) onlineUsers.delete(key);
};

/** True when the user has at least one connected socket. */
export const isOnline = (userId) => {
  const socketIds = onlineUsers.get(keyFor(userId));
  return !!socketIds && socketIds.size > 0;
};

/** Returns the live connected Socket objects for a user (empty if offline). */
export const getUserSockets = (userId) => {
  const socketIds = onlineUsers.get(keyFor(userId));
  if (!socketIds || socketIds.size === 0) return [];

  let io;
  try {
    io = getIo();
  } catch {
    // io is not initialized yet (e.g. early REST request during boot).
    return [];
  }

  const sockets = [];
  for (const socketId of socketIds) {
    const socket = io.sockets.sockets.get(socketId);
    if (socket?.connected) sockets.push(socket);
  }
  return sockets;
};

/**
 * Emits an event to every socket belonging to a user.
 * @returns {number} number of sockets the event was sent to
 */
export const emitToUser = (userId, event, payload) => {
  let delivered = 0;
  for (const socket of getUserSockets(userId)) {
    socket.emit(event, payload);
    delivered += 1;
  }
  return delivered;
};

/** Number of unique authenticated users currently connected. */
export const getOnlineUserCount = () => onlineUsers.size;

export default {
  addUserSocket,
  removeUserSocket,
  isOnline,
  getUserSockets,
  emitToUser,
  getOnlineUserCount,
};
