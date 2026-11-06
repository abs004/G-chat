import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { startTestServer, stubGoogleVerifier, requestJson } from "./helpers/harness.js";

let ctx;

before(async () => {
  ctx = await startTestServer();
  stubGoogleVerifier(ctx, async () => {
    throw new Error("invalid token");
  });
});

after(async () => {
  await ctx.close();
});

test("POST /google is rate limited after 20 attempts per IP", async () => {
  const ip = "10.9.9.9";
  const statuses = [];

  for (let i = 0; i < 21; i += 1) {
    const res = await requestJson(ctx.baseUrl, "/google", {
      method: "POST",
      body: { idToken: "invalid" },
      headers: { "X-Forwarded-For": ip },
    });
    statuses.push(res.status);
    if (i < 20) {
      assert.equal(res.status, 401, `attempt ${i + 1} should not be limited`);
    }
  }

  assert.equal(statuses[20], 429);
});
