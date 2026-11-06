import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";

import {
  startTestServer,
  stubGoogleVerifier,
  requestJson,
  googleIdentity,
} from "./helpers/harness.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baseline = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "login-response.baseline.json"), "utf8")
);

let ctx;
let authService;
let ipCounter = 0;

const newIp = () => `10.0.0.${++ipCounter}`;

const createPasswordUser = (overrides = {}) =>
  ctx.User.create({
    email: "user@gecskp.ac.in",
    password: bcrypt.hashSync("Password123!", 10),
    isVerified: true,
    avatarSeed: "seed-1234",
    isAdmin: false,
    hasAcceptedTerms: false,
    nickname: null,
    ...overrides,
  });

const googleLogin = async (identity, ip = newIp()) => {
  stubGoogleVerifier(ctx, async () => identity);
  return requestJson(ctx.baseUrl, "/google", {
    method: "POST",
    body: { idToken: "stub-id-token" },
    headers: { "X-Forwarded-For": ip },
  });
};

const assertTokenShape = (data) => {
  const access = jwt.decode(data.token);
  const refresh = jwt.decode(data.refreshToken);
  assert.deepEqual(Object.keys(access), baseline.accessTokenPayloadKeys);
  assert.deepEqual(Object.keys(refresh), baseline.refreshTokenPayloadKeys);
  assert.equal(access.exp - access.iat, baseline.accessTokenLifetimeSeconds);
  assert.equal(refresh.exp - refresh.iat, baseline.refreshTokenLifetimeSeconds);
};

const assertLoginShapeWithoutTerms = (data) => {
  assert.deepEqual(Object.keys(data), baseline.dataKeys);
  assert.equal(data.hasAcceptedTerms, false);
  assert.equal(data.nickname, null);
  assert.equal(data.isAdmin, false);
  assert.deepEqual(data.avatarOptions, {});
  assert.equal(typeof data.token, "string");
  assert.equal(typeof data.refreshToken, "string");
  assertTokenShape(data);
};

before(async () => {
  ctx = await startTestServer();
  authService = await import("../src/services/authService.js");
});

after(async () => {
  await ctx.close();
});

afterEach(async () => {
  const users = await ctx.User.find().select("_id");
  for (const user of users) {
    authService.cancelVerificationTimer(user._id);
  }
  await ctx.User.deleteMany({});
});

test("1. new college Google user is created verified, passwordless, with the /login response shape", async () => {
  const identity = {
    ...googleIdentity({
      sub: "new-sub",
      email: "New.Student@GECSKP.AC.IN",
      hd: "gecskp.ac.in",
    }),
    // These must be ignored by G-Chat's anonymous profile model.
    name: "Should Not Persist",
    picture: "https://example.com/photo.png",
    locale: "en",
  };

  const res = await googleLogin(identity);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assertLoginShapeWithoutTerms(res.body.data);

  const users = await ctx.User.find();
  assert.equal(users.length, 1);
  const user = users[0];
  assert.equal(user.email, "new.student@gecskp.ac.in");
  assert.equal(user.googleId, "new-sub");
  assert.equal(user.isVerified, true);
  assert.equal(user.password, undefined);
  assert.equal(user.nickname, null);
  assert.equal(user.hasAcceptedTerms, false);
  assert.equal(user.isAdmin, false);
  assert.match(user.avatarSeed, /^[a-f0-9]{16}$/);
  assert.equal(user.name, undefined);
  assert.equal(user.picture, undefined);
  assert.equal(user.locale, undefined);

  const access = jwt.decode(res.body.data.token);
  assert.deepEqual(Object.keys(access), baseline.accessTokenPayloadKeys);
  assert.equal(access.userId, user._id.toString());
  assert.equal(access.email, user.email);
  assert.equal("isAdmin" in access, false);
});

test("2. existing verified password user is linked, never duplicated, and data/password login are untouched", async () => {
  const original = await createPasswordUser({
    email: "linked@gecskp.ac.in",
    nickname: "LinkedNick",
    hasAcceptedTerms: true,
    avatarSeed: "original-seed",
    isAdmin: false,
  });
  const originalHash = original.password;

  const passwordBefore = await requestJson(ctx.baseUrl, "/login", {
    method: "POST",
    body: { email: "linked@gecskp.ac.in", password: "Password123!" },
  });
  assert.equal(passwordBefore.status, 200);

  const res = await googleLogin(googleIdentity({ sub: "link-sub", email: "linked@gecskp.ac.in" }));
  assert.equal(res.status, 200);
  assert.equal(res.body.data.nickname, "LinkedNick");
  assert.equal("hasAcceptedTerms" in res.body.data, false);

  const users = await ctx.User.find();
  assert.equal(users.length, 1);
  const linked = users[0];
  assert.equal(linked.googleId, "link-sub");
  assert.equal(linked.password, originalHash);
  assert.equal(linked.email, "linked@gecskp.ac.in");
  assert.equal(linked.nickname, "LinkedNick");
  assert.equal(linked.avatarSeed, "original-seed");
  assert.equal(linked.hasAcceptedTerms, true);
  assert.equal(linked.isAdmin, false);

  const passwordAfter = await requestJson(ctx.baseUrl, "/login", {
    method: "POST",
    body: { email: "linked@gecskp.ac.in", password: "Password123!" },
  });
  assert.equal(passwordAfter.status, 200);
  assert.equal(passwordAfter.body.data.nickname, "LinkedNick");
});

test("3. existing unverified account is neutralised, verified, and its deletion timer is cancelled", async () => {
  const email = "unverified@gecskp.ac.in";
  await authService.signup(email, "OldPassword123!");

  const pending = await ctx.User.findOne({ email });
  assert.ok(pending);
  assert.equal(pending.isVerified, false);
  assert.equal(authService.hasPendingVerificationTimer(pending._id), true);

  const res = await googleLogin(googleIdentity({ sub: "claim-sub", email }));
  assert.equal(res.status, 200);

  const claimed = await ctx.User.findOne({ email });
  assert.equal(claimed.isVerified, true);
  assert.equal(claimed.googleId, "claim-sub");
  assert.notEqual(claimed.password, pending.password);
  assert.equal(await bcrypt.compare("OldPassword123!", claimed.password), false);
  assert.equal(claimed.verificationToken, undefined);
  assert.equal(claimed.verificationTokenExpires, undefined);
  assert.equal(claimed.passwordResetToken, null);
  assert.equal(claimed.passwordResetExpires, null);
  assert.equal(authService.hasPendingVerificationTimer(claimed._id), false);
  assert.equal(await ctx.User.countDocuments({ email }), 1);
});

test("4. mixed-case stored email matches case-insensitively without rewriting it", async () => {
  const storedEmail = "MixedCase@GECSKP.AC.IN";
  await ctx.User.collection.insertOne({
    email: storedEmail,
    password: bcrypt.hashSync("Password123!", 10),
    isVerified: true,
    avatarSeed: "mixed-seed",
    isAdmin: false,
    hasAcceptedTerms: true,
    nickname: "Mixed",
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const res = await googleLogin(
    googleIdentity({ sub: "mixed-sub", email: "mixedcase@gecskp.ac.in" })
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.data.nickname, "Mixed");

  const users = await ctx.User.find();
  assert.equal(users.length, 1);
  assert.equal(users[0].email, storedEmail);
  assert.equal(users[0].googleId, "mixed-sub");
});

test("5. second Google sign-in matches by googleId even when the token email changes", async () => {
  const first = await googleLogin(
    googleIdentity({ sub: "stable-sub", email: "Original@gecskp.ac.in" })
  );
  assert.equal(first.status, 200);
  const userId = jwt.decode(first.body.data.token).userId;

  const caseChanged = await googleLogin(
    googleIdentity({ sub: "stable-sub", email: "ORIGINAL@GECSKP.AC.IN" })
  );
  assert.equal(caseChanged.status, 200);
  assert.equal(jwt.decode(caseChanged.body.data.token).userId, userId);

  const addressChanged = await googleLogin(
    googleIdentity({ sub: "stable-sub", email: "renamed@gecskp.ac.in" })
  );
  assert.equal(addressChanged.status, 200);
  assert.equal(jwt.decode(addressChanged.body.data.token).userId, userId);

  const user = await ctx.User.findById(userId);
  assert.equal(user.email, "original@gecskp.ac.in");
  assert.equal(await ctx.User.countDocuments({}), 1);
});

test("6a. rejects email_verified=false and non-college or lookalike addresses", async () => {
  const unverified = await googleLogin(
    googleIdentity({ email: "student@gecskp.ac.in", emailVerified: false })
  );
  assert.equal(unverified.status, 403);
  assert.equal(unverified.body.message, "Please sign in with your @gecskp.ac.in Google account");

  const badEmails = [
    "a@gmail.com",
    "a@gecskp.ac.in.evil.com",
    "a@evilgecskp.ac.in",
    "a@sub.gecskp.ac.in",
    "@gecskp.ac.in",
  ];
  for (const email of badEmails) {
    const res = await googleLogin(googleIdentity({ email }));
    assert.equal(res.status, 403, `expected rejection for ${email}`);
    assert.equal(res.body.message, "Please sign in with your @gecskp.ac.in Google account");
  }
  assert.equal(await ctx.User.countDocuments({}), 0);
});

test("6b. enforces hd mismatch, missing hd when required, and invalid tokens", async () => {  const mismatch = await googleLogin(
    googleIdentity({ email: "student@gecskp.ac.in", hd: "evil.com" })
  );
  assert.equal(mismatch.status, 403);
  assert.equal(mismatch.body.message, "Please sign in with your @gecskp.ac.in Google account");

  const missingIdentity = googleIdentity({ email: "student@gecskp.ac.in" });
  delete missingIdentity.hd;
  const missing = await googleLogin(missingIdentity);
  assert.equal(missing.status, 403);

  stubGoogleVerifier(ctx, async () => {
    throw new Error("expired or invalid");
  });
  const invalid = await requestJson(ctx.baseUrl, "/google", {
    method: "POST",
    body: { idToken: "invalid" },
    headers: { "X-Forwarded-For": newIp() },
  });
  assert.equal(invalid.status, 401);
  assert.equal(invalid.body.message, "Google sign-in failed");
  assert.equal(await ctx.User.countDocuments({}), 0);
});

test("6c. never overwrites a different googleId and never links over an atomic conflict", async () => {
  const alreadyLinked = await createPasswordUser({
    email: "different@gecskp.ac.in",
    googleId: "existing-sub",
  });

  const conflict = await googleLogin(
    googleIdentity({ sub: "new-sub", email: alreadyLinked.email })
  );
  assert.equal(conflict.status, 409);
  const unchanged = await ctx.User.findById(alreadyLinked._id);
  assert.equal(unchanged.googleId, "existing-sub");

  await ctx.User.deleteMany({});

  const verified = await createPasswordUser({ email: "race@gecskp.ac.in" });
  const originalUpdate = ctx.User.findOneAndUpdate;
  ctx.User.findOneAndUpdate = async () => {
    const err = new Error("duplicate key");
    err.code = 11000;
    throw err;
  };
  try {
    const raced = await googleLogin(
      googleIdentity({ sub: "owned-elsewhere", email: verified.email })
    );
    assert.equal(raced.status, 409);
    assert.equal(raced.body.message, "This Google account is already linked to another account");
  } finally {
    ctx.User.findOneAndUpdate = originalUpdate;
  }
  const stillUnlinked = await ctx.User.findById(verified._id);
  assert.equal(stillUnlinked.googleId, undefined);
});

test("6d. Google token wrapper rejects non-string and oversized tokens before any network call", async () => {
  const { verifyGoogleIdToken } = await import("../src/services/googleAuth.js");
  await assert.rejects(() => verifyGoogleIdToken(123), /Invalid Google ID token/);
  await assert.rejects(() => verifyGoogleIdToken(""), /Invalid Google ID token/);
  await assert.rejects(
    () => verifyGoogleIdToken("x".repeat(4097)),
    /Invalid Google ID token/
  );
});

test("6e. POST /google validates the JSON body and idToken type", async () => {
  const notJson = await fetch(`${ctx.baseUrl}/google`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: "idToken=abc",
  });
  assert.equal(notJson.status, 400);

  const missing = await requestJson(ctx.baseUrl, "/google", {
    method: "POST",
    body: {},
    headers: { "X-Forwarded-For": newIp() },
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.message, "A Google ID token is required");

  const wrongType = await requestJson(ctx.baseUrl, "/google", {
    method: "POST",
    body: { idToken: 12345 },
    headers: { "X-Forwarded-For": newIp() },
  });
  assert.equal(wrongType.status, 400);
});

test("7. bans use exactly the password-login messages and expired bans auto-lift", async () => {
  const permanent = await createPasswordUser({
    email: "perm@gecskp.ac.in",
    isBanned: true,
    banExpiresAt: null,
    banReason: "Spam",
  });
  const passwordBan = await requestJson(ctx.baseUrl, "/login", {
    method: "POST",
    body: { email: permanent.email, password: "Password123!" },
  });
  const googleBan = await googleLogin(
    googleIdentity({ sub: "perm-sub", email: permanent.email })
  );
  assert.equal(passwordBan.status, 403);
  assert.equal(googleBan.status, 403);
  assert.equal(googleBan.body.message, passwordBan.body.message);
  assert.match(googleBan.body.message, /permanently suspended/);

  const future = new Date(Date.now() + 60 * 60 * 1000);
  const temporary = await createPasswordUser({
    email: "temp@gecskp.ac.in",
    isBanned: true,
    banExpiresAt: future,
    banReason: "Rude",
  });
  const passwordTemp = await requestJson(ctx.baseUrl, "/login", {
    method: "POST",
    body: { email: temporary.email, password: "Password123!" },
  });
  const googleTemp = await googleLogin(
    googleIdentity({ sub: "temp-sub", email: temporary.email })
  );
  assert.equal(passwordTemp.status, 403);
  assert.equal(googleTemp.status, 403);
  assert.equal(googleTemp.body.message, passwordTemp.body.message);
  assert.match(googleTemp.body.message, /temporarily suspended/);

  const expired = await createPasswordUser({
    email: "expired@gecskp.ac.in",
    isBanned: true,
    banExpiresAt: new Date(Date.now() - 60 * 1000),
    banReason: "Old",
  });
  const lifted = await googleLogin(
    googleIdentity({ sub: "expired-sub", email: expired.email })
  );
  assert.equal(lifted.status, 200);
  const refreshed = await ctx.User.findById(expired._id);
  assert.equal(refreshed.isBanned, false);
  assert.equal(refreshed.banExpiresAt, null);
  assert.equal(refreshed.banReason, null);
});

test("8. two simultaneous first-time Google sign-ins create exactly one user", async () => {
  const identity = googleIdentity({ sub: "race-new-sub", email: "race-new@gecskp.ac.in" });
  stubGoogleVerifier(ctx, async () => identity);

  const [a, b] = await Promise.all([
    requestJson(ctx.baseUrl, "/google", {
      method: "POST",
      body: { idToken: "stub" },
      headers: { "X-Forwarded-For": newIp() },
    }),
    requestJson(ctx.baseUrl, "/google", {
      method: "POST",
      body: { idToken: "stub" },
      headers: { "X-Forwarded-For": newIp() },
    }),
  ]);

  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(await ctx.User.countDocuments({ email: "race-new@gecskp.ac.in" }), 1);
  assert.equal(jwt.decode(a.body.data.token).userId, jwt.decode(b.body.data.token).userId);
});

test("9. Google-only password login is a generic 401 and forgot/reset password can add one", async () => {
  const email = "googleonly@gecskp.ac.in";
  const created = await googleLogin(googleIdentity({ sub: "only-sub", email }));
  assert.equal(created.status, 200);

  const badLogin = await requestJson(ctx.baseUrl, "/login", {
    method: "POST",
    body: { email, password: "Anything123!" },
  });
  assert.equal(badLogin.status, 401);
  assert.equal(badLogin.body.message, "Invalid credentials");

  const forgot = await requestJson(ctx.baseUrl, "/forgot-password", {
    method: "POST",
    body: { email },
  });
  assert.equal(forgot.status, 200);
  assert.equal(forgot.body.data.message, "If that email exists, a reset link has been sent.");

  // Simulate clicking the emailed link by installing a known raw token.
  const rawToken = "known-reset-token-for-test";
  const hashedToken = (await import("node:crypto"))
    .createHash("sha256")
    .update(rawToken)
    .digest("hex");
  await ctx.User.updateOne(
    { email },
    {
      $set: {
        passwordResetToken: hashedToken,
        passwordResetExpires: new Date(Date.now() + 10 * 60 * 1000),
      },
    }
  );

  const reset = await requestJson(ctx.baseUrl, "/reset-password", {
    method: "POST",
    body: { token: rawToken, password: "BrandNew123!" },
  });
  assert.equal(reset.status, 200);

  const goodLogin = await requestJson(ctx.baseUrl, "/login", {
    method: "POST",
    body: { email, password: "BrandNew123!" },
  });
  assert.equal(goodLogin.status, 200);

  const resend = await requestJson(ctx.baseUrl, "/resend-verification", {
    method: "POST",
    body: { email },
  });
  assert.equal(resend.status, 200);
  assert.equal(
    resend.body.data.message,
    "If that email is registered and unverified, a new link has been sent."
  );
  const stillNoToken = await ctx.User.findOne({ email });
  assert.equal(stillNoToken.verificationToken, undefined);
});
