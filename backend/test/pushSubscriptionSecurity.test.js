import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { startTestServer, requestJson } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";
const execFileAsync = promisify(execFile);

let ctx;
let PushSubscription;
let JobRun;
let Conversation;
let webpush;
let job;
let sendMatchNotification;
let sendFriendInvitePush;
let sendFriendOnlinePush;

let originalSendNotification;
let originalConsoleLog;
let originalConsoleError;
let sentPushes = [];
let seq = 0;

const makeKeys = (seed = 1) => ({
  p256dh: Buffer.concat([Buffer.from([0x04]), Buffer.alloc(64, seed)])
    .toString("base64url"),
  auth: Buffer.alloc(16, seed).toString("base64url"),
});

const validSubscription = (label, overrides = {}) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${label}`,
  expirationTime: null,
  keys: makeKeys(1),
  ...overrides,
});

before(async () => {
  ctx = await startTestServer();

  ({ default: PushSubscription } = await import(
    "../src/models/PushSubscription.js"
  ));
  ({ default: JobRun } = await import("../src/models/JobRun.js"));
  ({ default: Conversation } = await import(
    "../src/models/Conversation.js"
  ));
  ({ default: webpush } = await import("web-push"));
  ({
    sendMatchNotification,
    sendFriendInvitePush,
    sendFriendOnlinePush,
  } = await import("../src/controllers/pushController.js"));
  job = await import("../src/jobs/primeTimeNotifier.js");

  originalSendNotification = webpush.sendNotification;
  originalConsoleLog = console.log;
  originalConsoleError = console.error;
  console.log = () => {};
  console.error = () => {};
});

after(async () => {
  webpush.sendNotification = originalSendNotification;
  console.log = originalConsoleLog;
  console.error = originalConsoleError;
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([
    PushSubscription.deleteMany({}),
    JobRun.deleteMany({}),
    Conversation.deleteMany({}),
    ctx.User.deleteMany({}),
  ]);

  sentPushes = [];
  webpush.sendNotification = async (subscription, payload, options) => {
    sentPushes.push({ subscription, payload, options });
    return { statusCode: 201 };
  };
});

const createUser = async (label = "push") => {
  seq += 1;
  return ctx.User.create({
    email: `${label}-${seq}@gecskp.ac.in`,
    password: "irrelevant",
    isVerified: true,
    nickname: `${label}${seq}`.slice(0, 20),
    nicknameNormalized: `${label}${seq}`.toLowerCase().slice(0, 20),
    avatarSeed: "test-seed",
  });
};

const tokenFor = (user) =>
  jwt.sign(
    { userId: user._id.toString(), email: user.email },
    JWT_SECRET,
    { expiresIn: "15m" }
  );

const authHeaders = (user) => ({
  Authorization: `Bearer ${tokenFor(user)}`,
});

const postSubscription = (user, subscription, { ip = "10.10.0.1" } = {}) =>
  requestJson(ctx.baseUrl, "/push/subscribe", {
    method: "POST",
    headers: {
      ...authHeaders(user),
      "X-Forwarded-For": ip,
    },
    body: { subscription },
  });

const postRawBody = (user, body, { ip = "10.10.0.2" } = {}) =>
  requestJson(ctx.baseUrl, "/push/subscribe", {
    method: "POST",
    headers: {
      ...authHeaders(user),
      "X-Forwarded-For": ip,
    },
    body,
  });

// ── Endpoint validation ──────────────────────────────────────────────────────

test("POST /push/subscribe rejects unsafe or non-allowlisted endpoints with a generic error", async (t) => {
  const cases = [
    ["http scheme", "http://fcm.googleapis.com/fcm/send/abc"],
    ["loopback IPv4", "https://127.0.0.1/push"],
    ["localhost hostname", "https://localhost/push"],
    ["link-local metadata IP", "https://169.254.169.254/latest/meta-data"],
    ["private IPv4", "https://10.0.0.5/push"],
    ["IPv6 literal", "https://[::1]/push"],
    ["credentials in URL", "https://user:pass@fcm.googleapis.com/fcm/send/abc"],
    ["suffix confusion host", "https://fcm.googleapis.com.evil.example/push"],
    ["non-443 port", "https://fcm.googleapis.com:8443/fcm/send/abc"],
    ["unlisted public host", "https://evil.example/push"],
    ["backslash authority trick", "https://fcm.googleapis.com\\@evil.example/push"],
    ["trailing dot host", "https://fcm.googleapis.com./fcm/send/abc"],
    ["whitespace in endpoint", "https://fcm.googleapis.com/fcm/send/a b"],
  ];

  let ipSuffix = 10;
  for (const [label, endpoint] of cases) {
    await t.test(label, async () => {
      const user = await createUser("bad");
      const res = await postSubscription(
        user,
        validSubscription("bad", { endpoint }),
        { ip: `10.20.0.${ipSuffix++}` }
      );

      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { message: "Invalid push subscription" });
      assert.equal(JSON.stringify(res.body).includes("evil.example"), false);
      assert.equal(JSON.stringify(res.body).includes("fcm.googleapis.com"), false);
      assert.equal(
        await PushSubscription.countDocuments({ userId: user._id }),
        0
      );
    });
  }
});

test("POST /push/subscribe accepts legitimate endpoints for every allowlisted push service", async (t) => {
  const cases = [
    ["Chrome/Android FCM", "https://fcm.googleapis.com/fcm/send/ok-1"],
    ["FCM explicit 443", "https://fcm.googleapis.com:443/fcm/send/ok-2"],
    [
      "Firefox updates",
      "https://updates.push.services.mozilla.com/wpush/v2/ok-3",
    ],
    [
      "Firefox autopush subdomain",
      "https://autopush.push.services.mozilla.com/wpush/v2/ok-4",
    ],
    ["Safari web.push.apple.com", "https://web.push.apple.com/ok-5"],
    ["Apple push subdomain", "https://abc.push.apple.com/ok-6"],
    ["Windows WNS", "https://db5p.notify.windows.com/w/?token=ok-7"],
  ];

  let index = 0;
  for (const [label, endpoint] of cases) {
    await t.test(label, async () => {
      const user = await createUser("good");
      const subscription = {
        endpoint,
        expirationTime: null,
        keys: makeKeys(1),
      };
      const res = await postSubscription(user, subscription, {
        ip: `10.30.0.${++index}`,
      });

      assert.equal(res.status, 201);
      assert.deepEqual(res.body, { message: "Subscription saved" });

      const doc = await PushSubscription.findOne({ userId: user._id }).lean();
      assert.ok(doc);
      assert.equal(doc.detached, false);
      assert.equal(doc.subscription.endpoint, endpoint);
      assert.deepEqual(doc.subscription.keys, subscription.keys);
    });
  }
});

test("POST /push/subscribe rejects malformed keys, extra fields, and oversized endpoints", async (t) => {
  const keys = makeKeys(1);
  const endpoint = "https://fcm.googleapis.com/fcm/send/fields";
  const p256dhBytes = (length, prefix = 0x04) =>
    Buffer.concat([Buffer.from([prefix]), Buffer.alloc(length - 1, 1)])
      .toString("base64url");
  const authBytes = (length) => Buffer.alloc(length, 2).toString("base64url");

  const cases = [
    ["missing subscription", {}],
    ["null subscription", { subscription: null }],
    ["array subscription", { subscription: [] }],
    ["missing endpoint", { subscription: { keys } }],
    ["non-string endpoint", { subscription: { endpoint: 123, keys } }],
    [
      "endpoint longer than 2048",
      {
        subscription: {
          endpoint: `https://fcm.googleapis.com/fcm/send/${"a".repeat(2100)}`,
          keys,
        },
      },
    ],
    [
      "p256dh decodes to 64 bytes",
      {
        subscription: {
          endpoint,
          keys: { ...keys, p256dh: p256dhBytes(64) },
        },
      },
    ],
    [
      "p256dh decodes to 66 bytes",
      {
        subscription: {
          endpoint,
          keys: { ...keys, p256dh: p256dhBytes(66) },
        },
      },
    ],
    [
      "p256dh is compressed (first byte 0x02)",
      {
        subscription: {
          endpoint,
          keys: { ...keys, p256dh: p256dhBytes(65, 0x02) },
        },
      },
    ],
    [
      "p256dh has invalid base64url characters",
      {
        subscription: {
          endpoint,
          keys: { ...keys, p256dh: "not*base64url" },
        },
      },
    ],
    [
      "auth decodes to 15 bytes",
      {
        subscription: {
          endpoint,
          keys: { ...keys, auth: authBytes(15) },
        },
      },
    ],
    [
      "auth decodes to 17 bytes",
      {
        subscription: {
          endpoint,
          keys: { ...keys, auth: authBytes(17) },
        },
      },
    ],
    [
      "auth has invalid base64url characters",
      {
        subscription: {
          endpoint,
          keys: { ...keys, auth: "!!!!" },
        },
      },
    ],
    [
      "auth missing",
      {
        subscription: {
          endpoint,
          keys: { p256dh: keys.p256dh },
        },
      },
    ],
    [
      "keys missing",
      {
        subscription: { endpoint },
      },
    ],
    [
      "keys is not an object",
      {
        subscription: { endpoint, keys: "nope" },
      },
    ],
    [
      "p256dh missing",
      {
        subscription: {
          endpoint,
          keys: { auth: keys.auth },
        },
      },
    ],
    [
      "p256dh oversized",
      {
        subscription: {
          endpoint,
          keys: { ...keys, p256dh: "A".repeat(200) },
        },
      },
    ],
    [
      "auth oversized",
      {
        subscription: {
          endpoint,
          keys: { ...keys, auth: "A".repeat(200) },
        },
      },
    ],
    [
      "expirationTime is a string",
      {
        subscription: { endpoint, keys, expirationTime: "never" },
      },
    ],
    [
      "expirationTime is negative",
      {
        subscription: { endpoint, keys, expirationTime: -1 },
      },
    ],
    [
      "unknown top-level field",
      {
        subscription: {
          endpoint,
          keys,
          extra: "must-not-be-stored",
        },
      },
    ],
    [
      "unknown keys field",
      {
        subscription: {
          endpoint,
          keys: { ...keys, extra: "must-not-be-stored" },
        },
      },
    ],
  ];

  let ipSuffix = 10;
  for (const [label, body] of cases) {
    await t.test(label, async () => {
      const user = await createUser("fields");
      const res = await postRawBody(user, body, {
        ip: `10.40.0.${ipSuffix++}`,
      });

      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { message: "Invalid push subscription" });
      assert.equal(JSON.stringify(res.body).includes("must-not-be-stored"), false);
      assert.equal(
        await PushSubscription.countDocuments({ userId: user._id }),
        0
      );
    });
  }
});

test("POST /push/subscribe rejects a 10 KB endpoint body without echoing it", async () => {
  const user = await createUser("bigbody");
  const hugeEndpoint = `https://fcm.googleapis.com/fcm/send/${"z".repeat(10000)}`;

  const res = await postSubscription(
    user,
    validSubscription("huge", { endpoint: hugeEndpoint }),
    { ip: "10.50.0.1" }
  );

  assert.equal(res.status, 413);
  assert.deepEqual(res.body, { message: "Request body too large" });
  assert.equal(JSON.stringify(res.body).includes("zzzz"), false);
  assert.equal(
    await PushSubscription.countDocuments({ userId: user._id }),
    0
  );
});

test("malformed JSON on /push/subscribe returns a generic error without echoing the body", async () => {
  const user = await createUser("badjson");
  const res = await fetch(`${ctx.baseUrl}/push/subscribe`, {
    method: "POST",
    headers: {
      ...authHeaders(user),
      "Content-Type": "application/json",
      "X-Forwarded-For": "10.52.0.1",
    },
    body: '{"subscription":{"endpoint":"https://evil.example/broken"',
  });
  const body = await res.json();

  assert.equal(res.status, 400);
  assert.deepEqual(body, { message: "Invalid push subscription" });
  assert.equal(JSON.stringify(body).includes("evil.example"), false);
  assert.equal(
    await PushSubscription.countDocuments({ userId: user._id }),
    0
  );
});

test("an invalid re-subscribe leaves the existing stored subscription untouched", async () => {
  const user = await createUser("keep");
  const original = validSubscription("keep-original");

  assert.equal(
    (await postSubscription(user, original, { ip: "10.51.0.1" })).status,
    201
  );

  const rejected = await postSubscription(
    user,
    { ...original, endpoint: "https://evil.example/push" },
    { ip: "10.51.0.1" }
  );
  assert.equal(rejected.status, 400);
  assert.deepEqual(rejected.body, { message: "Invalid push subscription" });

  const doc = await PushSubscription.findOne({ userId: user._id }).lean();
  assert.equal(doc.detached, false);
  assert.equal(doc.subscription.endpoint, original.endpoint);
  assert.deepEqual(doc.subscription.keys, original.keys);
});

// ── Rate limiting ────────────────────────────────────────────────────────────

test("POST /push/subscribe rate limits per account", async () => {
  const user = await createUser("acctlimit");
  const ip = "10.60.0.1";

  for (let attempt = 1; attempt <= 30; attempt += 1) {
    const res = await postSubscription(
      user,
      validSubscription(`acct-${attempt}`),
      { ip }
    );
    assert.equal(res.status, 201, `attempt ${attempt} should be allowed`);
  }

  const limited = await postSubscription(user, validSubscription("acct-31"), {
    ip,
  });
  assert.equal(limited.status, 429);
  assert.equal(typeof limited.body.message, "string");
  assert.equal(limited.body.stack, undefined);
  assert.equal(JSON.stringify(limited.body).includes("fcm.googleapis.com"), false);
});

test("POST /push/subscribe rate limits per IP above the account cap", async () => {
  const allowedCount = 300;
  const users = await ctx.User.insertMany(
    Array.from({ length: allowedCount + 1 }, (_, i) => ({
      email: `ip-limit-${i}@gecskp.ac.in`,
      password: "irrelevant",
      isVerified: true,
    }))
  );
  const ip = "10.61.0.1";

  for (let i = 0; i < allowedCount; i += 1) {
    const res = await postSubscription(
      users[i],
      validSubscription(`ip-limit-${i}`),
      { ip }
    );
    assert.equal(res.status, 201, `request ${i + 1} should be allowed`);
  }

  const limited = await postSubscription(
    users[allowedCount],
    validSubscription("ip-limit-over"),
    { ip }
  );
  assert.equal(limited.status, 429);
  assert.equal(typeof limited.body.message, "string");
  assert.equal(limited.body.stack, undefined);
});

// ── Endpoint ownership ───────────────────────────────────────────────────────

test("another account cannot take over a stored endpoint using different keys", async () => {
  const victim = await createUser("victim");
  const attacker = await createUser("attacker");
  const endpoint = "https://fcm.googleapis.com/fcm/send/shared-takeover";
  const victimSubscription = {
    endpoint,
    expirationTime: null,
    keys: makeKeys(1),
  };

  assert.equal(
    (
      await postSubscription(victim, victimSubscription, {
        ip: "10.70.0.1",
      })
    ).status,
    201
  );

  const attempt = await postSubscription(
    attacker,
    { endpoint, expirationTime: null, keys: makeKeys(2) },
    { ip: "10.70.0.2" }
  );

  assert.equal(attempt.status, 400);
  assert.deepEqual(attempt.body, { message: "Invalid push subscription" });
  assert.equal(JSON.stringify(attempt.body).includes("shared-takeover"), false);

  const victimDoc = await PushSubscription.findOne({
    userId: victim._id,
  }).lean();
  assert.equal(victimDoc.detached, false);
  assert.equal(victimDoc.subscription.endpoint, endpoint);
  assert.deepEqual(victimDoc.subscription.keys, victimSubscription.keys);
  assert.equal(
    await PushSubscription.countDocuments({ userId: attacker._id }),
    0
  );
});

test("the same browser subscription still moves between accounts without overwriting the previous owner", async () => {
  const first = await createUser("sharedfirst");
  const second = await createUser("sharedsecond");
  const shared = {
    endpoint: "https://fcm.googleapis.com/fcm/send/shared-device",
    expirationTime: null,
    keys: makeKeys(3),
  };

  assert.equal(
    (await postSubscription(first, shared, { ip: "10.71.0.1" })).status,
    201
  );
  await PushSubscription.updateOne(
    { userId: first._id },
    { $set: { pausedForever: true } }
  );

  const secondSave = await postSubscription(second, shared, {
    ip: "10.71.0.2",
  });
  assert.equal(secondSave.status, 201);
  assert.deepEqual(secondSave.body, { message: "Subscription saved" });

  const firstDoc = await PushSubscription.findOne({
    userId: first._id,
  }).lean();
  assert.equal(firstDoc.userId.toString(), first._id.toString());
  assert.equal(firstDoc.detached, true);
  assert.equal(firstDoc.pausedForever, true);
  assert.deepEqual(firstDoc.subscription.keys, shared.keys);
  assert.equal(firstDoc.subscription.endpoint, shared.endpoint);

  const secondDoc = await PushSubscription.findOne({
    userId: second._id,
  }).lean();
  assert.equal(secondDoc.detached, false);
  assert.deepEqual(secondDoc.subscription.keys, shared.keys);

  const reattach = await postSubscription(first, shared, { ip: "10.71.0.1" });
  assert.equal(reattach.status, 201);

  const secondAfter = await PushSubscription.findOne({
    userId: second._id,
  }).lean();
  assert.equal(secondAfter.detached, true);
});

// ── Stored endpoint re-validation at every send site ────────────────────────

const insertStoredSubscription = async (user, endpoint) =>
  PushSubscription.create({
    userId: user._id,
    subscription: {
      endpoint,
      expirationTime: null,
      keys: makeKeys(1),
    },
    detached: false,
  });

test("sendMatchNotification detaches and skips a stored subscription with a disallowed endpoint", async () => {
  const user = await createUser("matchstored");
  const stored = await insertStoredSubscription(
    user,
    "https://evil.example/match"
  );

  await sendMatchNotification(new ctx.mongoose.Types.ObjectId());

  assert.equal(sentPushes.length, 0);
  const after = await PushSubscription.findById(stored._id).lean();
  assert.equal(after.detached, true);
});

test("sendFriendInvitePush detaches and skips a stored subscription with a disallowed endpoint", async () => {
  const user = await createUser("invitestored");
  const stored = await insertStoredSubscription(
    user,
    "https://127.0.0.1/invite"
  );

  const sent = await sendFriendInvitePush(
    user._id,
    "Inviter",
    new ctx.mongoose.Types.ObjectId()
  );

  assert.equal(sent, false);
  assert.equal(sentPushes.length, 0);
  const after = await PushSubscription.findById(stored._id).lean();
  assert.equal(after.detached, true);
});

test("sendFriendOnlinePush detaches and skips a stored subscription with a disallowed endpoint", async () => {
  const user = await createUser("onlinestored");
  const stored = await insertStoredSubscription(
    user,
    "https://10.0.0.5/online"
  );

  const sent = await sendFriendOnlinePush(user._id);

  assert.equal(sent, false);
  assert.equal(sentPushes.length, 0);
  const after = await PushSubscription.findById(stored._id).lean();
  assert.equal(after.detached, true);
});

test("sendPrimeTimeToUser detaches and skips a stored subscription with a disallowed endpoint", async () => {
  const user = await createUser("primestored");
  const stored = await insertStoredSubscription(
    user,
    "https://user:pass@fcm.googleapis.com/fcm/send/x"
  );

  const result = await sendPrimeTimeToUserForTest(user._id);

  assert.equal(result.sent, false);
  assert.equal(sentPushes.length, 0);
  const after = await PushSubscription.findById(stored._id).lean();
  assert.equal(after.detached, true);
});

test("runPrimeTimeOnce detaches and skips a stored subscription with a disallowed endpoint", async () => {
  const user = await createUser("primejobstored");
  const stored = await insertStoredSubscription(
    user,
    "https://fcm.googleapis.com.evil.example/prime"
  );

  const result = await job.runPrimeTimeOnce(
    new Date("2026-01-15T14:30:00.000Z")
  );

  assert.equal(result.ran, true);
  assert.equal(result.sent, 0);
  assert.equal(sentPushes.length, 0);
  const after = await PushSubscription.findById(stored._id).lean();
  assert.equal(after.detached, true);
});

test("valid stored endpoints still send with a finite outbound timeout", async () => {
  const user = await createUser("timeoutcheck");
  const valid = await insertStoredSubscription(
    user,
    "https://updates.push.services.mozilla.com/wpush/v2/timeout"
  );

  const inviteSent = await sendFriendInvitePush(
    user._id,
    "Inviter",
    new ctx.mongoose.Types.ObjectId()
  );
  assert.equal(inviteSent, true);
  assert.equal(sentPushes.length, 1);
  assert.ok(
    Number.isFinite(sentPushes[0].options?.timeout) &&
      sentPushes[0].options.timeout > 0
  );

  sentPushes = [];
  const onlineSent = await sendFriendOnlinePush(user._id);
  assert.equal(onlineSent, true);
  assert.ok(
    Number.isFinite(sentPushes[0].options?.timeout) &&
      sentPushes[0].options.timeout > 0
  );

  sentPushes = [];
  await sendMatchNotification(new ctx.mongoose.Types.ObjectId());
  assert.equal(sentPushes.length, 1);
  assert.ok(
    Number.isFinite(sentPushes[0].options?.timeout) &&
      sentPushes[0].options.timeout > 0
  );

  sentPushes = [];
  await sendPrimeTimeToUserForTest(user._id);
  assert.equal(sentPushes.length, 1);
  assert.ok(
    Number.isFinite(sentPushes[0].options?.timeout) &&
      sentPushes[0].options.timeout > 0
  );

  sentPushes = [];
  await JobRun.deleteMany({});
  const primeResult = await job.runPrimeTimeOnce(
    new Date("2026-01-15T14:30:00.000Z")
  );
  assert.equal(primeResult.sent, 1);
  assert.ok(
    Number.isFinite(sentPushes[0].options?.timeout) &&
      sentPushes[0].options.timeout > 0
  );

  const unchanged = await PushSubscription.findById(valid._id).lean();
  assert.equal(unchanged.detached, false);
});

async function sendPrimeTimeToUserForTest(userId) {
  return job.sendPrimeTimeToUser(userId);
}

// ── Config extension ─────────────────────────────────────────────────────────

test("PUSH_ALLOWED_ENDPOINT_HOSTS extends the default allowlisted hosts", async () => {
  const envUrl = pathToFileURL(path.resolve("src/config/env.js")).href;
  const code = `
    for (const [key, value] of Object.entries({
      MONGO_URI: "mongodb://127.0.0.1:27017/test",
      JWT_SECRET: "x",
      REFRESH_TOKEN_SECRET: "x",
      CLIENT_ORIGIN: "http://localhost:5173",
      MESSAGE_ENCRYPTION_KEY: "0".repeat(64),
      BREVO_API_KEY: "x",
      ADMIN_EMAIL: "admin@example.com",
      VAPID_PUBLIC_KEY: "x",
      VAPID_PRIVATE_KEY: "y",
      VAPID_EMAIL: "mailto:test@example.com",
      PUSH_ALLOWED_ENDPOINT_HOSTS: "custom.push.example.test, 127.0.0.1, http://bad.example, localhost, .other.example"
    })) process.env[key] = value;
    const { default: env } = await import(${JSON.stringify(envUrl)});
    console.log(JSON.stringify(env.PUSH_ALLOWED_ENDPOINT_HOSTS));
  `;

  const { stdout } = await execFileAsync(
    process.execPath,
    ["--input-type=module", "-e", code],
    { cwd: process.cwd() }
  );

  const hosts = JSON.parse(stdout.trim());
  assert.ok(hosts.includes("fcm.googleapis.com"));
  assert.ok(hosts.includes("push.services.mozilla.com"));
  assert.ok(hosts.includes("push.apple.com"));
  assert.ok(hosts.includes("notify.windows.com"));
  assert.ok(hosts.includes("custom.push.example.test"));
  assert.ok(hosts.includes("other.example"));
  assert.equal(hosts.includes("127.0.0.1"), false);
  assert.equal(hosts.includes("localhost"), false);
  assert.equal(hosts.includes("bad.example"), false);
});
