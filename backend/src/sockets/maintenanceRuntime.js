import env from "../config/env.js";
import { removeUserFromQueue } from "./matchHandler.js";
import { cancelInvitesForUser } from "./friendHandler.js";

let disconnectTimer = null;

const publicPayload = (status) => ({
  enabled: status?.enabled === true,
  message: status?.message || "",
  eta: status?.eta || null,
});

/** Emits the maintenance state to every connected socket (admins included). */
export const broadcastMaintenanceStatus = (io, status) => {
  if (!io) return;
  io.emit("maintenance-updated", publicPayload(status));
};

/**
 * Applies a maintenance change to live sockets.
 *
 * Turning ON:
 *  - broadcasts `maintenance-updated` so clients can switch screens without
 *    refreshing;
 *  - removes every non-admin from the matchmaking queue and cancels their
 *    pending friend-chat invites;
 *  - disconnects non-admin sockets after a short grace period. Their existing
 *    `disconnect` handlers close active 1v1 conversations normally, notify the
 *    partner, and schedule the usual message cleanup. Admin sockets stay.
 *
 * Turning OFF:
 *  - only broadcasts the event; clients reconnect on their next poll/status
 *    change. New non-admin sockets are accepted again immediately.
 */
export const applyMaintenanceChange = (
  io,
  status,
  { graceMs = env.MAINTENANCE_GRACE_MS } = {}
) => {
  if (!io) return;

  broadcastMaintenanceStatus(io, status);

  if (disconnectTimer) {
    clearTimeout(disconnectTimer);
    disconnectTimer = null;
  }

  if (!status?.enabled) return;

  const victims = [];
  for (const [, socket] of io.sockets.sockets) {
    if (socket.isAdmin) continue;

    victims.push(socket);

    try {
      removeUserFromQueue(socket.userId);
    } catch (err) {
      console.error(
        "[Maintenance] Failed to remove user from matchmaking queue:",
        err?.message || err
      );
    }

    try {
      cancelInvitesForUser(socket.userId);
    } catch (err) {
      console.error(
        "[Maintenance] Failed to cancel friend invites:",
        err?.message || err
      );
    }
  }

  if (victims.length === 0) return;

  disconnectTimer = setTimeout(() => {
    disconnectTimer = null;
    for (const socket of victims) {
      if (!socket.connected) continue;
      try {
        // Server-initiated disconnect. The existing per-socket disconnect
        // handlers perform conversation, presence and cleanup work.
        socket.disconnect(true);
      } catch (err) {
        console.error(
          "[Maintenance] Failed to disconnect non-admin socket:",
          err?.message || err
        );
      }
    }
  }, Math.max(0, Number(graceMs) || 0));

  if (typeof disconnectTimer.unref === "function") {
    disconnectTimer.unref();
  }
};
