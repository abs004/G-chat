import { gameModules } from "../games/index.js";

/**
 * Registers every socket event exposed by the registered game modules.
 * Handlers are async-safe: rejected promises are logged and the client gets a
 * generic game error instead of an unhandled rejection.
 *
 * @param {import('socket.io').Socket} socket
 * @param {import('socket.io').Server} io
 */
const registerGameHandlers = (socket, io) => {
  for (const game of gameModules) {
    for (const [action, handler] of Object.entries(game.handlers)) {
      socket.on(`${game.prefix}:${action}`, (payload = {}) => {
        Promise.resolve(handler(socket, io, payload)).catch((err) => {
          console.error(
            `[Game:${game.prefix}] ${action} error:`,
            err?.message || "Unknown error"
          );
          socket.emit(`${game.prefix}:error`, {
            message: "Something went wrong. Please try again.",
            code: "GENERIC",
          });
        });
      });
    }

    game.onDisconnect?.(socket, io);
  }
};

export default registerGameHandlers;
