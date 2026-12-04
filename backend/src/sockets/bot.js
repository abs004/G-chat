import botService from "../bot/botService.js";
import { emitToUser } from "./presence.js";
import { isUserWaiting } from "./matchHandler.js";

/**
 * Registers Umesh bot socket handlers.
 *
 * The bot is optional: the client only receives bot:available while waiting in
 * the queue, and must explicitly emit bot:start to begin. All bot events are
 * ignored when BOT_ENABLED is false (or the bot is otherwise unconfigured).
 *
 * @param {import('socket.io').Socket} socket
 */
const registerBotHandlers = (socket) => {
  socket.on("bot:start", () => {
    if (!botService.isEnabled()) return;
    if (!isUserWaiting(socket.userId)) return;

    const result = botService.startSession(socket.userId);
    if (!result.ok) {
      if (result.reason === "limit") {
        emitToUser(socket.userId, "bot:ended", { reason: "limit" });
      }
      return;
    }

    emitToUser(socket.userId, "bot:started", result.started);
  });

  socket.on("bot:send", ({ text } = {}) => {
    if (!botService.isEnabled()) return;

    // Fire-and-forget so one slow model call cannot block this socket.
    // handleUserMessage catches provider failures internally; this catch only
    // protects the event loop from an unexpected bug.
    Promise.resolve(botService.handleUserMessage(socket.userId, text)).catch(
      () => {
        // Never log message text.
        console.error("[Bot] message handler failed");
      }
    );
  });

  socket.on("bot:leave", () => {
    if (!botService.isEnabled()) return;
    botService.handleLeave(socket.userId);
  });
};

export default registerBotHandlers;
