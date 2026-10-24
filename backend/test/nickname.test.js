/**
 * nickname.test.js
 * ───────────────────────────────────────────────────────────────────────────
 * Tests for the nicknameNormalized partial unique index.
 *
 * Uses Node's built-in test runner (node --test) and mongodb-memory-server
 * to spin up an in-process MongoDB instance so no live DB is required.
 *
 * INSTALL (one-time):
 *   npm install --save-dev mongodb-memory-server
 *
 * RUN:
 *   npm test
 *   # or specifically:
 *   node --test "test/nickname.test.js"
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

// ── In-process MongoDB ───────────────────────────────────────────────────────
// We import MongoMemoryServer dynamically so that the rest of the test suite
// still runs even if mongodb-memory-server is not installed (it will simply
// skip the tests that require it).

let MongoMemoryServer;
try {
  ({ MongoMemoryServer } = await import("mongodb-memory-server"));
} catch {
  // mongodb-memory-server not available — skip all tests in this file
  console.warn(
    "[nickname.test] mongodb-memory-server not found. " +
    "Run `npm install --save-dev mongodb-memory-server` to enable these tests."
  );
  process.exit(0);
}

// ── Schema (mirrors src/models/User.js) ─────────────────────────────────────
// We define a local copy so the test file has no side-effects on the real DB
// connection and doesn't depend on dotenv / server startup.

const { Schema, model, connection } = mongoose;

const testUserSchema = new Schema(
  {
    email:               { type: String, required: true, unique: true, lowercase: true },
    password:            { type: String, required: true },
    nickname:            { type: String, default: null, maxlength: 20 },
    nicknameNormalized:  { type: String, default: null },
  },
  { timestamps: true }
);

// ── THE INDEX UNDER TEST ─────────────────────────────────────────────────────
testUserSchema.index(
  { nicknameNormalized: 1 },
  {
    unique: true,
    partialFilterExpression: { nicknameNormalized: { $type: "string" } },
    name: "nicknameNormalized_partial_unique",
  }
);

// Use a unique model name to avoid "Cannot overwrite model" errors when the
// test file is re-imported or run multiple times.
const TestUser = model("TestUser", testUserSchema);

// ── Test helpers ─────────────────────────────────────────────────────────────
let counter = 0;
const uniqueEmail = () => `user${++counter}@example.com`;

function makeUser(overrides = {}) {
  return {
    email:    uniqueEmail(),
    password: "hashedpassword",
    ...overrides,
  };
}

// ── Lifecycle ────────────────────────────────────────────────────────────────
let mongod;

before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: "test_nickname" });
  // Ensure indexes are built before tests run
  await TestUser.syncIndexes();
});

after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await TestUser.deleteMany({});
});

// ── Tests ────────────────────────────────────────────────────────────────────

describe("nicknameNormalized partial unique index", () => {

  // ── 1. Multiple users without a nickname ──────────────────────────────────
  it("allows multiple users to register without a nickname", async () => {
    const u1 = await TestUser.create(makeUser({ nickname: null, nicknameNormalized: null }));
    const u2 = await TestUser.create(makeUser({ nickname: null, nicknameNormalized: null }));
    const u3 = await TestUser.create(makeUser({ nickname: null, nicknameNormalized: null }));

    assert.ok(u1._id, "user 1 should be created");
    assert.ok(u2._id, "user 2 should be created");
    assert.ok(u3._id, "user 3 should be created");

    const count = await TestUser.countDocuments({ nicknameNormalized: null });
    assert.equal(count, 3, "all three null-nickname users should exist");
  });

  // ── 2. Two users claiming the same nickname (should fail) ─────────────────
  it("rejects a second user who claims the same normalized nickname", async () => {
    await TestUser.create(
      makeUser({ nickname: "GamerPro", nicknameNormalized: "gamerpro" })
    );

    await assert.rejects(
      () => TestUser.create(makeUser({ nickname: "GamerPro", nicknameNormalized: "gamerpro" })),
      (err) => {
        // MongoDB duplicate key error code
        assert.equal(err.code, 11000, "should throw E11000 duplicate key error");
        return true;
      },
      "second user with same normalized nickname should be rejected"
    );
  });

  // ── 3. Case-insensitive uniqueness ────────────────────────────────────────
  it("treats different casings of the same nickname as a duplicate", async () => {
    await TestUser.create(
      makeUser({ nickname: "Alice", nicknameNormalized: "alice" })
    );

    // "ALICE" normalizes to "alice" — must be rejected
    await assert.rejects(
      () => TestUser.create(makeUser({ nickname: "ALICE", nicknameNormalized: "alice" })),
      (err) => {
        assert.equal(err.code, 11000);
        return true;
      },
      "ALICE should be rejected when alice is already taken"
    );

    // "aLiCe" normalizes to "alice" — must also be rejected
    await assert.rejects(
      () => TestUser.create(makeUser({ nickname: "aLiCe", nicknameNormalized: "alice" })),
      (err) => {
        assert.equal(err.code, 11000);
        return true;
      },
      "aLiCe should be rejected when alice is already taken"
    );
  });

  // ── 4. Users without nicknames alongside users with nicknames ─────────────
  it("allows null-nickname users to coexist with nickname users", async () => {
    const withNickname    = await TestUser.create(
      makeUser({ nickname: "Bob", nicknameNormalized: "bob" })
    );
    const withoutNickname = await TestUser.create(
      makeUser({ nickname: null, nicknameNormalized: null })
    );

    assert.ok(withNickname._id,    "user with nickname should be saved");
    assert.ok(withoutNickname._id, "user without nickname should be saved");
  });

  // ── 5. Distinct nicknames are allowed ─────────────────────────────────────
  it("allows two users to have different (non-null) nicknames", async () => {
    const u1 = await TestUser.create(
      makeUser({ nickname: "Charlie", nicknameNormalized: "charlie" })
    );
    const u2 = await TestUser.create(
      makeUser({ nickname: "Delta",   nicknameNormalized: "delta" })
    );

    assert.ok(u1._id, "Charlie should be saved");
    assert.ok(u2._id, "Delta should be saved");
  });

  // ── 6. Updating a user from no-nickname to a unique nickname ──────────────
  it("allows an existing no-nickname user to claim a unique nickname", async () => {
    const user = await TestUser.create(
      makeUser({ nickname: null, nicknameNormalized: null })
    );

    await TestUser.findByIdAndUpdate(user._id, {
      nickname:           "NewNick",
      nicknameNormalized: "newnick",
    });

    const updated = await TestUser.findById(user._id);
    assert.equal(updated.nickname,           "NewNick", "nickname should be updated");
    assert.equal(updated.nicknameNormalized, "newnick", "normalized should be updated");
  });

  // ── 7. Two previously no-nickname users cannot both claim the same nick ───
  it("prevents two null-nickname users from both claiming the same nickname", async () => {
    const u1 = await TestUser.create(makeUser({ nickname: null, nicknameNormalized: null }));
    const u2 = await TestUser.create(makeUser({ nickname: null, nicknameNormalized: null }));

    // Give u1 the nickname first
    await TestUser.findByIdAndUpdate(u1._id, {
      nickname:           "Clash",
      nicknameNormalized: "clash",
    });

    // u2 trying to take the same nickname must fail
    await assert.rejects(
      () =>
        TestUser.findByIdAndUpdate(
          u2._id,
          { nickname: "Clash", nicknameNormalized: "clash" },
          { runValidators: true }
        ).then(async () => {
          // findByIdAndUpdate won't throw on duplicate key by itself in some
          // Mongoose versions; force a save to trigger the index check.
          const doc = await TestUser.findById(u2._id);
          doc.nickname           = "Clash";
          doc.nicknameNormalized = "clash";
          return doc.save();
        }),
      (err) => {
        assert.equal(err.code, 11000);
        return true;
      },
      "u2 should not be allowed to claim the same nickname as u1"
    );
  });
});
