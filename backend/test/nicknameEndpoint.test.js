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
 *
 * The external NO THERI API is mocked by intercepting `globalThis.fetch`:
 * requests to the profanity service are answered locally, while requests to the
 * test app itself are passed through to the real fetch. No test depends on the
 * real service being online.
 */

// ── Required environment for importing the controller (no real services used) ─
process.env.NODE_ENV = "test";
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
const SERVICE_UNAVAILABLE_MESSAGE =
  "Nickname validation is temporarily unavailable. Please try again.";

// A nickname that all local layers treat as clean, so the API decides.
const CLEAN_NICKNAME = "Kunjan_99";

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

/**
 * Installs a fetch mock that answers the NO THERI service and delegates every
 * other request (i.e. the test app) to the real fetch.
 *
 * `mode`: "clean" | "dirty" | "error" | "malformed" | "network".
 */
function mockNoTheri(t, mode = "clean") {
  const realFetch = globalThis.fetch;
  return t.mock.method(globalThis, "fetch", async (url, init) => {
    const target = typeof url === "string" ? url : url?.url ?? String(url);
    const isNoTheri = target.includes("abhix.me") || target.includes("/check");

    if (!isNoTheri) return realFetch(url, init);

    if (mode === "network") throw new TypeError("fetch failed");
    if (mode === "malformed") return new Response("<<not json>>", { status: 200 });
    if (mode === "error") return new Response("{}", { status: 500 });

    return new Response(
      JSON.stringify({
        contains_profanity: mode === "dirty",
        profane_words: mode === "dirty" ? ["something"] : [],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
}

async function patchNickname(nickname) {
  const res = await fetch(`${baseUrl}/nickname`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nickname }),
  });
  return { status: res.status, body: await res.json() };
}

describe("PATCH /nickname — local profanity enforcement", () => {
  test("rejects clearly offensive English and does NOT persist", async (t) => {
    const { update } = mockUserModel(t);
    const fetchMock = mockNoTheri(t, "clean");

    const { status, body } = await patchNickname("fuck");

    assert.equal(status, 400);
    assert.equal(body.message, PROFANITY_MESSAGE);
    assert.equal(update.mock.calls.length, 0, "must not write to the DB");
    // A local match short-circuits: only the app request is made, never NO THERI.
    assert.equal(fetchMock.mock.calls.length, 1);
  });

  test("rejects a Manglish term from the custom dictionary and does NOT persist", async (t) => {
    const { update } = mockUserModel(t);
    const fetchMock = mockNoTheri(t, "clean");

    const { status, body } = await patchNickname("thayoli");

    assert.equal(status, 400);
    assert.equal(body.message, PROFANITY_MESSAGE);
    assert.equal(update.mock.calls.length, 0);
    assert.equal(fetchMock.mock.calls.length, 1);
  });

  test("capitalization does not bypass detection", async (t) => {
    const { update } = mockUserModel(t);
    mockNoTheri(t, "clean");

    const { status } = await patchNickname("FuCk");
    assert.equal(status, 400);
    assert.equal(update.mock.calls.length, 0);
  });

  test("rejects a format-invalid nickname and does NOT persist", async (t) => {
    const { update } = mockUserModel(t);
    mockNoTheri(t, "clean");

    const { status } = await patchNickname("bad name");
    assert.equal(status, 400);
    assert.equal(update.mock.calls.length, 0);
  });
});

describe("PATCH /nickname — external NO THERI layer", () => {
  test("rejects when NO THERI reports profanity and does NOT persist", async (t) => {
    const { update } = mockUserModel(t);
    mockNoTheri(t, "dirty");

    const { status, body } = await patchNickname(CLEAN_NICKNAME);
    assert.equal(status, 400);
    assert.equal(body.message, PROFANITY_MESSAGE);
    assert.equal(update.mock.calls.length, 0);
  });

  test("fails CLOSED with 503 when NO THERI cannot be reached (network error)", async (t) => {
    const { update } = mockUserModel(t);
    mockNoTheri(t, "network");

    const { status, body } = await patchNickname(CLEAN_NICKNAME);
    assert.equal(status, 503);
    assert.equal(body.message, SERVICE_UNAVAILABLE_MESSAGE);
    assert.equal(update.mock.calls.length, 0, "must not persist when validation is unavailable");
  });

  test("fails CLOSED with 503 on a non-success HTTP status", async (t) => {
    const { update } = mockUserModel(t);
    mockNoTheri(t, "error");

    const { status, body } = await patchNickname(CLEAN_NICKNAME);
    assert.equal(status, 503);
    assert.equal(body.message, SERVICE_UNAVAILABLE_MESSAGE);
    assert.equal(update.mock.calls.length, 0);
  });

  test("fails CLOSED with 503 on malformed JSON", async (t) => {
    const { update } = mockUserModel(t);
    mockNoTheri(t, "malformed");

    const { status, body } = await patchNickname(CLEAN_NICKNAME);
    assert.equal(status, 503);
    assert.equal(body.message, SERVICE_UNAVAILABLE_MESSAGE);
    assert.equal(update.mock.calls.length, 0);
  });
});

describe("PATCH /nickname — uniqueness and acceptance", () => {
  test("rejects a taken nickname (case-insensitively)", async (t) => {
    const { findOne, update } = mockUserModel(t, { existing: { _id: "someone-else" } });
    mockNoTheri(t, "clean");

    const { status, body } = await patchNickname("ABHI_2004");

    assert.equal(status, 400);
    assert.equal(body.message, "Nickname already taken");
    assert.equal(update.mock.calls.length, 0);
    // Uniqueness is checked against the normalized (lower-cased) form,
    // excluding the current user.
    assert.deepEqual(findOne.mock.calls[0].arguments[0], {
      nicknameNormalized: "abhi_2004",
      _id: { $ne: TEST_USER_ID },
    });
  });

  test("accepts a normal nickname and persists the normalized form", async (t) => {
    const { update } = mockUserModel(t);
    mockNoTheri(t, "clean");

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
    mockNoTheri(t, "clean");

    const { status } = await patchNickname("class");
    assert.equal(status, 200);
    assert.equal(update.mock.calls.length, 1);
  });
});
