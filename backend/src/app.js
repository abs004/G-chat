import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import env from "./config/env.js";
import authRoutes from "./routes/auth.js";
import messageRoutes from "./routes/messages.js";
import profileRoutes from "./routes/profile.js";
import adminRoutes from "./routes/admin.js";
import pushRoutes from "./routes/push.js";
import friendRoutes from "./routes/friends.js";
import gifRoutes from "./routes/gifs.js";
import maintenanceRoutes from "./routes/maintenance.js";
import errorHandler from "./middleware/errorHandler.js";

/**
 * Creates and configures the Express application.
 * Keeping this separate from server startup allows the app
 * to be imported and tested independently.
 */
const createApp = () => {
  const app = express();
  app.set("trust proxy", 1);
  // ── Middleware ────────────────────────────────────────────────────────────
  // A push subscription body is at most a 2 KB endpoint plus two small keys;
  // cap it before the global JSON parser so oversized payloads are rejected
  // early with a generic JSON error (never echoing the submitted endpoint).
  app.use(
    "/push/subscribe",
    express.json({ limit: "4kb" }),
    (err, _req, res, next) => {
      if (err?.type === "entity.too.large") {
        return res.status(413).json({ message: "Request body too large" });
      }
      if (err?.status === 400 || err?.type === "entity.parse.failed") {
        return res.status(400).json({ message: "Invalid push subscription" });
      }
      return next(err);
    }
  );
  app.use(express.json());
  app.use(cookieParser());
  app.use(
    cors({
      origin: env.CLIENT_ORIGIN,
      credentials: true,               // allow cookies on cross-origin requests
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    })
  );

  // ── Health check ──────────────────────────────────────────────────────────
  app.get("/", (_req, res) => {
    res.json({ success: true, message: "ChatApp API is running" });
  });

  // ── Routes ────────────────────────────────────────────────────────────────
  // Public maintenance status is deliberately mounted before the guarded
  // application routes.
  app.use("/api", maintenanceRoutes);
  app.use("/", authRoutes);
  app.use("/messages", messageRoutes);
  app.use("/profile", profileRoutes);
  app.use("/admin", adminRoutes);
  app.use("/push", pushRoutes);
  app.use("/friends", friendRoutes);
  app.use("/api/gifs", gifRoutes);

  // ── 404 handler ───────────────────────────────────────────────────────────
  app.use((_req, res) => {
    res.status(404).json({ success: false, message: "Route not found" });
  });

  // ── Global error handler (must be last) ───────────────────────────────────
  app.use(errorHandler);

  return app;
};

export default createApp;
