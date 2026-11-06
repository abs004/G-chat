import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";

import { startTestServer, requestJson } from "./helpers/harness.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baseline = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "login-response.baseline.json"), "utf8")
);

let ctx;
let authService;
let registerMatchHandlers;

before(async () => {
  ctx = await startTestServer();
  authService = await import("../src/services/authService.js");
  ({ default: registerMatchHandlers } = await import("../src/sockets/matchHandler.js"));
});

after(async () => {
  await ctx.close();
});

test("signup → verification → password login → refresh → logout are unchanged", async () => {
  const email = "regression@gecskp.ac.in";
  const password = "Password123!";

  const signup = await requestJson(ctx.baseUrl, "/signup", {
    method: "POST",
    body: { email, password },
  });
  assert.equal(signup.status, 201);
  assert.deepEqual(signup.body, {
    success: true,
    data: { message: "Account created. Please check your email to verify your account." },
  });

  const pending = await ctx.User.findOne({ email });
  assert.equal(pending.isVerified, false);
  assert.equal(pending.googleId, undefined);
  assert.ok(pending.verificationToken);

  const verify = await requestJson(
    ctx.baseUrl,
    `/verify-email?token=${encodeURIComponent(pending.verificationToken)}`
  );
  assert.equal(verify.status, 200);
  assert.deepEqual(verify.body, {
    success: true,
    data: { message: "Email verified successfully. You can now log in." },
  });
  assert.equal(authService.hasPendingVerificationTimer(pending._id), false);

  const login = await requestJson(ctx.baseUrl, "/login", {
    method: "POST",
    body: { email, password },
  });
  assert.equal(login.status, baseline.status);
  assert.deepEqual(Object.keys(login.body), baseline.bodyKeys);
  assert.deepEqual(Object.keys(login.body.data), baseline.dataKeys);

  // Non-token values must match the captured pre-refactor response exactly.
  for (const [key, value] of Object.entries(baseline.data)) {
    if (key === "token" || key === "refreshToken" || key === "avatarSeed") continue;
    assert.deepEqual(login.body.data[key], value, `mismatch for ${key}`);
  }
  assert.equal(login.body.data.avatarSeed, pending.avatarSeed);
  assert.equal(login.body.data.nickname, null);
  assert.equal(login.body.data.hasAcceptedTerms, false);
  assert.equal(login.body.data.isAdmin, false);
  assert.deepEqual(login.body.data.avatarOptions, {});

  const access = jwt.decode(login.body.data.token);
  const refresh = jwt.decode(login.body.data.refreshToken);
  assert.deepEqual(Object.keys(access), baseline.accessTokenPayloadKeys);
  assert.deepEqual(Object.keys(refresh), baseline.refreshTokenPayloadKeys);
  assert.equal(access.exp - access.iat, baseline.accessTokenLifetimeSeconds);
  assert.equal(refresh.exp - refresh.iat, baseline.refreshTokenLifetimeSeconds);
  assert.equal(access.userId, pending._id.toString());
  assert.equal(access.email, email);

  const refreshed = await requestJson(ctx.baseUrl, "/refresh", {
    method: "POST",
    body: { refreshToken: login.body.data.refreshToken },
  });
  assert.equal(refreshed.status, 200);
  assert.deepEqual(Object.keys(refreshed.body.data), [
    "token",
    "isAdmin",
    "avatarSeed",
    "avatarOptions",
  ]);
  const refreshedPayload = jwt.decode(refreshed.body.data.token);
  assert.deepEqual(Object.keys(refreshedPayload), baseline.accessTokenPayloadKeys);
  assert.equal(refreshed.body.data.isAdmin, false);
  assert.equal(refreshed.body.data.avatarSeed, pending.avatarSeed);

  const logout = await requestJson(ctx.baseUrl, "/logout", { method: "POST" });
  assert.equal(logout.status, 200);
  assert.deepEqual(logout.body, { success: true, message: "Logged out successfully" });
});

test("non-college password login keeps the generic 401", async () => {
  const res = await requestJson(ctx.baseUrl, "/login", {
    method: "POST",
    body: { email: "student@gmail.com", password: "Password123!" },
  });
  assert.equal(res.status, 401);
  assert.equal(res.body.message, "Invalid credentials");
});

test("signup rejects lookalike domains, not just arbitrary domains", async () => {
  for (const email of ["a@gecskp.ac.in.evil.com", "a@evilgecskp.ac.in", "a@sub.gecskp.ac.in"]) {
    const res = await requestJson(ctx.baseUrl, "/signup", {
      method: "POST",
      body: { email, password: "Password123!" },
    });
    assert.equal(res.status, 403, `expected signup rejection for ${email}`);
  }
});

test("a nickname-less user is still blocked by the chat socket guard", async () => {
  const user = await ctx.User.create({
    email: "nonick@gecskp.ac.in",
    password: "irrelevant",
    isVerified: true,
    nickname: null,
  });

  const events = [];
  const socket = {
    userId: user._id.toString(),
    emit: (event, payload) => events.push({ event, payload }),
  };

  await registerMatchHandlers(socket, {});

  assert.deepEqual(events, [
    {
      event: "error",
      payload: { message: "Please set a nickname before chatting" },
    },
  ]);
  assert.equal(socket.nickname, undefined);
});
