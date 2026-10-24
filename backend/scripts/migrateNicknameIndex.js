/**
 * migrateNicknameIndex.js
 * ───────────────────────────────────────────────────────────────────────────
 * One-off production migration: replaces the broken `nicknameNormalized_1`
 * unique index (sparse: true) with a correct partial unique index that only
 * applies to documents where nicknameNormalized is a *string*.
 *
 * WHY THIS IS NEEDED
 * ──────────────────
 * The old index used `sparse: true`, which only excludes documents where the
 * field is completely absent. Because `nicknameNormalized` has `default: null`,
 * every new document stores the field explicitly as null. A sparse index sees
 * that value and enforces uniqueness across all those nulls → E11000.
 *
 * The correct approach is `partialFilterExpression: { nicknameNormalized: { $type: "string" } }`,
 * which makes MongoDB ignore any document where the value is NOT a string
 * (i.e. null, undefined, missing) for the purpose of index enforcement.
 *
 * SAFETY GUARANTEES
 * ─────────────────
 *  • The users collection is never dropped or truncated.
 *  • Only the specific `nicknameNormalized_1` index is removed.
 *  • Before creating the new index, the script checks for existing duplicate
 *    non-null normalized nicknames and reports them for manual resolution.
 *  • If conflicts are found, the new index is NOT created and the script
 *    exits non-zero so CI/CD pipelines catch the problem.
 *  • The script is idempotent: if the new index already exists it skips creation.
 *
 * USAGE
 * ─────
 *   node scripts/migrateNicknameIndex.js
 *
 * Requires MONGO_URI in the environment (reads .env automatically).
 */

import dotenv from "dotenv";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";

// ── Load .env from the backend root ─────────────────────────────────────────
const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, "../.env") });

const MONGO_URI = process.env.MONGO_URI;
if (!MONGO_URI) {
  console.error("[migration] ✗  MONGO_URI is not set. Aborting.");
  process.exit(1);
}

// ── Index name constants ─────────────────────────────────────────────────────
const OLD_INDEX_NAME = "nicknameNormalized_1";           // the broken sparse index
const NEW_INDEX_NAME = "nicknameNormalized_partial_unique"; // the correct partial index

async function run() {
  await mongoose.connect(MONGO_URI);
  console.log("[migration] ✓  Connected to MongoDB");

  const db  = mongoose.connection.db;
  const col = db.collection("users");

  // ── Step 1: inspect existing indexes ─────────────────────────────────────
  const existingIndexes = await col.indexes();
  const indexNames      = existingIndexes.map((i) => i.name);

  console.log("[migration]    Existing indexes:", indexNames.join(", ") || "(none)");

  const hasOldIndex = indexNames.includes(OLD_INDEX_NAME);
  const hasNewIndex = indexNames.includes(NEW_INDEX_NAME);

  if (hasNewIndex) {
    console.log(`[migration] ✓  New index '${NEW_INDEX_NAME}' already exists. Nothing to do.`);
    await mongoose.disconnect();
    return;
  }

  // ── Step 2: check for duplicate non-null normalised nicknames ────────────
  console.log("[migration]    Checking for duplicate non-null nicknameNormalized values…");

  const duplicates = await col
    .aggregate([
      { $match: { nicknameNormalized: { $type: "string" } } },
      { $group: { _id: "$nicknameNormalized", count: { $sum: 1 }, ids: { $push: "$_id" } } },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray();

  if (duplicates.length > 0) {
    console.error("[migration] ✗  Found duplicate normalised nicknames that must be resolved manually:");
    for (const dup of duplicates) {
      console.error(
        `   nicknameNormalized="${dup._id}" appears ${dup.count} times — user IDs: ${dup.ids.join(", ")}`
      );
    }
    console.error(
      "[migration]    Please resolve these conflicts (rename or clear duplicate nicknames) before re-running."
    );
    await mongoose.disconnect();
    process.exit(2);
  }

  console.log("[migration] ✓  No duplicate normalized nicknames found. Safe to proceed.");

  // ── Step 3: drop the old broken index (if present) ───────────────────────
  if (hasOldIndex) {
    console.log(`[migration]    Dropping old index '${OLD_INDEX_NAME}'…`);
    await col.dropIndex(OLD_INDEX_NAME);
    console.log(`[migration] ✓  Dropped '${OLD_INDEX_NAME}'.`);
  } else {
    console.log(`[migration]    Old index '${OLD_INDEX_NAME}' not found — skipping drop.`);
  }

  // ── Step 4: create the correct partial unique index ──────────────────────
  console.log(`[migration]    Creating new partial unique index '${NEW_INDEX_NAME}'…`);
  await col.createIndex(
    { nicknameNormalized: 1 },
    {
      unique: true,
      partialFilterExpression: { nicknameNormalized: { $type: "string" } },
      name: NEW_INDEX_NAME,
    }
  );
  console.log(`[migration] ✓  Created '${NEW_INDEX_NAME}'.`);

  // ── Done ─────────────────────────────────────────────────────────────────
  await mongoose.disconnect();
  console.log("[migration] ✓  Migration complete. Connection closed.");
}

run().catch(async (err) => {
  console.error("[migration] ✗  Fatal error:", err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
