import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

import { requestJson, startTestServer } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";
const AT_NOON_IST = "2026-01-15T06:30:00.000Z"; // 12:00 IST

let ctx;
let PushSubscription;
let ThreadMessage;
let webpush;
let pushPause;
let presence;
let notifier;
let registerThreadHandlers;
let resetThreadRateLimits;
let encryptMessage;
let config;

let sentPushes = [];
let logs = [];
let seq = 0;
let socketSeq = 0;
let originalSendNotification;
let originalConsoleLog;
let originalConsoleError;

before(async () => {
  ctx = await startTestServer();

  ({ default: PushSubscription } = await import(
    "../src/models/PushSubscription.js"
  ));
  ({ default: ThreadMessage } = await import("../src/models/ThreadMessage.js"));
  ({ default: webpush } = await import("web-push"));
  pushPause = await import("../src/services/pushPause.js");
  presence = await import("../src/sockets/presence.js");
  notifier = await import("../src/services/threadPushNotifier.js");
  ({ default: registerThreadHandlers, resetThreadRateLimits } = await import(
    "../src/sockets/threadHandler.js"
  ));
  ({ encryptMessage } = await import("../src/utils/crypto.js"));
  config = await import("../src/config/thread.js");

  originalSendNotification = webpush.sendNotification;
  originalConsoleLog = console.log;
  originalConsoleError = console.error;
  console.log = (...args) => logs.push(args.join(" "));
  console.error = (...args) => logs.push(args.join(" "));
});

after(async () => {
  webpush.sendNotification = originalSendNotification;
  console.log = originalConsoleLog;
  console.error = originalConsoleError;
  pushPause.resetNowProvider();
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([
    PushSubscription.deleteMany({}),
    ThreadMessage.deleteMany({}),
    ctx.User.deleteMany({}),
  ]);

  sentPushes = [];
  logs = [];
  pushPause.setNowProvider(() => new Date(AT_NOON_IST));
  webpush.sendNotification = async (subscription, payload, options) => {
    sentPushes.push({ subscription, payload, options });
    return { statusCode: 201 };
  };
  resetThreadRateLimits();
});

const VALID_P256DH = Buffer.concat([
  Buffer.from([0x04]),
  Buffer.alloc(64, 1),
]).toString("base64url");
const VALID_AUTH = Buffer.alloc(16, 2).toString("base64url");

const fakeSubscription = (label) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${label}`,
  keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
});

const createUser = async (label, overrides = {}) => {
  seq += 1;
  const nickname = `tp${seq}`;
  return ctx.User.create({
    email: `${label}-${seq}@gecskp.ac.in`,
    password: "irrelevant",
    isVerified: true,
    nickname,
    nicknameNormalized: nickname.toLowerCase(),
    avatarSeed: "test-seed",
    ...overrides,
  });
};

const subscribe = (user, label, overrides = {}) =>
  PushSubscription.create({
    userId: user._id,
    subscription: fakeSubscription(label),
    detached: false,
    ...overrides,
  });

const createMessage = async (sender, overrides = {}) => {
  const { content = "top secret body", ...rest } = overrides;
  return ThreadMessage.create({
    sender: sender._id,
    nickname: sender.nickname,
    avatarSeed: sender.avatarSeed || "test-seed",
    avatarOptions: {},
    content: encryptMessage(content),
    type: "text",
    ...rest,
  });
};

const authHeaders = (user) => ({
  Authorization: `Bearer ${jwt.sign(
    { userId: user._id.toString(), email: user.email },
    JWT_SECRET,
    { expiresIn: "15m" }
  )}`,
});

const makeRoomIo = (userIds = []) => ({
  in(room) {
    return {
      fetchSockets: async () =>
        room === "thread"
          ? userIds.map((id) => ({ userId: id.toString() }))
          : [],
    };
  },
});

const setNow = (iso) => {
  const instant = new Date(iso);
  pushPause.setNowProvider(() => instant);
  return instant;
};

const payloadOf = (push) => JSON.parse(push.payload);

const sentLabels = () =>
  sentPushes
    .map((push) => push.subscription.endpoint.split("/").at(-1))
    .sort();

test("profile exposes Campus Thread setting, defaults legacy users to ON, validates and persists", async () => {
  const user = await createUser("profile");
  assert.equal(user.threadNotifications, true);

  const initial = await requestJson(ctx.baseUrl, "/profile", {
    headers: authHeaders(user),
  });
  assert.equal(initial.status, 200);
  assert.equal(initial.body.data.threadNotifications, true);

  const optedOut = await requestJson(ctx.baseUrl, "/profile", {
    method: "PATCH",
    headers: authHeaders(user),
    body: { threadNotifications: false },
  });
  assert.equal(optedOut.status, 200);
  assert.equal(optedOut.body.data.threadNotifications, false);

  const stored = await ctx.User.findById(user._id).lean();
  assert.equal(stored.threadNotifications, false);

  const reread = await requestJson(ctx.baseUrl, "/profile", {
    headers: authHeaders(user),
  });
  assert.equal(reread.body.data.threadNotifications, false);

  for (const invalid of ["false", 0, 1, null, {}]) {
    const rejected = await requestJson(ctx.baseUrl, "/profile", {
      method: "PATCH",
      headers: authHeaders(user),
      body: { threadNotifications: invalid },
    });
    assert.equal(rejected.status, 400);
    assert.equal(
      rejected.body.message,
      "threadNotifications must be true or false"
    );
  }

  const stillOff = await ctx.User.findById(user._id).lean();
  assert.equal(stillOff.threadNotifications, false);

  const optedIn = await requestJson(ctx.baseUrl, "/profile", {
    method: "PATCH",
    headers: authHeaders(user),
    body: { threadNotifications: true },
  });
  assert.equal(optedIn.status, 200);
  assert.equal(optedIn.body.data.threadNotifications, true);

  // Simulate an older document that predates the field.
  const legacy = await createUser("legacy-profile");
  await ctx.User.collection.updateOne(
    { _id: legacy._id },
    { $unset: { threadNotifications: "" } }
  );
  const legacyRead = await requestJson(ctx.baseUrl, "/profile", {
    headers: authHeaders(legacy),
  });
  assert.equal(legacyRead.status, 200);
  assert.equal(legacyRead.body.data.threadNotifications, true);
});

test("legacy missing setting is ON, explicit opt-out is skipped, explicit opt-in sends", async () => {
  const sender = await createUser("sender");
  const legacy = await createUser("legacy-on");
  const optedOut = await createUser("opted-out", { threadNotifications: false });
  const optedIn = await createUser("opted-in", { threadNotifications: true });

  await ctx.User.collection.updateOne(
    { _id: legacy._id },
    { $unset: { threadNotifications: "" } }
  );

  await Promise.all([
    subscribe(sender, "sender"),
    subscribe(legacy, "legacy-on"),
    subscribe(optedOut, "opted-out"),
    subscribe(optedIn, "opted-in"),
  ]);

  const message = await createMessage(sender);
  const result = await notifier.notifyThreadMessagePush(message._id, {
    at: new Date(AT_NOON_IST),
  });

  assert.equal(result.sent, 2);
  assert.deepEqual(sentLabels(), ["legacy-on", "opted-in"]);
});

test("recipient query excludes all ineligible users and keeps active legacy/expired exceptions", async () => {
  const at = new Date(AT_NOON_IST);
  const future = new Date(at.getTime() + 60 * 60 * 1000);
  const past = new Date(at.getTime() - 60 * 60 * 1000);

  const sender = await createUser("elig-sender");
  const legacy = await createUser("elig-legacy");
  const explicit = await createUser("elig-explicit", {
    threadNotifications: true,
  });
  const optedOut = await createUser("elig-opt-out", {
    threadNotifications: false,
  });
  const detached = await createUser("elig-detached");
  const pausedForever = await createUser("elig-paused-forever");
  const pausedTimed = await createUser("elig-paused-timed");
  const pausedExpired = await createUser("elig-paused-expired");
  const threadBanned = await createUser("elig-thread-banned", {
    threadBanned: true,
  });
  const mutedFuture = await createUser("elig-muted-future", {
    threadMutedUntil: future,
  });
  const mutedPast = await createUser("elig-muted-past", {
    threadMutedUntil: past,
  });
  const appBannedPermanent = await createUser("elig-banned-permanent", {
    isBanned: true,
    banExpiresAt: null,
  });
  const appBannedFuture = await createUser("elig-banned-future", {
    isBanned: true,
    banExpiresAt: future,
  });
  const appBannedExpired = await createUser("elig-banned-expired", {
    isBanned: true,
    banExpiresAt: past,
  });
  const inRoom = await createUser("elig-in-room");
  const noSubscription = await createUser("elig-no-sub");

  await ctx.User.collection.updateOne(
    { _id: legacy._id },
    { $unset: { threadNotifications: "" } }
  );

  await Promise.all([
    subscribe(sender, "sender"),
    subscribe(legacy, "legacy"),
    subscribe(explicit, "explicit"),
    subscribe(optedOut, "opt-out"),
    subscribe(detached, "detached", { detached: true }),
    subscribe(pausedForever, "paused-forever", { pausedForever: true }),
    subscribe(pausedTimed, "paused-timed", {
      pausedUntil: future,
    }),
    subscribe(pausedExpired, "paused-expired", {
      pausedUntil: past,
    }),
    subscribe(threadBanned, "thread-banned"),
    subscribe(mutedFuture, "muted-future"),
    subscribe(mutedPast, "muted-past"),
    subscribe(appBannedPermanent, "banned-permanent"),
    subscribe(appBannedFuture, "banned-future"),
    subscribe(appBannedExpired, "banned-expired"),
    subscribe(inRoom, "in-room"),
    // Orphan subscription whose user document no longer exists.
    PushSubscription.create({
      userId: new mongoose.Types.ObjectId(),
      subscription: fakeSubscription("orphan"),
    }),
  ]);

  assert.ok(noSubscription);

  const message = await createMessage(sender);
  const result = await notifier.notifyThreadMessagePush(message._id, {
    at,
    io: makeRoomIo([inRoom._id]),
  });

  assert.equal(result.sent, 5);
  assert.deepEqual(sentLabels(), [
    "banned-expired",
    "explicit",
    "legacy",
    "muted-past",
    "paused-expired",
  ]);
});

test("online users elsewhere skip regular pushes but receive announcements; offline users receive both", async () => {
  const sender = await createUser("online-sender");
  const online = await createUser("online-elsewhere");
  const offline = await createUser("offline-recipient");
  const inRoom = await createUser("online-in-room");
  const socketId = "thread-push-online-elsewhere";
  await Promise.all([
    subscribe(online, "online-elsewhere"),
    subscribe(offline, "offline-recipient"),
    subscribe(inRoom, "online-in-room"),
  ]);
  presence.addUserSocket(online._id.toString(), socketId);

  try {
    const io = makeRoomIo([inRoom._id]);
    const at = new Date(AT_NOON_IST);

    const regular = await createMessage(sender, { content: "regular" });
    const regularResult = await notifier.notifyThreadMessagePush(regular._id, {
      at,
      io,
    });
    assert.equal(regularResult.sent, 1);
    assert.deepEqual(sentLabels(), ["offline-recipient"]);
    sentPushes = [];

    const announcement = await createMessage(sender, {
      postedInAdminOnly: true,
    });
    const announcementResult = await notifier.notifyThreadMessagePush(
      announcement._id,
      { at, io }
    );
    assert.equal(announcementResult.sent, 2);
    assert.deepEqual(sentLabels(), [
      "offline-recipient",
      "online-elsewhere",
    ]);
    assert.ok(
      sentPushes.every(
        (push) =>
          payloadOf(push).body === "New announcement in Campus Thread"
      )
    );
  } finally {
    presence.removeUserSocket(online._id.toString(), socketId);
  }
});

test("presence lookup failure falls back to sending regular pushes", async () => {
  const sender = await createUser("presence-fail-sender");
  const online = await createUser("presence-fail-online");
  const offline = await createUser("presence-fail-offline");
  const socketId = "thread-push-presence-failure";
  await Promise.all([
    subscribe(online, "presence-fail-online"),
    subscribe(offline, "presence-fail-offline"),
  ]);
  presence.addUserSocket(online._id.toString(), socketId);

  try {
    const message = await createMessage(sender);
    const result = await notifier.notifyThreadMessagePush(message._id, {
      at: new Date(AT_NOON_IST),
      io: makeRoomIo([]),
      onlineCheck: () => {
        throw new Error("PRESENCE_SECRET_FAILURE");
      },
    });

    assert.equal(result.sent, 2);
    assert.deepEqual(sentLabels(), [
      "presence-fail-offline",
      "presence-fail-online",
    ]);
    const joinedLogs = logs.join("\n");
    assert.ok(joinedLogs.includes("[ThreadPush] presence lookup failed"));
    assert.ok(joinedLogs.includes("error=Error"));
    assert.equal(joinedLogs.includes("PRESENCE_SECRET_FAILURE"), false);
  } finally {
    presence.removeUserSocket(online._id.toString(), socketId);
  }
});

test("normal cooldown is durable, atomic across concurrent sends and survives restart", async () => {
  const sender = await createUser("cooldown-sender");
  const recipient = await createUser("cooldown-recipient");
  await subscribe(recipient, "cooldown-recipient");

  const at0 = new Date(AT_NOON_IST);
  const msg1 = await createMessage(sender, { content: "first" });
  const first = await notifier.notifyThreadMessagePush(msg1._id, { at: at0 });

  assert.equal(first.sent, 1);
  assert.equal(sentPushes.length, 1);

  const stored = await PushSubscription.findOne({ userId: recipient._id }).lean();
  assert.equal(stored.lastThreadPushAt.getTime(), at0.getTime());

  const msg2 = await createMessage(sender, { content: "second" });
  const tooSoon = await notifier.notifyThreadMessagePush(msg2._id, {
    at: new Date(at0.getTime() + 10 * 60 * 1000),
  });
  assert.equal(tooSoon.sent, 0);
  assert.equal(tooSoon.reason, "cooldown");
  assert.equal(sentPushes.length, 1);

  // A fresh module instance has no in-memory state: the DB timestamp blocks it.
  const fresh = await import(
    `../src/services/threadPushNotifier.js?restart=${Date.now()}`
  );
  const afterRestart = await fresh.notifyThreadMessagePush(msg2._id, {
    at: new Date(at0.getTime() + 20 * 60 * 1000),
  });
  assert.equal(afterRestart.sent, 0);
  assert.equal(afterRestart.reason, "cooldown");
  assert.equal(sentPushes.length, 1);

  // Exactly one cooldown later it may send again.
  const at30 = new Date(at0.getTime() + config.THREAD_PUSH_COOLDOWN);
  const allowed = await notifier.notifyThreadMessagePush(msg2._id, {
    at: at30,
  });
  assert.equal(allowed.sent, 1);
  assert.equal(sentPushes.length, 2);

  const updated = await PushSubscription.findOne({ userId: recipient._id }).lean();
  assert.equal(updated.lastThreadPushAt.getTime(), at30.getTime());
});

test("concurrent messages claim the cooldown atomically for each recipient", async () => {
  const sender = await createUser("atomic-sender");
  const recipient = await createUser("atomic-recipient");
  await subscribe(recipient, "atomic-recipient");

  const at = new Date(AT_NOON_IST);
  const msgA = await createMessage(sender, { content: "A" });
  const msgB = await createMessage(sender, { content: "B" });

  const [a, b] = await Promise.all([
    notifier.notifyThreadMessagePush(msgA._id, { at }),
    notifier.notifyThreadMessagePush(msgB._id, { at }),
  ]);

  assert.equal(a.sent + b.sent, 1);
  assert.equal(sentPushes.length, 1);

  const stored = await PushSubscription.findOne({ userId: recipient._id }).lean();
  assert.equal(stored.lastThreadPushAt.getTime(), at.getTime());
});

test("quiet hours skip without deferring and allow sending when they end or are disabled", async () => {
  assert.equal(config.THREAD_PUSH_COOLDOWN, 30 * 60 * 1000);
  assert.equal(config.THREAD_PUSH_ANNOUNCEMENT_COOLDOWN, 5 * 60 * 1000);
  assert.equal(config.THREAD_PUSH_QUIET_START, "23:00");
  assert.equal(config.THREAD_PUSH_QUIET_END, "07:00");

  assert.equal(
    notifier.isThreadPushQuietHours(new Date("2026-01-15T17:29:00.000Z")), // 22:59 IST
    false
  );
  assert.equal(
    notifier.isThreadPushQuietHours(new Date("2026-01-15T17:30:00.000Z")), // 23:00 IST
    true
  );
  assert.equal(
    notifier.isThreadPushQuietHours(new Date("2026-01-15T20:30:00.000Z")), // 02:00 IST
    true
  );
  assert.equal(
    notifier.isThreadPushQuietHours(new Date("2026-01-16T01:29:00.000Z")), // 06:59 IST
    true
  );
  assert.equal(
    notifier.isThreadPushQuietHours(new Date("2026-01-16T01:30:00.000Z")), // 07:00 IST
    false
  );

  // Equal start/end disables quiet hours entirely.
  assert.equal(
    notifier.isThreadPushQuietHours(
      new Date("2026-01-15T20:30:00.000Z"),
      "23:00",
      "23:00"
    ),
    false
  );
  assert.equal(
    notifier.isThreadPushQuietHours(
      new Date("2026-01-15T20:30:00.000Z"),
      "00:00",
      "00:00"
    ),
    false
  );
  // Custom same-day window.
  assert.equal(
    notifier.isThreadPushQuietHours(
      new Date("2026-01-15T04:00:00.000Z"), // 09:30 IST
      "09:00",
      "10:00"
    ),
    true
  );

  const sender = await createUser("quiet-sender");
  const recipient = await createUser("quiet-recipient");
  const subscription = await subscribe(recipient, "quiet-recipient");
  const message = await createMessage(sender);

  const quietAt = new Date("2026-01-15T18:00:00.000Z"); // 23:30 IST
  const quiet = await notifier.notifyThreadMessagePush(message._id, {
    at: quietAt,
  });
  assert.equal(quiet.sent, 0);
  assert.equal(quiet.reason, "quiet-hours");
  assert.equal(sentPushes.length, 0);

  // No timer/deferral: waiting does not deliver the skipped message.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sentPushes.length, 0);

  const stored = await PushSubscription.findById(subscription._id).lean();
  assert.equal(stored.lastThreadPushAt, null);

  // Equal start/end disables quiet hours in the notifier itself.
  const disabled = await notifier.notifyThreadMessagePush(message._id, {
    at: quietAt,
    quietStart: "23:00",
    quietEnd: "23:00",
  });
  assert.equal(disabled.sent, 1);
  assert.equal(sentPushes.length, 1);
  await PushSubscription.updateOne(
    { _id: subscription._id },
    { $set: { lastThreadPushAt: null } }
  );
  sentPushes.length = 0;

  // Quiet hours also apply to announcements.
  const announcement = await createMessage(sender, { postedInAdminOnly: true });
  const quietAnnouncement = await notifier.notifyThreadMessagePush(
    announcement._id,
    { at: quietAt }
  );
  assert.equal(quietAnnouncement.reason, "quiet-hours");
  assert.equal(sentPushes.length, 0);

  const morning = await notifier.notifyThreadMessagePush(message._id, {
    at: new Date("2026-01-16T01:30:00.000Z"), // 07:00 IST
  });
  assert.equal(morning.sent, 1);
  assert.equal(sentPushes.length, 1);
});

test("admin-only announcements bypass normal cooldown and enforce their own 5-minute cooldown", async () => {
  const sender = await createUser("ann-sender");
  const recipient = await createUser("ann-recipient");
  const optedOut = await createUser("ann-opt-out", {
    threadNotifications: false,
  });
  await subscribe(recipient, "ann-recipient");
  await subscribe(optedOut, "ann-opt-out");

  const at0 = new Date(AT_NOON_IST);
  const normal = await createMessage(sender);
  const first = await notifier.notifyThreadMessagePush(normal._id, { at: at0 });
  assert.equal(first.sent, 1);
  assert.equal(payloadOf(sentPushes[0]).body, "New messages in Campus Thread");

  const announcement1 = await createMessage(sender, {
    postedInAdminOnly: true,
  });
  const at1 = new Date(at0.getTime() + 60 * 1000);
  const ann1 = await notifier.notifyThreadMessagePush(announcement1._id, {
    at: at1,
  });
  assert.equal(ann1.sent, 1);
  assert.equal(sentPushes.length, 2);
  assert.equal(
    payloadOf(sentPushes[1]).body,
    "New announcement in Campus Thread"
  );
  assert.equal(payloadOf(sentPushes[1]).title, "Campus Thread");

  const stored = await PushSubscription.findOne({ userId: recipient._id }).lean();
  assert.equal(stored.lastThreadPushAt.getTime(), at0.getTime());
  assert.equal(stored.lastThreadAnnouncementPushAt.getTime(), at1.getTime());

  const announcement2 = await createMessage(sender, {
    postedInAdminOnly: true,
  });
  const tooSoon = await notifier.notifyThreadMessagePush(announcement2._id, {
    at: new Date(at1.getTime() + 4 * 60 * 1000),
  });
  assert.equal(tooSoon.sent, 0);
  assert.equal(tooSoon.reason, "cooldown");
  assert.equal(sentPushes.length, 2);

  const at5 = new Date(at1.getTime() + 5 * 60 * 1000);
  const ann2 = await notifier.notifyThreadMessagePush(announcement2._id, {
    at: at5,
  });
  assert.equal(ann2.sent, 1);
  assert.equal(sentPushes.length, 3);

  // Only the opted-in recipient ever receives announcements.
  assert.ok(
    sentPushes.every(
      (push) =>
        push.subscription.endpoint.endsWith("/ann-recipient")
    )
  );
});

test("normal payload is fixed and contains no message text, nickname, avatar or ids", async () => {
  const sender = await createUser("privacy-sender", {
    nickname: "SecretNickname",
    avatarSeed: "secret-avatar-seed",
  });
  const recipient = await createUser("privacy-recipient");
  await subscribe(recipient, "privacy-recipient");

  const message = await createMessage(sender, {
    content: "TOP_SECRET_BODY_123",
  });
  const result = await notifier.notifyThreadMessagePush(message._id, {
    at: new Date(AT_NOON_IST),
  });
  assert.equal(result.sent, 1);
  assert.equal(sentPushes.length, 1);

  const payload = payloadOf(sentPushes[0]);
  assert.deepEqual(payload, {
    title: "Campus Thread",
    body: "New messages in Campus Thread",
    tag: "campus-thread",
    url: "/campus-thread",
    icon: "/favicon-96x96.png",
    badge: "/favicon-96x96.png",
  });

  const raw = sentPushes[0].payload;
  for (const secret of [
    "TOP_SECRET_BODY_123",
    "SecretNickname",
    "secret-avatar-seed",
    sender._id.toString(),
    recipient._id.toString(),
    recipient.email,
  ]) {
    assert.equal(raw.includes(secret), false, `payload leaked ${secret}`);
  }

  assert.deepEqual(sentPushes[0].options, {
    TTL: 3600,
    urgency: "normal",
    timeout: 10000,
  });
});

test("send failure is isolated, logged without content, and other recipients still receive", async () => {
  const sender = await createUser("failure-sender");
  const failing = await createUser("failure-recipient");
  const healthy = await createUser("healthy-recipient");
  await subscribe(failing, "failure-recipient");
  await subscribe(healthy, "healthy-recipient");

  webpush.sendNotification = async (subscription, payload) => {
    if (subscription.endpoint.endsWith("/failure-recipient")) {
      const err = new Error("SECRET_ERROR_DETAIL endpoint=https://fcm.googleapis.com/fcm/send/x");
      err.name = "Error";
      throw err;
    }
    sentPushes.push({ subscription, payload });
    return { statusCode: 201 };
  };

  const message = await createMessage(sender, {
    content: "PRIVATE_THREAD_BODY",
  });
  const result = await notifier.notifyThreadMessagePush(message._id, {
    at: new Date(AT_NOON_IST),
  });

  assert.equal(result.sent, 1);
  assert.equal(result.failed, 1);
  assert.equal(sentPushes.length, 1);

  const joinedLogs = logs.join("\n");
  assert.ok(joinedLogs.includes(failing._id.toString()));
  assert.ok(joinedLogs.includes("error=Error"));
  for (const secret of [
    "SECRET_ERROR_DETAIL",
    "PRIVATE_THREAD_BODY",
    "fcm.googleapis.com",
    sender._id.toString(),
    healthy._id.toString(),
  ]) {
    assert.equal(joinedLogs.includes(secret), false, `logs leaked ${secret}`);
  }
});

test("410 and 404 subscriptions are deleted and invalid endpoints are detached", async () => {
  const sender = await createUser("cleanup-sender");
  const gone = await createUser("cleanup-gone");
  const missing = await createUser("cleanup-missing");
  const invalid = await createUser("cleanup-invalid");
  const ok = await createUser("cleanup-ok");

  await Promise.all([
    subscribe(gone, "gone"),
    subscribe(missing, "missing"),
    subscribe(ok, "ok"),
    PushSubscription.create({
      userId: invalid._id,
      subscription: {
        endpoint: "http://127.0.0.1/internal",
        keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
      },
    }),
  ]);

  webpush.sendNotification = async (subscription, payload) => {
    if (subscription.endpoint.endsWith("/gone")) {
      const err = new Error("gone");
      err.statusCode = 410;
      throw err;
    }
    if (subscription.endpoint.endsWith("/missing")) {
      const err = new Error("missing");
      err.statusCode = 404;
      throw err;
    }
    sentPushes.push({ subscription, payload });
    return { statusCode: 201 };
  };

  const message = await createMessage(sender);
  const result = await notifier.notifyThreadMessagePush(message._id, {
    at: new Date(AT_NOON_IST),
  });

  assert.equal(result.sent, 1);
  assert.equal(result.failed, 2);
  assert.equal(sentPushes.length, 1);
  assert.ok(sentPushes[0].subscription.endpoint.endsWith("/ok"));

  assert.equal(
    await PushSubscription.exists({ userId: gone._id }),
    null
  );
  assert.equal(
    await PushSubscription.exists({ userId: missing._id }),
    null
  );

  const invalidDoc = await PushSubscription.findOne({
    userId: invalid._id,
  }).lean();
  assert.ok(invalidDoc, "invalid row is kept but detached");
  assert.equal(invalidDoc.detached, true);

  const okDoc = await PushSubscription.findOne({ userId: ok._id }).lean();
  assert.ok(okDoc);
  assert.equal(okDoc.detached, false);
});

test("removed, auto-hidden, and moderation-blocked messages never push", async () => {
  const sender = await createUser("state-sender");
  const recipient = await createUser("state-recipient");
  const subscription = await subscribe(recipient, "state-recipient");
  const at = new Date(AT_NOON_IST);

  const removedByUser = await createMessage(sender, { deletedByUser: true });
  const removedByAdmin = await createMessage(sender, { deletedByAdmin: true });
  const autoHidden = await createMessage(sender, { autoHidden: true });

  for (const message of [removedByUser, removedByAdmin, autoHidden]) {
    const result = await notifier.notifyThreadMessagePush(message._id, { at });
    assert.equal(result.sent, 0);
    assert.equal(result.reason, "not-deliverable");
  }
  assert.equal(sentPushes.length, 0);

  const stored = await PushSubscription.findById(subscription._id).lean();
  assert.equal(stored.lastThreadPushAt, null);

  // Removed after the eligibility query but before delivery: the immediate
  // pre-send check must still suppress the push.
  const raceMessage = await createMessage(sender, { content: "race" });
  const originalAggregate = PushSubscription.aggregate;
  let mutated = false;
  PushSubscription.aggregate = async function (...args) {
    const rows = await originalAggregate.apply(this, args);
    if (!mutated) {
      mutated = true;
      await ThreadMessage.updateOne(
        { _id: raceMessage._id },
        { $set: { deletedByAdmin: true } }
      );
    }
    return rows;
  };

  try {
    const result = await notifier.notifyThreadMessagePush(raceMessage._id, {
      at,
    });
    assert.equal(result.sent, 0);
    assert.equal(result.reason, "not-deliverable");
    assert.equal(sentPushes.length, 0);
  } finally {
    PushSubscription.aggregate = originalAggregate;
  }
});

test("push sends are batched with at most 20 concurrent requests", async () => {
  const sender = await createUser("batch-sender");
  const recipients = [];
  for (let index = 0; index < 45; index += 1) {
    const recipient = await createUser(`batch-r${index}`);
    recipients.push(recipient);
    await subscribe(recipient, `batch-${index}`);
  }

  let active = 0;
  let maxActive = 0;
  webpush.sendNotification = async (subscription, payload) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setImmediate(resolve));
    active -= 1;
    sentPushes.push({ subscription, payload });
    return { statusCode: 201 };
  };

  assert.equal(notifier.THREAD_PUSH_SEND_BATCH_SIZE, 20);

  const message = await createMessage(sender);
  const result = await notifier.notifyThreadMessagePush(message._id, {
    at: new Date(AT_NOON_IST),
  });

  assert.equal(result.sent, 45);
  assert.equal(result.failed, 0);
  assert.equal(sentPushes.length, 45);
  assert.equal(maxActive, 20);
  assert.equal(recipients.length, 45);
});

// ── Socket-path non-blocking behavior ────────────────────────────────────────

const connectSocket = (user) => {
  socketSeq += 1;
  const liveSockets = new Set();
  const io = {
    sockets: { sockets: new Map() },
    in(room) {
      return {
        fetchSockets: async () =>
          [...liveSockets].filter((socket) => socket.rooms.has(room)),
      };
    },
    to(room) {
      return {
        emit: (event, payload) => {
          for (const socket of liveSockets) {
            if (socket.rooms.has(room)) socket.emit(event, payload);
          }
        },
      };
    },
  };

  const socket = {
    id: `thread-push-socket-${socketSeq}`,
    connected: true,
    userId: user._id.toString(),
    nickname: user.nickname,
    isAdmin: user.isAdmin === true,
    rooms: new Set(),
    handlers: new Map(),
    emitted: [],
    on(event, handler) {
      this.handlers.set(event, handler);
    },
    emit(event, payload) {
      this.emitted.push({ event, payload });
    },
    join(room) {
      this.rooms.add(room);
      liveSockets.add(this);
    },
    leave(room) {
      this.rooms.delete(room);
    },
    trigger(event, payload, ack) {
      const handler = this.handlers.get(event);
      assert.ok(handler, `socket handler "${event}" is registered`);
      return handler(payload, ack);
    },
  };

  liveSockets.add(socket);
  io.sockets.sockets.set(socket.id, socket);
  registerThreadHandlers(socket, io);
  return socket;
};

const emitWithAck = (socket, event, payload) =>
  new Promise((resolve) => socket.trigger(event, payload, resolve));

test("socket thread messages ack and persist even while push delivery is slow or fails", async () => {
  const sender = await createUser("socket-sender");
  const recipient = await createUser("socket-recipient");
  await subscribe(recipient, "socket-recipient");

  let rejectPush;
  let pushStarted = false;
  webpush.sendNotification = () => {
    pushStarted = true;
    return new Promise((_resolve, reject) => {
      rejectPush = reject;
    });
  };

  const socket = connectSocket(sender);
  const ack = await Promise.race([
    emitWithAck(socket, "send-thread-message", {
      content: "socket non-blocking secret",
    }),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("send handler awaited push")), 1000)
    ),
  ]);

  assert.equal(ack.ok, true);
  const stored = await ThreadMessage.findById(ack.messageId).lean();
  assert.ok(stored);
  assert.ok(
    socket.emitted.some((entry) => entry.event === "thread-message")
  );

  // Give the detached queue time to reach web-push, then fail it.
  const deadline = Date.now() + 2000;
  while (!pushStarted && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(pushStarted, true);
  rejectPush(Object.assign(new Error("push down"), { name: "PushError" }));

  // Wait for the background failure to be fully handled before teardown.
  const settledDeadline = Date.now() + 2000;
  while (
    !logs.some((line) => line.includes("[ThreadPush] push failed")) &&
    Date.now() < settledDeadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(
    logs.some((line) => line.includes("[ThreadPush] push failed")),
    "push failure is logged"
  );
  assert.ok(
    logs.join("\n").includes("error=PushError"),
    "log includes only the error name"
  );
  assert.equal(logs.join("\n").includes("push down"), false);

  // The failed push did not roll back or remove the message.
  assert.ok(await ThreadMessage.exists({ _id: ack.messageId }));
  assert.ok(await ThreadMessage.findOne({ _id: ack.messageId }).lean());
  assert.equal(sentPushes.length, 0);
});
