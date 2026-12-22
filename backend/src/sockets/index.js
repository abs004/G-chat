import { Server } from "socket.io";
import env from "../config/env.js";
import { verifyToken } from "../utils/token.js";
import { registerIo } from "./socketRegistry.js";
import { checkBanStatus } from "../utils/banCheck.js";
import registerMatchHandlers from "./matchHandler.js";
import registerMessageHandlers from "./messageHandler.js";
import registerFriendHandlers from "./friendHandler.js";
import registerGameHandlers from "./gameHandler.js";
import registerThreadHandlers, {
  handleThreadSocketDisconnect,
} from "./threadHandler.js";
import registerBotHandlers from "./bot.js";
import botService from "../bot/botService.js";
import {
  addUserSocket,
  removeUserSocket,
  getOnlineUserCount,
  isOnline,
} from "./presence.js";
import User from "../models/User.js";
import { getMaintenanceStatus } from "../services/maintenanceService.js";
import {
  handleUserConnected,
  handleUserDisconnected,
} from "../services/onlineNotifier.js";
import {
  logServiceUnavailable,
  socketServiceUnavailablePayload,
} from "../utils/serviceUnavailable.js";

/**
 * Initializes Socket.IO on the given HTTP server.
 * - Attaches authentication middleware so unauthenticated connections are rejected
 * - Registers all event handlers on each connection
 *
 * @param {import('http').Server} httpServer
 * @returns {import('socket.io').Server} the configured io instance
 */
const initSocket = (httpServer) => {
  const io = new Server(httpServer, {
    cors: {
      origin: env.CLIENT_ORIGIN,
      methods: ["GET", "POST"],
    },
  });

  // Make io accessible to controllers/services without circular imports
  registerIo(io);

  /**
   * Presence is tracked centrally in ./presence.js so REST controllers and
   * socket handlers share one Map<userId, Set<socketId>>.
   * A user is considered "online" as long as they have ≥1 socket entry.
   */
  const getUniqueOnlineCount = getOnlineUserCount;

  /**
   * Emits the current unique online-user count to every socket flagged as an
   * admin. Called after every connect/disconnect so the Admin Dashboard always
   * shows a live, accurate number without exposing the count to regular users.
   */
  const broadcastCountToAdmins = () => {
    const count = getUniqueOnlineCount();
    for (const [, sock] of io.sockets.sockets) {
      if (sock.isAdmin) {
        sock.emit("admin-user-count", { count });
      }
    }
  };

  /**
   * Emits the public online count to every connected authenticated socket.
   * Only the numeric count is sent — no user IDs, emails, or socket IDs.
   * Called on every connect/disconnect so every client stays in sync.
   */
  const broadcastCountToAll = () => {
    const count = getUniqueOnlineCount();
    io.emit("public-user-count", { count });
  };

  // Socket authentication middleware — verify JWT then check live ban status
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) {
      return next(new Error("Authentication error: no token provided"));
    }

    let decoded;
    try {
      decoded = verifyToken(token);
    } catch {
      return next(new Error("Authentication error: invalid token"));
    }

    // Run the ban check, the admin lookup and the maintenance read together so
    // socket setup needs one parallel round trip instead of sequential ones.
    // They are independent.
    const [banResult, userResult, maintenanceResult] = await Promise.allSettled([
      checkBanStatus(decoded.userId),
      // Wrap the lookup so even a synchronous throw becomes a rejection that
      // allSettled can classify (and the middleware always calls next).
      Promise.resolve().then(() =>
        User.findById(decoded.userId).select("isAdmin").lean()
      ),
      getMaintenanceStatus(),
    ]);

    // Ban checks must fail CLOSED: if the ban lookup itself fails, refuse the
    // connection with a retryable SERVICE_UNAVAILABLE code instead of letting
    // an unverified session in.
    if (banResult.status === "rejected") {
      logServiceUnavailable("socket connect ban check", banResult.reason, {
        userId: decoded.userId,
      });
      const err = new Error("service unavailable");
      err.data = socketServiceUnavailablePayload();
      return next(err);
    }
    if (banResult.status === "fulfilled" && banResult.value.banned) {
      return next(new Error(`Banned: ${banResult.value.message}`));
    }

    socket.userId = decoded.userId;

    // Determine admin status from the database — the authoritative source.
    // The JWT payload only contains { userId, email } and carries no role
    // claim, so !!decoded.isAdmin is always false. This mirrors the pattern
    // used by the requireAdmin HTTP middleware which calls User.findById as well.
    // On DB failure we default to non-admin so we fail closed on privilege.
    const adminLookupFailed = userResult.status === "rejected";
    if (adminLookupFailed) {
      logServiceUnavailable("socket connect admin lookup", userResult.reason, {
        userId: decoded.userId,
      });
    }
    socket.isAdmin =
      !adminLookupFailed &&
      userResult.status === "fulfilled" &&
      !!(userResult.value?.isAdmin);

    // While maintenance is on, only admins may open a socket. The maintenance
    // settings read itself stays fail-open (getMaintenanceStatus already
    // handles errors), so an unreadable status is treated as maintenance off.
    // If the admin lookup failed while maintenance is ON, the documented
    // exception applies: treat the caller as a non-admin and deny/block with
    // MAINTENANCE rather than letting them through.
    const maintenance =
      maintenanceResult.status === "fulfilled" ? maintenanceResult.value : null;
    if (maintenance?.enabled && !socket.isAdmin) {
      const err = new Error("maintenance: the app is temporarily unavailable");
      err.data = {
        code: "MAINTENANCE",
        message:
          maintenance.message ||
          "The app is temporarily unavailable for scheduled maintenance.",
        eta: maintenance.eta || null,
      };
      return next(err);
    }

    // Maintenance is off (or the maintenance read failed open), so an admin
    // lookup failure means the service is not able to verify roles: fail closed
    // with a retryable error.
    if (adminLookupFailed) {
      const err = new Error("service unavailable");
      err.data = socketServiceUnavailablePayload();
      return next(err);
    }

    next();
  });

  io.on("connection", (socket) => {
    console.log(`[Socket] User connected: ${socket.userId}`);

    // ── Track online presence ─────────────────────────────────────────────
    // Central presence registry (Map<userId, Set<socketId>>). Multiple tabs
    // are counted as a single online user.
    const wasOnline = isOnline(socket.userId);
    addUserSocket(socket.userId, socket.id);

    // A first socket after a genuine absence may notify opted-in friends. The
    // helper owns all grace/cooldown state; failures never affect the socket.
    // Deliberately not awaited: the push send must stay off the connect
    // handler's critical path.
    if (!wasOnline) {
      handleUserConnected(socket.userId).catch((err) => {
        console.error(
          `[OnlineNotify] connect notification failed for user ${socket.userId}:`,
          err?.message || err
        );
      });
    }

    // Broadcast the updated count to all currently connected admin sockets.
    broadcastCountToAdmins();

    // Broadcast the public count to every connected socket so that all
    // authenticated users see the updated count in real time.
    broadcastCountToAll();

    // If this socket belongs to an admin, also send the admin count directly
    // to it right now so the dashboard populates immediately on connect.
    if (socket.isAdmin) {
      socket.emit("admin-user-count", { count: getUniqueOnlineCount() });
    }

    // Send the public count directly to this socket immediately on connect
    // so the landing-page indicator populates without waiting for the next
    // connect/disconnect broadcast.
    socket.emit("public-user-count", { count: getUniqueOnlineCount() });

    // ── Admin on-demand count request ────────────────────────────────────
    // Allows the dashboard to pull the current count after it has registered
    // its listener, closing the race where the automatic emit on connect
    // fires before the component's listener is attached.
    // Authorization is enforced via the server-verified socket.isAdmin flag;
    // a client cannot spoof this because it is set from the decoded JWT in
    // the middleware above, not from any client-supplied payload.
    socket.on("admin-get-user-count", () => {
      if (!socket.isAdmin) return; // silently drop non-admin requests
      socket.emit("admin-user-count", { count: getUniqueOnlineCount() });
    });

    // ── Public on-demand count request ───────────────────────────────────
    // Any authenticated socket may request the current public count.
    // This closes the same listener-registration race for the landing page:
    // register listener first, then emit this event to get the count.
    socket.on("public-get-user-count", () => {
      socket.emit("public-user-count", { count: getUniqueOnlineCount() });
    });

    // ── Maintenance event guard ────────────────────────────────────────────
    // New non-admin connections are already refused while maintenance is on.
    // This second layer drops any event that arrives during the short grace
    // period before non-admin sockets are disconnected. Admin events pass.
    socket.use(([event, ...args], next) => {
      if (socket.isAdmin) return next();

      getMaintenanceStatus()
        .then((status) => {
          if (!status.enabled) return next();

          // Ack-aware handlers get a maintenance result instead of silence.
          const ack = args.length > 0 && typeof args[args.length - 1] === "function"
            ? args[args.length - 1]
            : null;
          if (ack) {
            try {
              ack({
                success: false,
                code: "MAINTENANCE",
                message:
                  status.message ||
                  "The app is temporarily unavailable for scheduled maintenance.",
                eta: status.eta || null,
              });
            } catch {
              // Ack failures must not crash the socket.
            }
          }

          socket.emit("maintenance-updated", {
            enabled: true,
            message: status.message || "",
            eta: status.eta || null,
          });
          // Deliberately do not call next(): the event is dropped.
        })
        // Maintenance settings-read exception: getMaintenanceStatus itself
        // already fails open, so an unexpected rejection here stays fail-open.
        .catch(() => next());
    });

    // Register event groups — each handler file is responsible for its own events.
    // Friend handlers are registered after the match handlers, which own the
    // connection-time nickname guard (socket.nickname). Because that guard is
    // async, friendHandler re-checks the nickname per event as well.
    Promise.resolve(registerMatchHandlers(socket, io)).catch((err) => {
      // The nickname guard itself catches lookup errors; this is a defensive
      // safety net so a rejected registration never becomes an unhandled
      // rejection or silently leaves the socket without match handlers.
      logServiceUnavailable("socket match handler setup", err, {
        userId: socket.userId,
      });
      socket.emit("error", socketServiceUnavailablePayload());
    });
    registerMessageHandlers(socket, io);
    registerFriendHandlers(socket, io);
    registerGameHandlers(socket, io);
    // Campus Thread is a separate public room. Its handlers never call the
    // bot service, so Umesh can never read from or post to the thread.
    registerThreadHandlers(socket, io);
    registerBotHandlers(socket, io);

    socket.on("disconnect", () => {
      // Campus Thread room lifecycle: an abrupt disconnect while viewing the
      // thread advances the read marker and clears the live unread marker.
      handleThreadSocketDisconnect(socket).catch(() => {});

      // ── Remove this socket from the presence tracker ────────────────────
      // The user disappears from presence only when their last socket drops.
      removeUserSocket(socket.userId, socket.id);

      const stillOnline = isOnline(socket.userId);

      // Start the offline grace period only after the final socket is gone.
      if (!stillOnline) {
        handleUserDisconnected(socket.userId);
        // Bot hook: with no sockets left, clear any offer timer and end the
        // in-memory bot session. The bot never enters presence, so this has no
        // effect on the online count.
        botService.handleAllSocketsDisconnected(socket.userId);
      }

      // Broadcast the updated counts to admins and all users.
      broadcastCountToAdmins();
      broadcastCountToAll();
    });
  });

  return io;
};

export default initSocket;
