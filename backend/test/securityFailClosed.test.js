/**
 * Security regression tests for fail-closed authorization/eligibility lookups.
 *
 * Policy:
 *   - ban / account-status / admin-role / nickname / thread-access checks must
 *     fail CLOSED when the database lookup itself fails;
 *   - REST returns a generic 503 (code SERVICE_UNAVAILABLE, Retry-After, no
 *     database details);
 *   - sockets use the retryable SERVICE_UNAVAILABLE code;
 *   - invalid/expired tokens still return exactly 401;
 *   - the maintenance settings read (getMaintenanceStatus) stays fail-open.
 *
 * These tests deliberately simulate database failures by stubbing the model
 * methods used by the production code. They are expected to fail before the
 * fail-closed fix and pass afterwards.
 */
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import mongoose from "mongoose";
import { io as ioClient } from "socket.io-client";

import { startTestServer, requestJson } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";
const REFRESH_SECRET = "test-refresh-secret";
const PASSWORD = "Password123!";
const SERVICE_UNAVAILABLE = "SERVICE_UNAVAILABLE";

let ctx;
let io;
let User;
let Conversation;
let Friendship;
let AppSettings;
let maintenance;
let registerMatchHandlers;

let seq = 0;
const openSockets = [];

const makeToken = (user) =>
  jwt.sign({ userId: user._id.toString(), email: user.email }, JWT_SECRET, {
    expiresIn: "15m",
  });

const makeRefreshToken = (user) =>
  jwt.sign({ userId: user._id.toString() }, REFRESH_SECRET, {
    expiresIn: "7d",
  });

const createUser = async ({ admin = false, nickname, banned = false } = {}) => {
  seq += 1;
  const nick = nickname ?? `sec${seq}`;
  const user = await ctx.User.create({
    email: `security-${seq}@gecskp.ac.in`,
    password: await bcrypt.hash(PASSWORD, 4),
    isVerified: true,
    isAdmin: admin,
    isBanned: banned,
    banExpiresAt: banned ? null : undefined,
    banReason: banned ? "security test ban" : undefined,
    nickname: nick,
    nicknameNormalized: nick.toLowerCase(),
    avatarSeed: "test-seed",
  });
  return { user, token: makeToken(user) };
};

const authHeaders = (token) => ({ Authorization: `Bearer ${token}` });

const setStoredSettings = async (patch) => {
  await AppSettings.findOneAndUpdate(
    { key: "global" },
    { $set: { key: "global", ...patch } },
    { upsert: true, setDefaultsOnInsert: true }
  );
  maintenance.invalidateMaintenanceCache();
};

const waitForEvent = (socket, event, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeoutMs);

    const handler = (payload) => {
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };

    socket.on(event, handler);
  });

const emitWithAck = (socket, event, payload, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ${event} ack`)),
      timeoutMs
    );
    socket.emit(event, payload, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });

const connect = (token) =>
  new Promise((resolve, reject) => {
    const socket = ioClient(ctx.baseUrl, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    openSockets.push(socket);

    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (err) => {
      socket.close();
      reject(err);
    });
  });

const expectSocketRefused = (token) =>
  new Promise((resolve, reject) => {
    const socket = ioClient(ctx.baseUrl, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });

    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("Timed out waiting for socket refusal"));
    }, 5000);

    socket.once("connect", () => {
      clearTimeout(timer);
      socket.close();
      reject(new Error("socket connected instead of being refused"));
    });
    socket.once("connect_error", (err) => {
      clearTimeout(timer);
      socket.close();
      resolve(err);
    });
  });

/**
 * Makes the Nth User.findById call throw, delegating every other call to the
 * real implementation. Call order in the auth middlewares is deterministic:
 * ban check first, then the admin/role or route lookup.
 */
const withUserFindByIdFailureAtCall = async (callNumber, fn) => {
  const original = User.findById;
  let calls = 0;
  User.findById = function (...args) {
    calls += 1;
    if (calls === callNumber) {
      throw new Error("simulated database outage");
    }
    return original.apply(this, args);
  };

  try {
    return await fn();
  } finally {
    User.findById = original;
  }
};

const withThrowingModelMethod = async (model, method, fn) => {
  const original = model[method];
  model[method] = function () {
    throw new Error("simulated database outage");
  };

  try {
    return await fn();
  } finally {
    model[method] = original;
  }
};

const assertGenericServiceUnavailable = (res) => {
  assert.equal(res.status, 503);
  assert.equal(res.body?.code, SERVICE_UNAVAILABLE);
  assert.ok(res.body?.message);
  assert.equal(
    JSON.stringify(res.body).includes("simulated database outage"),
    false,
    "response leaked the database error message"
  );
};

before(async () => {
  ctx = await startTestServer({ MAINTENANCE_GRACE_MS: "100" });

  ({ default: User } = await import("../src/models/User.js"));
  ({ default: Conversation } = await import("../src/models/Conversation.js"));
  ({ default: Friendship } = await import("../src/models/Friendship.js"));
  ({ default: AppSettings } = await import("../src/models/AppSettings.js"));
  maintenance = await import("../src/services/maintenanceService.js");
  ({ default: registerMatchHandlers } = await import(
    "../src/sockets/matchHandler.js"
  ));

  const { default: initSocket } = await import("../src/sockets/index.js");
  io = initSocket(ctx.server);
});

after(async () => {
  for (const socket of openSockets) {
    try {
      socket.close();
    } catch {
      // ignore
    }
  }
  openSockets.length = 0;
  if (io) io.close();
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Conversation.deleteMany({}),
    Friendship.deleteMany({}),
    AppSettings.deleteMany({}),
  ]);
  maintenance.invalidateMaintenanceCache();
});

afterEach(async () => {
  for (const socket of openSockets.splice(0)) {
    try {
      socket.close();
    } catch {
      // ignore
    }
  }
});

// ── REST: authentication / ban check ─────────────────────────────────────────

test("REST: a ban-lookup database failure returns a generic 503, not fail-open access", async () => {
  const { token } = await createUser();

  const res = await withUserFindByIdFailureAtCall(1, () =>
    requestJson(ctx.baseUrl, "/profile", { headers: authHeaders(token) })
  );

  assertGenericServiceUnavailable(res);
});

test("REST: fail-closed 503 includes Retry-After and never leaks the database error", async () => {
  const { token } = await createUser();

  const res = await withUserFindByIdFailureAtCall(1, () =>
    fetch(`${ctx.baseUrl}/profile`, { headers: authHeaders(token) })
  );

  assert.equal(res.status, 503);
  assert.equal(res.headers.get("retry-after"), "60");
  const body = await res.json();
  assert.equal(body?.code, SERVICE_UNAVAILABLE);
  assert.equal(
    JSON.stringify(body).includes("simulated database outage"),
    false
  );
});

test("REST: healthy ban state still works (unbanned allowed, banned gets the existing 403)", async () => {
  const { token: allowedToken } = await createUser();
  const { token: bannedToken } = await createUser({ banned: true });

  const allowed = await requestJson(ctx.baseUrl, "/profile", {
    headers: authHeaders(allowedToken),
  });
  assert.equal(allowed.status, 200);

  const banned = await requestJson(ctx.baseUrl, "/profile", {
    headers: authHeaders(bannedToken),
  });
  assert.equal(banned.status, 403);
  assert.match(banned.body.message, /permanently suspended/i);
});

test("REST: invalid and expired tokens still return exactly 401", async () => {
  const { user } = await createUser();
  const expired = jwt.sign(
    { userId: user._id.toString(), email: user.email },
    JWT_SECRET,
    { expiresIn: -1 }
  );

  for (const token of ["not-a-jwt", expired]) {
    const res = await requestJson(ctx.baseUrl, "/profile", {
      headers: authHeaders(token),
    });
    assert.equal(res.status, 401);
    assert.equal(res.body.message, "Invalid or expired token");
  }
});

test("REST: refresh DB failure returns a generic 503 (ban lookup and user lookup)", async () => {
  const { user } = await createUser();
  const refreshToken = makeRefreshToken(user);

  for (const callNumber of [1, 2]) {
    const res = await withUserFindByIdFailureAtCall(callNumber, () =>
      requestJson(ctx.baseUrl, "/refresh", {
        method: "POST",
        body: { refreshToken },
      })
    );
    assertGenericServiceUnavailable(res);
  }
});

test("REST: refresh with an invalid token still returns exactly 401", async () => {
  const res = await requestJson(ctx.baseUrl, "/refresh", {
    method: "POST",
    body: { refreshToken: "invalid-refresh-token" },
  });
  assert.equal(res.status, 401);
  assert.equal(res.body.message, "Refresh token is invalid or expired");
});

test("REST: healthy refresh still succeeds", async () => {
  const { user } = await createUser();
  const res = await requestJson(ctx.baseUrl, "/refresh", {
    method: "POST",
    body: { refreshToken: makeRefreshToken(user) },
  });
  assert.equal(res.status, 200);
  assert.ok(res.body?.data?.token || res.body?.token);
});

// ── REST: admin / nickname / maintenance eligibility ─────────────────────────

test("REST: requireAdmin lookup failure returns a generic 503, not a raw 500", async () => {
  const { token } = await createUser({ admin: true });

  const res = await withUserFindByIdFailureAtCall(2, () =>
    requestJson(ctx.baseUrl, "/admin/stats", { headers: authHeaders(token) })
  );

  assertGenericServiceUnavailable(res);
});

test("REST: admin and non-admin behavior is unchanged when the database is healthy", async () => {
  const { token: adminToken } = await createUser({ admin: true });
  const { token: userToken } = await createUser();

  const admin = await requestJson(ctx.baseUrl, "/admin/stats", {
    headers: authHeaders(adminToken),
  });
  assert.equal(admin.status, 200);

  const nonAdmin = await requestJson(ctx.baseUrl, "/admin/stats", {
    headers: authHeaders(userToken),
  });
  assert.equal(nonAdmin.status, 403);
  assert.equal(nonAdmin.body.message, "Access denied");
});

test("REST: requireNickname lookup failure returns a generic 503, not a raw 500", async () => {
  const { token } = await createUser();

  const res = await withUserFindByIdFailureAtCall(2, () =>
    requestJson(ctx.baseUrl, "/friends", { headers: authHeaders(token) })
  );

  assertGenericServiceUnavailable(res);
});

test("REST: nickname gate behavior is unchanged when the database is healthy", async () => {
  const { token: nickToken } = await createUser();
  const { token: noNickToken } = await createUser({ nickname: "" });

  const allowed = await requestJson(ctx.baseUrl, "/friends", {
    headers: authHeaders(nickToken),
  });
  assert.equal(allowed.status, 200);

  const blocked = await requestJson(ctx.baseUrl, "/friends", {
    headers: authHeaders(noNickToken),
  });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.message, "Please set a nickname before chatting");
});

test("REST: maintenance-on admin lookup failure blocks the user instead of failing open", async () => {
  const { token } = await createUser();
  await setStoredSettings({ maintenanceEnabled: true });

  const res = await withUserFindByIdFailureAtCall(2, () =>
    requestJson(ctx.baseUrl, "/profile", { headers: authHeaders(token) })
  );

  assert.equal(res.status, 503);
  assert.equal(res.body.code, "MAINTENANCE");
  assert.equal(
    JSON.stringify(res.body).includes("simulated database outage"),
    false
  );
});

test("REST: maintenance settings read still fails open", async () => {
  await withThrowingModelMethod(AppSettings, "findOne", async () => {
    maintenance.invalidateMaintenanceCache();
    const res = await requestJson(ctx.baseUrl, "/api/maintenance-status");
    assert.equal(res.status, 200);
    assert.equal(res.body.enabled, false);
  });
});

// ── REST: login / Google eligibility lookups ─────────────────────────────────

test("REST: login lookup failure returns a generic 503, not a raw 500", async () => {
  const { user } = await createUser();

  const res = await withThrowingModelMethod(User, "findOne", () =>
    requestJson(ctx.baseUrl, "/login", {
      method: "POST",
      body: { email: user.email, password: PASSWORD },
    })
  );

  assertGenericServiceUnavailable(res);
});

test("REST: Google login lookup failure returns a generic 503, not a raw 500", async () => {
  const originalVerifier = ctx.googleAuth.verifyGoogleIdToken;
  ctx.googleAuth.verifyGoogleIdToken = async () => ({
    email: "google-security@gecskp.ac.in",
    emailVerified: true,
    sub: "google-security-sub",
    hd: "gecskp.ac.in",
  });

  try {
    const res = await withThrowingModelMethod(User, "findOne", () =>
      requestJson(ctx.baseUrl, "/google", {
        method: "POST",
        body: { idToken: "test-id-token" },
      })
    );

    assertGenericServiceUnavailable(res);
  } finally {
    ctx.googleAuth.verifyGoogleIdToken = originalVerifier;
  }
});

test("REST: Google verification failure still returns the existing generic 401", async () => {
  const originalVerifier = ctx.googleAuth.verifyGoogleIdToken;
  ctx.googleAuth.verifyGoogleIdToken = async () => {
    throw new Error("bad google token");
  };

  try {
    const res = await requestJson(ctx.baseUrl, "/google", {
      method: "POST",
      body: { idToken: "bad-id-token" },
    });
    assert.equal(res.status, 401);
    assert.equal(res.body.message, "Google sign-in failed");
  } finally {
    ctx.googleAuth.verifyGoogleIdToken = originalVerifier;
  }
});

// ── Sockets: connection-time authorization ───────────────────────────────────

test("socket: ban-lookup failure refuses the connection with SERVICE_UNAVAILABLE", async () => {
  const { token } = await createUser();

  const refusal = await withUserFindByIdFailureAtCall(1, () =>
    expectSocketRefused(token)
  );

  assert.equal(refusal.data?.code, SERVICE_UNAVAILABLE);
  assert.equal(
    String(refusal.message).includes("simulated database outage"),
    false
  );
});

test("socket: admin-role lookup failure refuses the connection with SERVICE_UNAVAILABLE", async () => {
  const { token } = await createUser();

  const refusal = await withUserFindByIdFailureAtCall(2, () =>
    expectSocketRefused(token)
  );

  assert.equal(refusal.data?.code, SERVICE_UNAVAILABLE);
});

test("socket: healthy banned user is still refused with the existing banned message", async () => {
  const { token } = await createUser({ banned: true });

  const refusal = await expectSocketRefused(token);
  assert.match(refusal.message, /^Banned:/);
});

test("socket: maintenance-on admin lookup failure treats the user as non-admin and denies", async () => {
  const { token } = await createUser();
  await setStoredSettings({ maintenanceEnabled: true });

  const refusal = await withUserFindByIdFailureAtCall(2, () =>
    expectSocketRefused(token)
  );

  assert.equal(refusal.data?.code, "MAINTENANCE");
});

test("socket: healthy non-admin still connects when maintenance is off", async () => {
  const { token } = await createUser();
  const socket = await connect(token);
  assert.equal(socket.connected, true);
});

// ── Sockets: event-time security lookups ─────────────────────────────────────

test("socket: thread access lookup failure returns SERVICE_UNAVAILABLE, not THREAD_ERROR", async () => {
  const { user, token } = await createUser();
  const socket = await connect(token);

  const original = User.findById;
  User.findById = function (id, ...args) {
    if (String(id) === String(user._id)) {
      throw new Error("simulated database outage");
    }
    return original.apply(this, [id, ...args]);
  };

  try {
    const ack = await emitWithAck(socket, "join-thread", {});
    assert.equal(ack?.code, SERVICE_UNAVAILABLE);
  } finally {
    User.findById = original;
  }
});

test("socket: friend-invite ban lookup failure returns SERVICE_UNAVAILABLE, not GENERIC", async () => {
  const { user: alice, token } = await createUser({ nickname: "secAlice" });
  const { user: bob } = await createUser({ nickname: "secBob" });

  const ids = [alice._id.toString(), bob._id.toString()].sort();
  const conversation = await Conversation.create({
    participants: [alice._id, bob._id],
    isActive: false,
  });
  const friendship = await Friendship.create({
    userA: ids[0],
    userB: ids[1],
    pairKey: `${ids[0]}_${ids[1]}`,
    status: "accepted",
    requestedBy: alice._id,
    conversationId: conversation._id,
    acceptedAt: new Date(),
  });

  const socket = await connect(token);

  const original = User.findById;
  User.findById = function (id, ...args) {
    if (String(id) === String(bob._id)) {
      throw new Error("simulated database outage");
    }
    return original.apply(this, [id, ...args]);
  };

  try {
    const errorPromise = waitForEvent(socket, "friend-error");
    socket.emit("invite-friend-chat", {
      friendshipId: friendship._id.toString(),
    });
    const payload = await errorPromise;
    assert.equal(payload?.code, SERVICE_UNAVAILABLE);
  } finally {
    User.findById = original;
  }
});

test("socket: message participant lookup failure returns SERVICE_UNAVAILABLE", async () => {
  const { token } = await createUser();
  const socket = await connect(token);
  const conversationId = new mongoose.Types.ObjectId().toString();

  await withThrowingModelMethod(Conversation, "findById", async () => {
    const errorPromise = waitForEvent(socket, "message-error");
    socket.emit("send-message", { conversationId, content: "hello" });
    const payload = await errorPromise;
    assert.equal(payload?.code, SERVICE_UNAVAILABLE);
    assert.equal(
      String(payload?.message || "").includes("simulated database outage"),
      false
    );
  });
});

test("socket: match connection guard lookup failure emits SERVICE_UNAVAILABLE", async () => {
  const { user } = await createUser();
  const events = [];
  const fakeSocket = {
    userId: user._id.toString(),
    emit: (event, payload) => events.push({ event, payload }),
  };

  await withThrowingModelMethod(User, "findById", () =>
    registerMatchHandlers(fakeSocket, {})
  );

  assert.equal(events.length, 1);
  assert.equal(events[0].event, "error");
  assert.equal(events[0].payload?.code, SERVICE_UNAVAILABLE);
});
