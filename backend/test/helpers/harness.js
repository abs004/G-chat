/**
 * Shared integration-test harness.
 *
 * Every test file runs in its own Node process, so setting process.env here
 * (before the app modules are imported) is safe.
 */
import { MongoMemoryServer } from "mongodb-memory-server";

const VAPID_PUBLIC_KEY =
  "BFNmEPdErz9LtrlnhNzFy0Yl2Osuncj0dP3emv30Pz52ncbx57212sFtXqstBRCyXOru-ekJJN5IZSQmVHLzHpo";
const VAPID_PRIVATE_KEY =
  "CwHdhEMskhw-g9Y5RAs5cUJNhNYsI85kfoUy5vB83J0";

export const setBaseEnv = (overrides = {}) => {
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "test-jwt-secret";
  process.env.JWT_EXPIRES_IN = "15m";
  process.env.REFRESH_TOKEN_SECRET = "test-refresh-secret";
  process.env.CLIENT_ORIGIN = "http://localhost:5173";
  process.env.MESSAGE_ENCRYPTION_KEY = "0".repeat(64);
  process.env.BREVO_API_KEY = "test-brevo-key";
  process.env.EMAIL_FROM = "noreply@example.com";
  process.env.ADMIN_EMAIL = "admin@example.com";
  process.env.VAPID_PUBLIC_KEY = VAPID_PUBLIC_KEY;
  process.env.VAPID_PRIVATE_KEY = VAPID_PRIVATE_KEY;
  process.env.VAPID_EMAIL = "mailto:test@example.com";
  process.env.APP_URL = "http://localhost:5173";
  process.env.GOOGLE_CLIENT_ID = "test-google-client-id.apps.googleusercontent.com";
  process.env.GOOGLE_REQUIRE_HD = "true";
  Object.assign(process.env, overrides);
};

/**
 * Starts mongodb-memory-server, the real Express app on an ephemeral port and
 * returns handles used by the suite.
 */
export const startTestServer = async (envOverrides = {}) => {
  setBaseEnv(envOverrides);

  const mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri();

  const mongoose = (await import("mongoose")).default;
  await mongoose.connect(process.env.MONGO_URI);

  const { default: createApp } = await import("../../src/app.js");
  const { default: User } = await import("../../src/models/User.js");
  const googleAuth = (await import("../../src/services/googleAuth.js")).default;

  // Make sure the partial unique indexes (email, googleId, nickname) exist.
  await User.init();

  const app = createApp();
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    app,
    server,
    mongoose,
    User,
    googleAuth,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await mongoose.disconnect();
      await mongod.stop();
    },
  };
};

/** Replaces the single seam the Google flow depends on. */
export const stubGoogleVerifier = (ctx, implementation) => {
  ctx.googleAuth.verifyGoogleIdToken = implementation;
};

/** Small fetch wrapper returning { status, body }. */
export const requestJson = async (baseUrl, path, { method = "GET", body, headers } = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
};

/** Builds the payload a stubbed Google verifier returns. */
export const googleIdentity = ({
  sub = "google-sub-1",
  email = "student@gecskp.ac.in",
  emailVerified = true,
  hd = "gecskp.ac.in",
} = {}) => ({ sub, email, emailVerified, hd });
