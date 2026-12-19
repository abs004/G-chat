import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import { io as ioClient } from "socket.io-client";

import { startTestServer, requestJson } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";
const PASSWORD = "Password123!";

let ctx;
let io;
let AppSettings;
let maintenance;
let seq = 0;
const openSockets = [];

const makeToken = (user) =>
  jwt.sign(
    { userId: user._id.toString(), email: user.email },
    JWT_SECRET,
    { expiresIn: "15m" }
  );

const createUser = async ({ admin = false, nickname } = {}) => {
  seq += 1;
  const nick = nickname || `maint${seq}`;
  const user = await ctx.User.create({
    email: `maintenance-${seq}@gecskp.ac.in`,
    password: await bcrypt.hash(PASSWORD, 4),
    isVerified: true,
    isAdmin: admin,
    nickname: nick,
    nicknameNormalized: nick.toLowerCase(),
    avatarSeed: "test-seed",
  });
  return { user, token: makeToken(user) };
};

const setStoredSettings = async (patch) => {
  await AppSettings.findOneAndUpdate(
    { key: "global" },
    { $set: { key: "global", ...patch } },
    { upsert: true, setDefaultsOnInsert: true }
  );
  maintenance.invalidateMaintenanceCache();
};

const authHeaders = (token) => ({ Authorization: `Bearer ${token}` });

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

const expectRefused = (token) =>
  new Promise((resolve, reject) => {
    const socket = ioClient(ctx.baseUrl, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });

    socket.once("connect", () => {
      socket.close();
      reject(new Error("non-admin socket connected during maintenance"));
    });
    socket.once("connect_error", (err) => {
      socket.close();
      resolve(err);
    });
  });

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

before(async () => {
  ctx = await startTestServer({ MAINTENANCE_GRACE_MS: "100" });

  ({ default: AppSettings } = await import("../src/models/AppSettings.js"));
  maintenance = await import("../src/services/maintenanceService.js");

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

  // Let the existing 6-second conversation cleanup timers run while MongoDB is
  // still connected. This is test hygiene only; production never tears the DB
  // down under live timers.
  await new Promise((resolve) => setTimeout(resolve, 6500));

  if (io) io.close();
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([AppSettings.deleteMany({}), ctx.User.deleteMany({})]);
  maintenance.invalidateMaintenanceCache();
});

test("missing settings document means maintenance is off and status is uncached", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/maintenance-status`);

  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control") || "", /no-store/);
  assert.equal(res.headers.get("pragma"), "no-cache");
  // The public status route is rate limited per IP, even though the limit is
  // deliberately loose. express-rate-limit emits one of these headers.
  assert.ok(
    res.headers.get("ratelimit") || res.headers.get("ratelimit-policy"),
    "status endpoint should send rate-limit headers"
  );
  assert.deepEqual(await res.json(), {
    enabled: false,
    message: "",
    eta: null,
  });
});

test("status endpoint returns the stored message and ETA", async () => {
  const eta = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await setStoredSettings({
    maintenanceEnabled: true,
    maintenanceMessage: "Back at noon",
    maintenanceEta: eta,
  });

  const res = await requestJson(ctx.baseUrl, "/api/maintenance-status");

  assert.equal(res.status, 200);
  assert.equal(res.body.enabled, true);
  assert.equal(res.body.message, "Back at noon");
  assert.equal(res.body.eta, eta.toISOString());
});

test("non-admins receive 503 while maintenance is on; admins and off-state pass", async () => {
  const { token: userToken, user } = await createUser();
  const { token: adminToken } = await createUser({ admin: true });

  await setStoredSettings({ maintenanceEnabled: true });

  const blocked = await requestJson(ctx.baseUrl, "/profile", {
    headers: authHeaders(userToken),
  });
  assert.equal(blocked.status, 503);
  assert.equal(blocked.body.code, "MAINTENANCE");

  const admin = await requestJson(ctx.baseUrl, "/profile", {
    headers: authHeaders(adminToken),
  });
  assert.equal(admin.status, 200);

  const health = await requestJson(ctx.baseUrl, "/");
  assert.equal(health.status, 200);

  // Login stays allowed. The user gets a token, then hits the 503 on app APIs.
  const login = await requestJson(ctx.baseUrl, "/login", {
    method: "POST",
    body: { email: user.email, password: PASSWORD },
  });
  assert.equal(login.status, 200);
  const loggedInToken = login.body?.data?.token || login.body?.token;
  assert.ok(loggedInToken);

  const afterLogin = await requestJson(ctx.baseUrl, "/profile", {
    headers: authHeaders(loggedInToken),
  });
  assert.equal(afterLogin.status, 503);

  await setStoredSettings({ maintenanceEnabled: false });

  const allowed = await requestJson(ctx.baseUrl, "/profile", {
    headers: authHeaders(userToken),
  });
  assert.equal(allowed.status, 200);
});

test("toggling is admin-only, validated, audited and persists across cache resets", async () => {
  const { token: userToken } = await createUser();
  const { token: adminToken, user: admin } = await createUser({
    admin: true,
    nickname: "ModNick",
  });

  const forbidden = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(userToken),
    body: { enabled: true },
  });
  assert.equal(forbidden.status, 403);

  const badBoolean = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(adminToken),
    body: { enabled: "yes" },
  });
  assert.equal(badBoolean.status, 400);

  const badDate = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(adminToken),
    body: { eta: "not-a-date" },
  });
  assert.equal(badDate.status, 400);

  const tooLong = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(adminToken),
    body: { message: "x".repeat(301) },
  });
  assert.equal(tooLong.status, 400);

  const eta = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const enabled = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(adminToken),
    body: {
      enabled: true,
      message: "<b>Back soon</b>\u0007",
      eta: eta.toISOString(),
    },
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.enabled, true);
  assert.equal(enabled.body.message, "Back soon");
  assert.equal(enabled.body.eta, eta.toISOString());
  assert.equal(enabled.body.updatedByName, "ModNick");
  assert.equal(enabled.body.forceOn, false);

  const stored = await AppSettings.findOne({ key: "global" }).lean();
  assert.equal(stored.maintenanceEnabled, true);
  assert.equal(stored.maintenanceMessage, "Back soon");
  assert.equal(stored.updatedBy.toString(), admin._id.toString());
  assert.equal(stored.updatedByName, "ModNick");
  assert.ok(stored.updatedAt);

  // A restart only clears the in-memory cache; the database still holds it.
  maintenance.invalidateMaintenanceCache();
  const afterRestart = await requestJson(ctx.baseUrl, "/api/maintenance-status");
  assert.equal(afterRestart.body.enabled, true);
  assert.equal(afterRestart.body.message, "Back soon");

  const disabled = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(adminToken),
    body: { enabled: false },
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.enabled, false);

  const off = await requestJson(ctx.baseUrl, "/api/maintenance-status");
  assert.equal(off.body.enabled, false);
});

test("turning maintenance off clears the saved ETA but keeps the public message", async () => {
  const { token: adminToken } = await createUser({ admin: true });
  const eta = new Date(Date.now() + 60 * 60 * 1000);

  const on = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(adminToken),
    body: { enabled: true, message: "Back soon", eta: eta.toISOString() },
  });
  assert.equal(on.status, 200);
  assert.equal(on.body.eta, eta.toISOString());
  assert.equal(on.body.message, "Back soon");

  const off = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(adminToken),
    body: { enabled: false },
  });
  assert.equal(off.status, 200);
  assert.equal(off.body.enabled, false);
  assert.equal(off.body.eta, null);
  assert.equal(off.body.message, "Back soon");

  const stored = await AppSettings.findOne({ key: "global" }).lean();
  assert.equal(stored.maintenanceEnabled, false);
  assert.equal(stored.maintenanceEta, null);
  assert.equal(stored.maintenanceMessage, "Back soon");

  const adminView = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    headers: authHeaders(adminToken),
  });
  assert.equal(adminView.status, 200);
  assert.equal(adminView.body.eta, null);
  assert.equal(adminView.body.message, "Back soon");

  const publicView = await requestJson(ctx.baseUrl, "/api/maintenance-status");
  assert.deepEqual(publicView.body, {
    enabled: false,
    message: "Back soon",
    eta: null,
  });
});

test("a past ETA is omitted from the public status and live event while maintenance is on", async () => {
  const { token: adminToken } = await createUser({ admin: true });
  const adminSocket = await connect(adminToken);
  const pastEta = new Date(Date.now() - 60 * 60 * 1000);

  const liveEvent = waitForEvent(adminSocket, "maintenance-updated");
  const on = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(adminToken),
    body: {
      enabled: true,
      message: "Still working on it",
      eta: pastEta.toISOString(),
    },
  });
  assert.equal(on.status, 200);
  assert.equal(on.body.enabled, true);
  assert.equal(on.body.message, "Still working on it");

  const status = await requestJson(ctx.baseUrl, "/api/maintenance-status");
  assert.deepEqual(status.body, {
    enabled: true,
    message: "Still working on it",
    eta: null,
  });

  const live = await liveEvent;
  assert.equal(live.enabled, true);
  assert.equal(live.message, "Still working on it");
  assert.equal(live.eta, null);

  // A future ETA is still published and survives a details-only save.
  const futureEta = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const details = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(adminToken),
    body: { eta: futureEta.toISOString() },
  });
  assert.equal(details.status, 200);
  const withFuture = await requestJson(ctx.baseUrl, "/api/maintenance-status");
  assert.deepEqual(withFuture.body, {
    enabled: true,
    message: "Still working on it",
    eta: futureEta.toISOString(),
  });
});

test("a settings read failure fails open and logs", async () => {
  const originalFindOne = AppSettings.findOne;
  AppSettings.findOne = () => {
    throw new Error("simulated database outage");
  };
  maintenance.invalidateMaintenanceCache();

  try {
    const status = await maintenance.getMaintenanceStatus();
    assert.equal(status.enabled, false);

    const res = await requestJson(ctx.baseUrl, "/api/maintenance-status");
    assert.equal(res.status, 200);
    assert.equal(res.body.enabled, false);
  } finally {
    AppSettings.findOne = originalFindOne;
    maintenance.invalidateMaintenanceCache();
  }
});

test("non-admin sockets are refused and disconnected; admin sockets stay", async () => {
  const { token: userToken } = await createUser();
  const { token: adminToken } = await createUser({ admin: true });

  const userSocket = await connect(userToken);
  const adminSocket = await connect(adminToken);
  assert.equal(userSocket.connected, true);
  assert.equal(adminSocket.connected, true);

  const userNotified = waitForEvent(userSocket, "maintenance-updated");
  const adminNotified = waitForEvent(adminSocket, "maintenance-updated");
  const userDisconnected = waitForEvent(userSocket, "disconnect", 5000);

  const toggled = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(adminToken),
    body: { enabled: true, message: "Socket maintenance" },
  });
  assert.equal(toggled.status, 200);

  const [userPayload, adminPayload, reason] = await Promise.all([
    userNotified,
    adminNotified,
    userDisconnected,
  ]);
  assert.equal(userPayload.enabled, true);
  assert.equal(adminPayload.enabled, true);
  assert.ok(reason);

  assert.equal(userSocket.connected, false);
  assert.equal(adminSocket.connected, true);

  // Brand-new non-admin connections are refused while maintenance is on.
  const refusal = await expectRefused(userToken);
  assert.equal(refusal.data?.code, "MAINTENANCE");
  assert.equal(adminSocket.connected, true);

  // Turning maintenance off lets non-admins reconnect.
  const offNotified = waitForEvent(adminSocket, "maintenance-updated");
  const off = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    method: "PATCH",
    headers: authHeaders(adminToken),
    body: { enabled: false },
  });
  assert.equal(off.status, 200);
  assert.equal((await offNotified).enabled, false);

  // The frontend reuses its existing socket object and calls connect() when
  // the status flips back. Verify that manual reconnect path works.
  const sameSocketConnected = waitForEvent(userSocket, "connect");
  userSocket.connect();
  await sameSocketConnected;
  assert.equal(userSocket.connected, true);

  const reconnected = await connect(userToken);
  assert.equal(reconnected.connected, true);
});
