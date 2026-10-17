import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";

/**
 * Endpoint-level tests for PATCH /nickname.
 *
 * These exercise the real HTTP handler (`handleUpdateNickname`) through a real
 * Express app. The `User` Mongoose model is mocked so no database is required —
 * this lets us assert that a rejected nickname is NEVER persisted.
 *
 * The auth middleware is stubbed here to isolate the nickname handler; the real
 * middleware is unchanged and continues to protect the route in production.
 */

// ── Required environment for importing the controller (no real services used) ─
process.env.MONGO_URI = "mongodb://127.0.0.1:27017/gchat_test";
process.env.JWT_SECRET = "test-jwt-secret";
process.env.REFRESH_TOKEN_SECRET = "test-refresh-secret";
process.env.CLIENT_ORIGIN = "http://localhost:5173";
process.env.MESSAGE_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";
process.env.BREVO_API_KEY = "test-brevo-key";
process.env.ADMIN_EMAIL = "admin@example.com";
process.env.EMAIL_FROM = "noreply@example.com";
process.env.APP_URL = "http://localhost:5173";

const express = (await import("express")).default;
const { handleUpdateNickname } = await import("../src/controllers/authController.js");
const { default: User } = await import("../src/models/User.js");

const TEST_USER_ID = "507f1f77bcf86cd799439011";
const PROFANITY_MESSAGE = "Nickname contains inappropriate language.";

let server;
let baseUrl;

before(async () => {
  const app = express();
  app.use(express.json());
  app.patch(
    "/nickname",
    (req, _res, next) => {
      req.user = { userId: TEST_USER_ID };
      next();
    },
    handleUpdateNickname
  );
  // Mirror the global error handler so unexpected throws become 500s.
  app.use((err, _req, res, _next) => {
    res.status(500).json({ message: "Internal server error" });
  });

  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

/** Mocks the User model static methods used by the handler. */
function mockUserModel(t, { existing = null } = {}) {
  const findOne = t.mock.method(User, "findOne", async () => existing);
  const update = t.mock.method(User, "findByIdAndUpdate", async () => ({}));
  return { findOne, update };
}

async function patchNickname(nickname) {
  const res = await fetch(`${baseUrl}/nickname`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nickname }),
  });
  return { status: res.status, body: await res.json() };
}

describe("PATCH /nickname — enforcement", () => {
  test("rejects clearly offensive English and does NOT persist", async (t) => {
    const { update } = mockUserModel(t);
    const { status, body } = await patchNickname("fuck");
    assert.equal(status, 400);
    assert.equal(body.message, PROFANITY_MESSAGE);
    assert.equal(update.mock.calls.length, 0, "must not write to the DB");
  });

  test("rejects a Manglish term from the custom dictionary and does NOT persist", async (t) => {
    const { update } = mockUserModel(t);
    const { status, body } = await patchNickname("thayoli");
    assert.equal(status, 400);
    assert.equal(body.message, PROFANITY_MESSAGE);
    assert.equal(update.mock.calls.length, 0);
  });

  test("capitalization does not bypass detection", async (t) => {
    const { update } = mockUserModel(t);
    const { status } = await patchNickname("FuCk");
    assert.equal(status, 400);
    assert.equal(update.mock.calls.length, 0);
  });

  test("rejects a format-invalid nickname and does NOT persist", async (t) => {
    const { update } = mockUserModel(t);
    const { status } = await patchNickname("bad name");
    assert.equal(status, 400);
    assert.equal(update.mock.calls.length, 0);
  });

  test("rejects a taken nickname", async (t) => {
    const { update } = mockUserModel(t, { existing: { _id: "someone-else" } });
    const { status, body } = await patchNickname("Abhi_2004");
    assert.equal(status, 400);
    assert.equal(body.message, "Nickname already taken");
    assert.equal(update.mock.calls.length, 0);
  });
});

describe("PATCH /nickname — acceptance", () => {
  test("accepts a normal nickname and persists normalized form", async (t) => {
    const { update } = mockUserModel(t);
    const { status, body } = await patchNickname("Abhi_2004");
    assert.equal(status, 200);
    assert.equal(body.message, "Nickname updated");
    assert.equal(body.nickname, "Abhi_2004");
    assert.equal(update.mock.calls.length, 1);
    assert.deepEqual(update.mock.calls[0].arguments[1], {
      nickname: "Abhi_2004",
      nicknameNormalized: "abhi_2004",
    });
  });

  test("does NOT reject an innocent word containing a prohibited substring", async (t) => {
    const { update } = mockUserModel(t);
    const { status } = await patchNickname("class");
    assert.equal(status, 200);
    assert.equal(update.mock.calls.length, 1);
  });
});
