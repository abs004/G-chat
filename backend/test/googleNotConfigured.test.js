import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { startTestServer, requestJson } from "./helpers/harness.js";

let ctx;

before(async () => {
  // Deliberately omit GOOGLE_CLIENT_ID: the server must still start.
  ctx = await startTestServer({ GOOGLE_CLIENT_ID: "" });
});

after(async () => {
  await ctx.close();
});

test("missing GOOGLE_CLIENT_ID returns 503 without crashing the server", async () => {
  const health = await requestJson(ctx.baseUrl, "/");
  assert.equal(health.status, 200);

  const res = await requestJson(ctx.baseUrl, "/google", {
    method: "POST",
    body: { idToken: "anything" },
  });
  assert.equal(res.status, 503);
  assert.deepEqual(res.body, {
    success: false,
    message: "Google sign-in is not configured",
  });

  // The rest of the auth surface is still alive.
  const forgot = await requestJson(ctx.baseUrl, "/forgot-password", {
    method: "POST",
    body: { email: "nobody@gecskp.ac.in" },
  });
  assert.equal(forgot.status, 200);
});
