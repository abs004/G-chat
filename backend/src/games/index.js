import questionGame from "./questionGame.js";

/**
 * Registry of playable in-chat games. Each module exposes:
 *   - prefix: socket event namespace (e.g. "qgame")
 *   - handlers: { action: (socket, io, payload) => void }
 *   - onDisconnect(socket)
 *   - closeRoom(roomId, options)
 *
 * Socket plumbing lives in sockets/gameHandler.js, so adding a new game does
 * not require new event registration code there.
 */
export const gameModules = [questionGame];

/**
 * Clears every game attached to a room. Used by matchHandler when a chat ends,
 * a user leaves, or the disconnect grace period expires.
 */
export const closeRoomGames = (roomId, options) => {
  for (const game of gameModules) {
    game.closeRoom?.(roomId, options);
  }
};

export default gameModules;
