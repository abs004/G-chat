import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import { startTestServer, requestJson } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";
const FIXED_NOW = new Date("2026-01-15T12:00:00.000Z");
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

let ctx;
let PushSubscription;
let Friendship;
let Conversation;
let registerFriendHandlers;
let sendMatchNotification;
let sendFriendInvitePush;
let webpush;
let pushPause;

let originalSendNotification;
let originalConsoleLog;
let originalConsoleError;
let sentPushes = [];

before(async () => {
  ctx = await startTestServer();

  ({ default: PushSubscription } = await import(
    "../src/models/PushSubscription.js"
  ));
  ({ default: Friendship } = await import("../src/models/Friendship.js"));
  ({ default: Conversation } = await import("../src/models/Conversation.js"));
  ({ default: registerFriendHandlers } = await import(
    "../src/sockets/friendHandler.js"
  ));
  ({ sendMatchNotification, sendFriendInvitePush } = await import(
    "../src/controllers/pushController.js"
  ));
  ({ default: webpush } = await import("web-push"));
  pushPause = await import("../src/services/pushPause.js");

  totalOverrideWebPush();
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
    Friendship.deleteMany({}),
    Conversation.deleteMany({}),
    ctx.User.deleteMany({}),
  ]);

  sentPushes = [];
  pushPause.setNowProvider(() => FIXED_NOW);
});

function totalOverrideWebPush() {
  originalSendNotification = webpush.sendNotification;
  originalConsoleLog = console.log;
  originalConsoleError = console.error;

  // Keep test output readable; individual tests inspect `sentPushes`.
  console.log = () => {};
  console.error = () => {};

  webpush.sendNotification = async (subscription, payload, options) => {
    sentPushes.push({ subscription, payload, options });
    return { statusCode: 201 };
  };
}

const VALID_P256DH = Buffer.concat([
  Buffer.from([0x04]),
  Buffer.alloc(64, 1),
]).toString("base64url");
const VALID_AUTH = Buffer.alloc(16, 2).toString("base64url");

const fakeSubscription = (label) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${label}`,
  keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
});

const createUser = async (suffix) =>
  ctx.User.create({
    email: `push-${suffix}@gecskp.ac.in`,
    password: "irrelevant",
    isVerified: true,
    nickname: `push-${suffix}`,
  });

const tokenFor = (user) =>
  jwt.sign(
    { userId: user._id.toString(), email: user.email },
    JWT_SECRET,
    { expiresIn: "15m" }
  );

const authHeaders = (user) => ({
  Authorization: `Bearer ${tokenFor(user)}`,
});

const subscribe = (user, label = "default") =>
  requestJson(ctx.baseUrl, "/push/subscribe", {
    method: "POST",
    body: { subscription: fakeSubscription(label) },
    headers: authHeaders(user),
  });

const getStatus = (user) =>
  requestJson(ctx.baseUrl, "/push/status", {
    headers: authHeaders(user),
  });

const deleteSubscription = (user) =>
  requestJson(ctx.baseUrl, "/push/subscribe", {
    method: "DELETE",
    headers: authHeaders(user),
  });

const detachEndpoint = (user, endpoint) =>
  requestJson(ctx.baseUrl, "/push/detach", {
    method: "POST",
    body: { endpoint },
    headers: authHeaders(user),
  });

const pauseFor = (user, duration, extra = {}) =>
  requestJson(ctx.baseUrl, "/push/pause", {
    method: "POST",
    body: { duration, ...extra },
    headers: authHeaders(user),
  });

const resumeFor = (user) =>
  requestJson(ctx.baseUrl, "/push/resume", {
    method: "POST",
    headers: authHeaders(user),
  });

const storedSubscription = (user) =>
  PushSubscription.findOne({ userId: user._id });

test("pause for 1d, 7d and forever set the right fields", async () => {
  const oneDayUser = await createUser("one-day");
  await subscribe(oneDayUser, "one-day");
  const oneDay = await pauseFor(oneDayUser, "1d");

  assert.equal(oneDay.status, 200);
  assert.deepEqual(Object.keys(oneDay.body).sort(), [
    "paused",
    "pausedForever",
    "pausedUntil",
    "subscribed",
  ]);
  assert.equal(oneDay.body.subscribed, true);
  assert.equal(oneDay.body.paused, true);
  assert.equal(oneDay.body.pausedForever, false);
  assert.equal(
    new Date(oneDay.body.pausedUntil).getTime(),
    FIXED_NOW.getTime() + ONE_DAY_MS
  );

  const oneDayDoc = await storedSubscription(oneDayUser);
  assert.equal(oneDayDoc.pausedForever, false);
  assert.equal(oneDayDoc.pausedUntil.getTime(), FIXED_NOW.getTime() + ONE_DAY_MS);

  const weekUser = await createUser("one-week");
  await subscribe(weekUser, "one-week");
  const week = await pauseFor(weekUser, "7d");

  assert.equal(week.status, 200);
  assert.equal(week.body.paused, true);
  assert.equal(
    new Date(week.body.pausedUntil).getTime(),
    FIXED_NOW.getTime() + 7 * ONE_DAY_MS
  );

  const foreverUser = await createUser("forever");
  await subscribe(foreverUser, "forever");
  const forever = await pauseFor(foreverUser, "forever");

  assert.equal(forever.status, 200);
  assert.equal(forever.body.paused, true);
  assert.equal(forever.body.pausedForever, true);
  assert.equal(forever.body.pausedUntil, null);

  const foreverDoc = await storedSubscription(foreverUser);
  assert.equal(foreverDoc.pausedForever, true);
  assert.equal(foreverDoc.pausedUntil, null);
});

test("invalid duration returns 400 and no subscription returns 404", async () => {
  const user = await createUser("invalid");
  await subscribe(user, "invalid");

  for (const duration of ["2d", "FOREVER", "", null, 7]) {
    const res = await pauseFor(user, duration);
    assert.equal(res.status, 400, `duration ${String(duration)} should be rejected`);
    assert.equal(res.body.message, "Invalid pause duration");
  }

  const noSubUser = await createUser("no-sub");
  const missing = await pauseFor(noSubUser, "1d");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.message, "Notifications aren't enabled");
});

test("pause/status/resume require authentication", async () => {
  const status = await requestJson(ctx.baseUrl, "/push/status");
  const pause = await requestJson(ctx.baseUrl, "/push/pause", {
    method: "POST",
    body: { duration: "1d" },
  });
  const resume = await requestJson(ctx.baseUrl, "/push/resume", {
    method: "POST",
  });

  assert.equal(status.status, 401);
  assert.equal(pause.status, 401);
  assert.equal(resume.status, 401);
  assert.equal(status.body.success, false);
});

test("status shape is stable with and without a subscription", async () => {
  const user = await createUser("status");
  const empty = await getStatus(user);

  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, {
    subscribed: false,
    paused: false,
    pausedUntil: null,
    pausedForever: false,
  });

  await subscribe(user, "status");
  const active = await getStatus(user);

  assert.equal(active.status, 200);
  assert.deepEqual(active.body, {
    subscribed: true,
    paused: false,
    pausedUntil: null,
    pausedForever: false,
  });
});

test("resume clears both pause fields", async () => {
  const user = await createUser("resume");
  await subscribe(user, "resume");

  await pauseFor(user, "forever");
  const resumed = await resumeFor(user);

  assert.equal(resumed.status, 200);
  assert.deepEqual(resumed.body, {
    subscribed: true,
    paused: false,
    pausedUntil: null,
    pausedForever: false,
  });

  const doc = await storedSubscription(user);
  assert.equal(doc.pausedForever, false);
  assert.equal(doc.pausedUntil, null);

  await pauseFor(user, "7d");
  await resumeFor(user);
  const timedDoc = await storedSubscription(user);
  assert.equal(timedDoc.pausedUntil, null);
  assert.equal(timedDoc.pausedForever, false);
});

test("a timed pause expires by itself and pushes resume", async () => {
  const inviter = await createUser("expiry-inviter");
  const friend = await createUser("expiry-friend");
  await subscribe(friend, "expiry-friend");

  const paused = await pauseFor(friend, "1d");
  assert.equal(paused.body.paused, true);

  const whilePaused = await sendFriendInvitePush(
    friend._id,
    inviter.nickname,
    inviter._id
  );
  assert.equal(whilePaused, false);
  assert.equal(sentPushes.length, 0);

  // Move past pausedUntil without any job or cleanup.
  pushPause.setNowProvider(
    () => new Date(FIXED_NOW.getTime() + ONE_DAY_MS + 1)
  );

  const afterExpiry = await sendFriendInvitePush(
    friend._id,
    inviter.nickname,
    inviter._id
  );
  assert.equal(afterExpiry, true);
  assert.equal(sentPushes.length, 1);
  assert.equal(
    sentPushes[0].subscription.endpoint,
    fakeSubscription("expiry-friend").endpoint
  );

  const status = await getStatus(friend);
  assert.equal(status.body.paused, false);
});

test("paused users are skipped by the matchmaking push", async () => {
  const active = await createUser("match-active");
  const timed = await createUser("match-timed");
  const forever = await createUser("match-forever");

  await subscribe(active, "match-active");
  await subscribe(timed, "match-timed");
  await subscribe(forever, "match-forever");

  await pauseFor(timed, "1d");
  await pauseFor(forever, "forever");

  await sendMatchNotification(new ctx.mongoose.Types.ObjectId());

  assert.equal(sentPushes.length, 1);
  assert.equal(
    sentPushes[0].subscription.endpoint,
    fakeSubscription("match-active").endpoint
  );
});

test("a paused friend is FRIEND_UNREACHABLE with a PAUSED log reason", async () => {
  const inviter = await createUser("inviter");
  const friend = await createUser("paused-friend");
  await subscribe(friend, "paused-friend");
  await pauseFor(friend, "forever");

  const conversation = await Conversation.create({
    participants: [inviter._id, friend._id],
    isActive: false,
  });

  const ids = [inviter._id.toString(), friend._id.toString()].sort();
  const friendship = await Friendship.create({
    userA: ids[0],
    userB: ids[1],
    pairKey: `${ids[0]}_${ids[1]}`,
    status: "accepted",
    requestedBy: inviter._id,
    conversationId: conversation._id,
    acceptedAt: new Date(),
  });

  const handlers = {};
  const events = [];
  const socket = {
    userId: inviter._id.toString(),
    nickname: inviter.nickname,
    on: (event, handler) => {
      handlers[event] = handler;
    },
    emit: (event, payload) => {
      events.push({ event, payload });
    },
  };

  registerFriendHandlers(socket, {});

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));

  try {
    await handlers["invite-friend-chat"]({
      friendshipId: friendship._id.toString(),
    });
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(sentPushes.length, 0);
  assert.deepEqual(events, [
    {
      event: "friend-error",
      payload: {
        message: "Couldn't reach this friend right now",
        code: "FRIEND_UNREACHABLE",
      },
    },
  ]);
  assert.ok(
    warnings.some((line) => line.includes("tag=PAUSED")),
    `expected a PAUSED log, got: ${warnings.join(" | ")}`
  );
});

test("re-subscribing keeps an existing pause", async () => {
  const user = await createUser("resubscribe");
  await subscribe(user, "before");
  await pauseFor(user, "forever");

  const resubscribed = await subscribe(user, "after");
  assert.equal(resubscribed.status, 201);

  const doc = await storedSubscription(user);
  assert.equal(doc.pausedForever, true);
  assert.equal(doc.pausedUntil, null);
  assert.equal(doc.subscription.endpoint, fakeSubscription("after").endpoint);

  const status = await getStatus(user);
  assert.equal(status.body.paused, true);
  assert.equal(status.body.pausedForever, true);
});

test("saving the same endpoint under a second user detaches the first user and preserves pause", async () => {
  const first = await createUser("endpoint-first");
  const second = await createUser("endpoint-second");
  const sharedEndpoint = fakeSubscription("shared-browser").endpoint;

  const firstSave = await subscribe(first, "shared-browser");
  assert.equal(firstSave.status, 201);
  await pauseFor(first, "forever");

  const secondSave = await subscribe(second, "shared-browser");
  assert.equal(secondSave.status, 201);

  const firstDoc = await storedSubscription(first);
  assert.equal(firstDoc.detached, true);
  assert.equal(firstDoc.pausedForever, true);
  assert.equal(firstDoc.subscription.endpoint, sharedEndpoint);

  const secondDoc = await storedSubscription(second);
  assert.equal(secondDoc.detached, false);

  // Both users keep a document; the pause fields survive the detach.
  assert.equal(await PushSubscription.countDocuments({}), 2);

  // The first user's next save reattaches them with the pause intact.
  const reattached = await subscribe(first, "shared-browser");
  assert.equal(reattached.status, 201);

  const firstAfter = await storedSubscription(first);
  assert.equal(firstAfter.detached, false);
  assert.equal(firstAfter.pausedForever, true);

  const secondAfter = await storedSubscription(second);
  assert.equal(secondAfter.detached, true);
  assert.equal(secondAfter.pausedForever, false);

  const status = await getStatus(first);
  assert.equal(status.body.subscribed, true);
  assert.equal(status.body.paused, true);
  assert.equal(status.body.pausedForever, true);
});

test("re-saving the same endpoint keeps the existing pause fields", async () => {
  const user = await createUser("endpoint-resave");
  await subscribe(user, "same-endpoint");
  await pauseFor(user, "7d");

  const before = await storedSubscription(user);
  const pausedUntil = before.pausedUntil.getTime();

  const reSaved = await subscribe(user, "same-endpoint");
  assert.equal(reSaved.status, 201);

  const after = await storedSubscription(user);
  assert.equal(after.pausedUntil.getTime(), pausedUntil);
  assert.equal(after.pausedForever, false);
  assert.equal(after.subscription.endpoint, fakeSubscription("same-endpoint").endpoint);
  assert.equal(await PushSubscription.countDocuments({}), 1);
});

test("DELETE detaches the document and preserves the pause fields", async () => {
  const user = await createUser("delete-detach");
  await subscribe(user, "delete-detach");
  await pauseFor(user, "forever");

  const before = await storedSubscription(user);
  const pausedUntil = before.pausedUntil;

  const removed = await deleteSubscription(user);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body, { message: "Subscription removed" });

  const after = await storedSubscription(user);
  assert.ok(after, "the document must not be deleted");
  assert.equal(after.detached, true);
  assert.equal(after.pausedForever, true);
  assert.equal(after.pausedUntil, pausedUntil);

  const status = await getStatus(user);
  assert.equal(status.body.subscribed, false);
  assert.equal(status.body.pausedForever, true);
});

test("pausing forever, detaching, then re-subscribing keeps the pause", async () => {
  const user = await createUser("detach-resub");
  await subscribe(user, "before-detach");
  await pauseFor(user, "forever");

  assert.equal((await deleteSubscription(user)).status, 200);

  const detachedStatus = await getStatus(user);
  assert.equal(detachedStatus.body.subscribed, false);
  assert.equal(detachedStatus.body.pausedForever, true);

  const resubscribed = await subscribe(user, "after-detach");
  assert.equal(resubscribed.status, 201);

  const doc = await storedSubscription(user);
  assert.equal(doc.detached, false);
  assert.equal(doc.pausedForever, true);

  const status = await getStatus(user);
  assert.equal(status.body.subscribed, true);
  assert.equal(status.body.paused, true);
  assert.equal(status.body.pausedForever, true);
});

test("pause and resume on a detached document return the 404", async () => {
  const user = await createUser("detach-actions");
  await subscribe(user, "detached-actions");
  await deleteSubscription(user);

  const paused = await pauseFor(user, "1d");
  assert.equal(paused.status, 404);
  assert.deepEqual(paused.body, { message: "Notifications aren't enabled" });

  const resumed = await resumeFor(user);
  assert.equal(resumed.status, 404);
  assert.deepEqual(resumed.body, { message: "Notifications aren't enabled" });

  // The failed actions must not clear the stored pause.
  const doc = await storedSubscription(user);
  assert.equal(doc.detached, true);
  assert.equal(doc.pausedForever, false);
  assert.equal(doc.pausedUntil, null);
});

test("detached users are skipped by the matchmaking push", async () => {
  const active = await createUser("match-attached");
  const detached = await createUser("match-detached");

  await subscribe(active, "match-attached");
  await subscribe(detached, "match-detached");
  await deleteSubscription(detached);

  await sendMatchNotification(new ctx.mongoose.Types.ObjectId());

  assert.equal(sentPushes.length, 1);
  assert.equal(
    sentPushes[0].subscription.endpoint,
    fakeSubscription("match-attached").endpoint
  );
});

test("a detached friend is FRIEND_UNREACHABLE with a NO_SUBSCRIPTION log reason", async () => {
  const inviter = await createUser("detach-inviter");
  const friend = await createUser("detached-friend");
  await subscribe(friend, "detached-friend");
  await deleteSubscription(friend);

  const conversation = await Conversation.create({
    participants: [inviter._id, friend._id],
    isActive: false,
  });

  const ids = [inviter._id.toString(), friend._id.toString()].sort();
  const friendship = await Friendship.create({
    userA: ids[0],
    userB: ids[1],
    pairKey: `${ids[0]}_${ids[1]}`,
    status: "accepted",
    requestedBy: inviter._id,
    conversationId: conversation._id,
    acceptedAt: new Date(),
  });

  const handlers = {};
  const events = [];
  const socket = {
    userId: inviter._id.toString(),
    nickname: inviter.nickname,
    on: (event, handler) => {
      handlers[event] = handler;
    },
    emit: (event, payload) => {
      events.push({ event, payload });
    },
  };

  registerFriendHandlers(socket, {});

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));

  try {
    await handlers["invite-friend-chat"]({
      friendshipId: friendship._id.toString(),
    });
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(sentPushes.length, 0);
  assert.deepEqual(events, [
    {
      event: "friend-error",
      payload: {
        message: "Couldn't reach this friend right now",
        code: "FRIEND_UNREACHABLE",
      },
    },
  ]);
  assert.ok(
    warnings.some((line) => line.includes("tag=NO_SUBSCRIPTION")),
    `expected a NO_SUBSCRIPTION log, got: ${warnings.join(" | ")}`
  );
});

test("POST /push/detach only detaches the matching browser endpoint", async () => {
  const user = await createUser("detach-endpoint");
  const ownEndpoint = fakeSubscription("detach-own").endpoint;

  await subscribe(user, "detach-own");
  await pauseFor(user, "forever");

  const before = await storedSubscription(user);
  const pausedUntil = before.pausedUntil;

  const nonMatching = await detachEndpoint(
    user,
    fakeSubscription("someone-else").endpoint
  );
  assert.equal(nonMatching.status, 200);

  const untouched = await storedSubscription(user);
  assert.equal(untouched.detached, false);
  assert.equal(untouched.pausedForever, true);

  const matching = await detachEndpoint(user, ownEndpoint);
  assert.equal(matching.status, 200);

  // A non-matching endpoint must be indistinguishable from a matching one.
  assert.deepEqual(matching.body, nonMatching.body);

  const after = await storedSubscription(user);
  assert.equal(after.detached, true);
  assert.equal(after.pausedForever, true);
  assert.equal(after.pausedUntil, pausedUntil);

  const unauthenticated = await requestJson(
    ctx.baseUrl,
    "/push/detach",
    { method: "POST", body: { endpoint: ownEndpoint } }
  );
  assert.equal(unauthenticated.status, 401);
});

test("legacy documents without pause fields count as active", async () => {
  const user = await createUser("legacy");

  await PushSubscription.collection.insertOne({
    userId: user._id,
    subscription: fakeSubscription("legacy"),
    lastNotifiedAt: null,
    createdAt: FIXED_NOW,
  });

  const status = await getStatus(user);
  assert.deepEqual(status.body, {
    subscribed: true,
    paused: false,
    pausedUntil: null,
    pausedForever: false,
  });

  const inviter = await createUser("legacy-inviter");
  const pushed = await sendFriendInvitePush(
    user._id,
    inviter.nickname,
    inviter._id
  );
  assert.equal(pushed, true);
  assert.equal(sentPushes.length, 1);
});

test("the client cannot choose pausedUntil", async () => {
  const user = await createUser("client-date");
  await subscribe(user, "client-date");

  const res = await pauseFor(user, "1d", {
    pausedUntil: "2000-01-01T00:00:00.000Z",
    pausedForever: true,
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.pausedForever, false);
  assert.equal(
    new Date(res.body.pausedUntil).getTime(),
    FIXED_NOW.getTime() + ONE_DAY_MS
  );
  assert.notEqual(res.body.pausedUntil, "2000-01-01T00:00:00.000Z");

  const doc = await storedSubscription(user);
  assert.equal(doc.pausedForever, false);
  assert.equal(doc.pausedUntil.getTime(), FIXED_NOW.getTime() + ONE_DAY_MS);

  await resumeFor(user);
  const forever = await pauseFor(user, "forever", {
    pausedUntil: "2099-01-01T00:00:00.000Z",
  });
  assert.equal(forever.body.pausedForever, true);
  assert.equal(forever.body.pausedUntil, null);
});

test("pause is rate limited with a JSON error and no stack trace", async () => {
  const user = await createUser("rate-limit");
  await subscribe(user, "rate-limit");

  // A dedicated IP keeps this test independent of the limiter counters used by
  // the other pause/resume calls in this file.
  const ip = { "X-Forwarded-For": "10.77.77.77" };

  for (let i = 0; i < 30; i += 1) {
    const res = await requestJson(ctx.baseUrl, "/push/pause", {
      method: "POST",
      body: { duration: "1d" },
      headers: { ...authHeaders(user), ...ip },
    });
    assert.equal(res.status, 200, `attempt ${i + 1} should not be limited`);
  }

  const limited = await requestJson(ctx.baseUrl, "/push/pause", {
    method: "POST",
    body: { duration: "1d" },
    headers: { ...authHeaders(user), ...ip },
  });

  assert.equal(limited.status, 429);
  assert.equal(
    limited.body.message,
    "Too many notification setting requests, please try again later"
  );
  assert.equal(limited.body.stack, undefined);
});
