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

test("PATCH /nickname falls back to local checks when the external profanity API fails", async () => {
  const user = await createVerifiedUser("nickname-fallback@gecskp.ac.in");
  const token = signToken({ userId: user._id, email: user.email });
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const warnings = [];

  globalThis.fetch = async (url, options) => {
    if (String(url).includes("profanity.abhix.me/check")) {
      const err = new Error("timed out");
      err.name = "TimeoutError";
      throw err;
    }
    return originalFetch(url, options);
  };
  console.warn = (...args) => warnings.push(args.join(" "));

  try {
    const res = await requestJson(ctx.baseUrl, "/nickname", {
      method: "PATCH",
      body: { nickname: "Student2004" },
      headers: { Authorization: `Bearer ${token}` },
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.message, "Nickname updated");
    assert.equal(res.body.nickname, "Student2004");

    const stored = await ctx.User.findById(user._id);
    assert.equal(stored.nickname, "Student2004");
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes("timeout"));
    assert.equal(warnings[0].includes("Student2004"), false);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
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
