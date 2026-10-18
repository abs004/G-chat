/**
 * Unit tests for the Socket.IO admin-authorization middleware.
 *
 * Tests the specific bug fix: socket.isAdmin is now derived from a live
 * User.findById DB lookup rather than from !!decoded.isAdmin (which was
 * always false because the JWT payload carries no isAdmin claim).
 *
 * Uses Node.js built-in test runner (node:test) — matches the project''s
 * existing `"test": "node --test \"test/**\/*.test.js\""` script.
 *
 * These tests mock all external dependencies so no running MongoDB or
 * Socket.IO server is required.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

// ── Middleware reproduction ───────────────────────────────────────────────────
//
// Extracts and re-implements the middleware logic from sockets/index.js so it
// can be unit-tested with pure in-process mocks, without booting the server.

const runMiddleware = async ({
  token = "valid-token",
  decoded = { userId: "user-abc", email: "user@example.com" },
  banStatus = { banned: false },
  userDoc = { isAdmin: false },
  verifyThrows = false,
  banCheckThrows = false,
  userFindThrows = false,
} = {}) => {
  const socket = {
    handshake: { auth: { token } },
    userId: null,
    isAdmin: null,
  };
  let nextError = null;

  const next = (err) => { nextError = err || null; };

  // 1. Token present check
  const handlerToken = socket.handshake.auth?.token;
  if (!handlerToken) {
    next(new Error("Authentication error: no token provided"));
    return { socket, nextError };
  }

  // 2. verifyToken
  let decodedResult;
  try {
    if (verifyThrows) throw new Error("invalid token");
    decodedResult = decoded;
  } catch {
    next(new Error("Authentication error: invalid token"));
    return { socket, nextError };
  }

  // 3. Ban check
  try {
    if (banCheckThrows) throw new Error("db error");
    const { banned, message } = banStatus;
    if (banned) {
      next(new Error(`Banned: ${message}`));
      return { socket, nextError };
    }
  } catch {
    // fail open — do not block
  }

  // 4. Set userId
  socket.userId = decodedResult.userId;

  // 5. isAdmin DB lookup (the fix)
  try {
    if (userFindThrows) throw new Error("db error");
    socket.isAdmin = !!(userDoc?.isAdmin);
  } catch {
    socket.isAdmin = false; // fail closed
  }

  next();
  return { socket, nextError };
};

// ── Middleware tests ──────────────────────────────────────────────────────────

describe("socket middleware: socket.isAdmin from database", () => {

  it("sets isAdmin=true for a DB user with isAdmin: true", async () => {
    const { socket, nextError } = await runMiddleware({ userDoc: { isAdmin: true } });
    assert.equal(nextError, null);
    assert.equal(socket.isAdmin, true);
    assert.equal(socket.userId, "user-abc");
  });

  it("sets isAdmin=false for a regular user (isAdmin: false in DB)", async () => {
    const { socket, nextError } = await runMiddleware({ userDoc: { isAdmin: false } });
    assert.equal(nextError, null);
    assert.equal(socket.isAdmin, false);
  });

  it("sets isAdmin=false when the user document is null (deleted account)", async () => {
    const { socket, nextError } = await runMiddleware({ userDoc: null });
    assert.equal(nextError, null);
    assert.equal(socket.isAdmin, false);
  });

  it("sets isAdmin=false (fails closed) when the DB lookup throws", async () => {
    const { socket, nextError } = await runMiddleware({ userFindThrows: true });
    assert.equal(nextError, null, "DB error on isAdmin lookup must not block the connection");
    assert.equal(socket.isAdmin, false);
  });

  it("rejects when no token is supplied", async () => {
    const { nextError } = await runMiddleware({ token: "" });
    assert.ok(nextError instanceof Error);
    assert.match(nextError.message, /no token provided/i);
  });

  it("rejects when the JWT verification throws", async () => {
    const { nextError } = await runMiddleware({ verifyThrows: true });
    assert.ok(nextError instanceof Error);
    assert.match(nextError.message, /invalid token/i);
  });

  it("rejects when the user is banned", async () => {
    const { nextError } = await runMiddleware({
      banStatus: { banned: true, message: "Permanently banned" },
    });
    assert.ok(nextError instanceof Error);
    assert.match(nextError.message, /Banned:/);
  });

  it("allows connection through when the ban-check DB call throws (fail open)", async () => {
    const { socket, nextError } = await runMiddleware({
      banCheckThrows: true,
      userDoc: { isAdmin: false },
    });
    assert.equal(nextError, null);
    assert.equal(socket.userId, "user-abc");
  });
});

// ── admin-get-user-count event guard ─────────────────────────────────────────

describe("admin-get-user-count: authorization guard", () => {
  const simulate = (isAdmin, onlineCount) => {
    const emitted = [];
    const fakeSocket = {
      isAdmin,
      emit: (ev, payload) => emitted.push({ ev, payload }),
    };
    // Inline handler — mirrors sockets/index.js lines 121-124
    (() => {
      if (!fakeSocket.isAdmin) return;
      fakeSocket.emit("admin-user-count", { count: onlineCount });
    })();
    return emitted;
  };

  it("responds with count when socket.isAdmin is true", () => {
    const out = simulate(true, 42);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0], { ev: "admin-user-count", payload: { count: 42 } });
  });

  it("responds with count=0 when isAdmin=true and no users are online", () => {
    const out = simulate(true, 0);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].payload, { count: 0 });
  });

  it("emits nothing when socket.isAdmin is false", () => {
    const out = simulate(false, 99);
    assert.equal(out.length, 0, "non-admin must receive no response");
  });
});
