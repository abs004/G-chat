import { Server } from "socket.io";
import env from "../config/env.js";
import { verifyToken } from "../utils/token.js";
import { registerIo } from "./socketRegistry.js";
import { checkBanStatus } from "../utils/banCheck.js";
import registerMatchHandlers from "./matchHandler.js";
import registerMessageHandlers from "./messageHandler.js";
import registerFriendHandlers from "./friendHandler.js";
import registerGameHandlers from "./gameHandler.js";
import {
  addUserSocket,
  removeUserSocket,
  getOnlineUserCount,
  isOnline,
} from "./presence.js";
import User from "../models/User.js";
import {
  handleUserConnected,
  handleUserDisconnected,
} from "../services/onlineNotifier.js";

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

    try {
      const { banned, message } = await checkBanStatus(decoded.userId);
      if (banned) return next(new Error(`Banned: ${message}`));
    } catch {
      // DB unreachable — fail open, do not block socket
    }

    socket.userId = decoded.userId;

    // Determine admin status from the database — the authoritative source.
    // The JWT payload only contains { userId, email } and carries no role
    // claim, so !!decoded.isAdmin is always false. This mirrors the pattern
    // used by the requireAdmin HTTP middleware which calls User.findById as well.
    // We select only the isAdmin field to keep the query lightweight.
    try {
      const userDoc = await User.findById(decoded.userId).select("isAdmin");
      socket.isAdmin = !!(userDoc?.isAdmin);
    } catch {
      // DB unreachable — default to non-admin so we fail closed on privilege.
      socket.isAdmin = false;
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

    // TEMPORARY DEBUG (remove before committing).
    console.log(
      `[OnlineNotify][DEBUG] socket connected | user=${socket.userId} socket=${socket.id} wasOnline=${wasOnline}`
    );

    // A first socket after a long absence may notify opted-in friends. The
    // helper owns all grace/cooldown state; failures never affect the socket.
    if (!wasOnline) {
      handleUserConnected(socket.userId).catch(() => {});
    } else {
      console.log(
        `[OnlineNotify][DEBUG] SKIP: notifier not called because user already had another socket | user=${socket.userId}`
      );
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

    // Register event groups — each handler file is responsible for its own events.
    // Friend handlers are registered after the match handlers, which own the
    // connection-time nickname guard (socket.nickname). Because that guard is
    // async, friendHandler re-checks the nickname per event as well.
    registerMatchHandlers(socket, io);
    registerMessageHandlers(socket, io);
    registerFriendHandlers(socket, io);
    registerGameHandlers(socket, io);

    socket.on("disconnect", () => {
      // ── Remove this socket from the presence tracker ────────────────────
      // The user disappears from presence only when their last socket drops.
      removeUserSocket(socket.userId, socket.id);

      // TEMPORARY DEBUG (remove before committing).
      const stillOnline = isOnline(socket.userId);
      console.log(
        `[OnlineNotify][DEBUG] socket disconnected | user=${socket.userId} socket=${socket.id} stillOnline=${stillOnline}`
      );

      // Start the offline grace period only after the final socket is gone.
      if (!stillOnline) {
        handleUserDisconnected(socket.userId);
      } else {
        console.log(
          `[OnlineNotify][DEBUG] SKIP: offline tracking not started because another socket is still connected | user=${socket.userId}`
        );
      }

      // Broadcast the updated counts to admins and all users.
      broadcastCountToAdmins();
      broadcastCountToAll();
    });
  });

  return io;
};

export default initSocket;
