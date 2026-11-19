import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcrypt";

import { startTestServer, requestJson } from "./helpers/harness.js";

let ctx;
let signToken;

before(async () => {
  ctx = await startTestServer();
  ({ signToken } = await import("../src/utils/token.js"));
});

after(async () => {
  await ctx.close();
});

const createVerifiedUser = async (email) =>
  ctx.User.create({
    email,
    password: await bcrypt.hash("Password123!", 10),
    isVerified: true,
    avatarSeed: "test-seed",
  });

test("PATCH /nickname rejects profanity variants and never persists them", async () => {
  const user = await createVerifiedUser("nickname-enforcement@gecskp.ac.in");
  const token = signToken({ userId: user._id, email: user.email });

  for (const nickname of ["f_u_c_k", "fuuuck", "thayoli", "sh1t"]) {
    const res = await requestJson(ctx.baseUrl, "/nickname", {
      method: "PATCH",
      body: { nickname },
      headers: { Authorization: `Bearer ${token}` },
    });

    assert.equal(res.status, 400, nickname);
    assert.equal(
      res.body.message,
      "That name isn't allowed, please choose another",
      nickname
    );
  }

  const stored = await ctx.User.findById(user._id);
  assert.equal(stored.nickname, null);
  assert.equal(stored.nicknameNormalized, null);
});

test("an existing invalid nickname is reported as needing a change at login", async () => {
  const email = "nickname-legacy@gecskp.ac.in";
  const user = await createVerifiedUser(email);

  // Simulate an account created before the unified filter existed.
  user.nickname = "fuuuck";
  user.nicknameNormalized = "fuuuck";
  await user.save();

  const res = await requestJson(ctx.baseUrl, "/login", {
    method: "POST",
    body: { email, password: "Password123!" },
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.data.nickname, null);
  assert.equal(res.body.data.nicknameNeedsChange, true);
});
