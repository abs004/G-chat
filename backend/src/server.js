import "dotenv/config";
import http from "http";
import mongoose from "mongoose";
import User from "./models/User.js";
import createApp from "./app.js";
import initSocket from "./sockets/index.js";
import env from "./config/env.js";
import { startPrimeTimeNotifier } from "./jobs/primeTimeNotifier.js";
import { startMessageCleanupJobs } from "./utils/messageCleanup.js";

// ── Startup diagnostic ─────────────────────────────────────────────────────
// Log which required vars are present so Render logs confirm the correct
// server started. Values are never printed.
const REQUIRED_VARS = [
  "MONGO_URI", "JWT_SECRET", "REFRESH_TOKEN_SECRET", "CLIENT_ORIGIN",
  "MESSAGE_ENCRYPTION_KEY", "BREVO_API_KEY", "ADMIN_EMAIL",
  "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_EMAIL",
];
const missing = REQUIRED_VARS.filter((k) => !process.env[k]);
if (missing.length > 0) {
  console.error("[Startup] MISSING env vars:", missing.join(", "));
} else {
  console.log("[Startup] All required env vars present. Entry point: src/server.js");
}

// ── Express app ───────────────────────────────────────────────────────────────
const app = createApp();

// ── HTTP server (shared between Express and Socket.IO) ────────────────────────
const server = http.createServer(app);

// ── Socket.IO ─────────────────────────────────────────────────────────────────
initSocket(server);

// ── MongoDB ───────────────────────────────────────────────────────────────────
mongoose
  .connect(env.MONGO_URI)
  .then(async () => {
    console.log("[DB] MongoDB connected");

    // One-time startup cleanup: remove unverified accounts created before the
    // server's last restart that never got their in-process timer fired.
    try {
      const cutoff = new Date(Date.now() - 5 * 60 * 1000);
      const { deletedCount } = await User.deleteMany({
        isVerified: false,
        createdAt: { $lt: cutoff },
      });
      if (deletedCount > 0) {
        console.log(`[Startup] Cleaned up ${deletedCount} stale unverified account(s)`);
      }
    } catch (err) {
      console.error("[Startup] Cleanup failed:", err.message);
    }

    // Start listening only after the DB connection is ready
    server.listen(env.PORT, () => {
      console.log(`[Server] Listening on port ${env.PORT}`);
    });

    // ── Message cleanup / retention ─────────────────────────────────────────
    // Restore timers lost during a restart and start the 30-day soft-delete
    // purge. Failures must not prevent the API from starting.
    try {
      await startMessageCleanupJobs();
    } catch (err) {
      console.error(
        "[messageCleanup] Failed to start cleanup jobs:",
        err?.message || "unknown error"
      );
    }

    // ── Daily prime-time notification ───────────────────────────────────────
    // Optional config; never crashes the server when vars are absent.
    try {
      await startPrimeTimeNotifier();
    } catch (err) {
      console.error(
        "[PrimeTime] Failed to start scheduler:",
        err?.message || "unknown error"
      );
    }
  })
  .catch((err) => {
    console.error("[DB] Connection failed:", err.message);
    process.exit(1);
  });
