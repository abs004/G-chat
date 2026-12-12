import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import { startTestServer, requestJson } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";

let ctx;
let AppSettings;
let maintenance;
let seq = 0;

const createUser = async ({ admin = false } = {}) => {
  seq += 1;
  const nickname = `force${seq}`;
  const user = await ctx.User.create({
    email: `force-${seq}@gecskp.ac.in`,
    password: "irrelevant",
    isVerified: true,
    isAdmin: admin,
    nickname,
    nicknameNormalized: nickname.toLowerCase(),
    avatarSeed: "test-seed",
  });
  const token = jwt.sign(
    { userId: user._id.toString(), email: user.email },
    JWT_SECRET,
    { expiresIn: "15m" }
  );
  return { user, token };
};

before(async () => {
  ctx = await startTestServer({ MAINTENANCE_FORCE_ON: "true" });
  ({ default: AppSettings } = await import("../src/models/AppSettings.js"));
  maintenance = await import("../src/services/maintenanceService.js");
});

after(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([AppSettings.deleteMany({}), ctx.User.deleteMany({})]);
  maintenance.invalidateMaintenanceCache();
});

test("the env variable force-ons maintenance even when the database says off", async () => {
  await AppSettings.create({ key: "global", maintenanceEnabled: false });

  const status = await requestJson(ctx.baseUrl, "/api/maintenance-status");
  assert.equal(status.status, 200);
  assert.equal(status.body.enabled, true);

  const { token: userToken } = await createUser();
  const blocked = await requestJson(ctx.baseUrl, "/profile", {
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(blocked.status, 503);
  assert.equal(blocked.body.code, "MAINTENANCE");

  const { token: adminToken } = await createUser({ admin: true });
  const admin = await requestJson(ctx.baseUrl, "/profile", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(admin.status, 200);

  const settings = await requestJson(ctx.baseUrl, "/admin/maintenance", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(settings.status, 200);
  assert.equal(settings.body.enabled, true);
  assert.equal(settings.body.forceOn, true);
});
