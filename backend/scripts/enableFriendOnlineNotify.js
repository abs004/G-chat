/**
 * enableFriendOnlineNotify.js
 * ───────────────────────────────────────────────────────────────────────────
 * One-off migration: turns the per-friendship "friend is online" alerts ON for
 * every existing Friendship.
 *
 * New friendships already default to on (see models/Friendship.js), but
 * documents created before that change still have notifyOnlineA/B set to
 * false. This script flips both sides to true exactly once.
 *
 * IDEMPOTENT
 * ──────────
 * The update filter only matches documents where at least one side is not
 * already true. Running the script again therefore matches zero documents and
 * reports `modified: 0`.
 *
 * SAFETY GUARANTEES
 * ─────────────────
 *  • No documents are deleted, and no other fields are touched.
 *  • It is NOT run automatically on server start; it must be invoked manually.
 *  • The User-level master switch (friendOnlineNotifications) is untouched, so
 *    users who deliberately disabled all friend-online alerts stay silent.
 *
 * USAGE
 * ─────
 *   node scripts/enableFriendOnlineNotify.js
 *
 * Requires MONGO_URI in the environment (reads backend/.env automatically).
 * Point MONGO_URI at the intended database before running, especially in
 * production.
 */

import dotenv from "dotenv";
import { dirname, resolve } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import mongoose from "mongoose";
import Friendship from "../src/models/Friendship.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Sets both per-side notification flags to true on every friendship that is
 * not already fully enabled.
 *
 * Exported so tests can exercise idempotency against an in-memory database.
 *
 * @returns {Promise<{ matched: number, modified: number }>}
 */
export const enableFriendOnlineNotify = async () => {
  const result = await Friendship.updateMany(
    {
      $or: [
        { notifyOnlineA: { $ne: true } },
        { notifyOnlineB: { $ne: true } },
      ],
    },
    {
      $set: {
        notifyOnlineA: true,
        notifyOnlineB: true,
      },
    }
  );

  return {
    matched: result.matchedCount ?? 0,
    modified: result.modifiedCount ?? 0,
  };
};

const main = async () => {
  dotenv.config({ path: resolve(__dirname, "../.env") });

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error("[migration] ✗  MONGO_URI is not set. Aborting.");
    process.exitCode = 1;
    return;
  }

  await mongoose.connect(mongoUri);
  console.log("[migration] ✓  Connected to MongoDB");

  const { matched, modified } = await enableFriendOnlineNotify();

  console.log(
    `[migration] ✓  Friend-online alerts enabled: matched ${matched}, modified ${modified} document(s).`
  );
  if (modified === 0) {
    console.log(
      "[migration]    Nothing to change — every friendship already has alerts on."
    );
  }

  await mongoose.disconnect();
  console.log("[migration] ✓  Migration complete. Connection closed.");
};

const isDirectRun =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch(async (err) => {
    console.error("[migration] ✗  Fatal error:", err.message);
    await mongoose.disconnect().catch(() => {});
    process.exitCode = 1;
  });
}
