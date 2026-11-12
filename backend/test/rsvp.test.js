import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import { startTestServer, requestJson } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";

const AT_1700_IST = "2026-01-15T11:30:00.000Z"; // 17:00 IST
const AT_1949_IST = "2026-01-15T14:19:00.000Z"; // 19:49 IST
const AT_1950_IST = "2026-01-15T14:20:00.000Z"; // 19:50 IST (reminder due)
const AT_1952_IST = "2026-01-15T14:22:00.000Z"; // 19:52 IST
const AT_2000_IST = "2026-01-15T14:30:00.000Z"; // 20:00 IST
const AT_2100_IST = "2026-01-15T15:30:00.000Z"; // 21:00 IST (late catch-up)
const AT_2230_IST = "2026-01-15T17:00:00.000Z"; // 22:30 IST

let ctx;
let SessionRsvp;
let SessionReminder;
let PushSubscription;
let JobRun;
let webpush;
let pushPause;
let job;

let sentPushes = [];
let logs = [];
let originalSendNotification;
const originalConsoleLog = console.log;
const originalConsoleError = console.error;

before(async () => {
  ctx = await startTestServer();

  ({ default: SessionRsvp } = await import("../src/models/SessionRsvp.js"));
  ({ default: SessionReminder } = await import(
    "../src/models/SessionReminder.js"
  ));
  ({ default: PushSubscription } = await import(
    "../src/models/PushSubscription.js"
  ));
  ({ default: JobRun } = await import("../src/models/JobRun.js"));
  ({ default: webpush } = await import("web-push"));
  pushPause = await import("../src/services/pushPause.js");
  job = await import("../src/jobs/rsvpReminder.js");

  // The atomic claim depends on the unique sessionDate index.
  await job.ensureRsvpIndexes();

  originalSendNotification = webpush.sendNotification;

  console.log = (...args) => {
    logs.push(args.join(" "));
  };
  console.error = () => {};
});

after(async () => {
  job.stopRsvpReminderScheduler();
  webpush.sendNotification = originalSendNotification;
  console.log = originalConsoleLog;
  console.error = originalConsoleError;
  pushPause.resetNowProvider();
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([
    SessionRsvp.deleteMany({}),
    SessionReminder.deleteMany({}),
    PushSubscription.deleteMany({}),
    JobRun.deleteMany({}),
    ctx.User.deleteMany({}),
  ]);

  sentPushes = [];
  logs = [];
  webpush.sendNotification = async (subscription, payload, options) => {
    sentPushes.push({ subscription, payload, options });
    return { statusCode: 201 };
  };

  setNow(AT_1700_IST);
});

const setNow = (iso) => {
  const instant = new Date(iso);
  pushPause.setNowProvider(() => instant);
  return instant;
};

const createUser = (suffix, overrides = {}) =>
  ctx.User.create({
    email: `rsvp-${suffix}@gecskp.ac.in`,
    password: "irrelevant",
    isVerified: true,
    nickname: `rsvp-${suffix}`,
    ...overrides,
  });

const fakeSubscription = (label) => ({
  endpoint: `https://push.example/${label}`,
  keys: { p256dh: "test-p256dh", auth: "test-auth" },
});

const subscribe = (user, label = "default") =>
  PushSubscription.create({
    userId: user._id,
    subscription: fakeSubscription(label),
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

const rsvpFor = (user, sessionDate) =>
  SessionRsvp.create({ user: user._id, sessionDate });

const statusOf = async (user) => {
  const res = await requestJson(ctx.baseUrl, "/api/rsvp/status", {
    headers: authHeaders(user),
  });
  assert.equal(res.status, 200);
  return res.body;
};

test("rsvp routes require a valid token", async () => {
  const status = await requestJson(ctx.baseUrl, "/api/rsvp/status");
  assert.equal(status.status, 401);

  const create = await requestJson(ctx.baseUrl, "/api/rsvp", {
    method: "POST",
  });
  assert.equal(create.status, 401);

  const remove = await requestJson(ctx.baseUrl, "/api/rsvp", {
    method: "DELETE",
  });
  assert.equal(remove.status, 401);
});

test("status returns only aggregate data for the upcoming session", async () => {
  const user = await createUser("shape");
  const body = await statusOf(user);

  assert.deepEqual(
    Object.keys(body).sort(),
    [
      "iRsvped",
      "rsvpCount",
      "serverDate",
      "serverNow",
      "sessionDate",
      "sessionEndsAt",
      "sessionStartsAt",
    ].sort()
  );
  assert.equal(body.sessionDate, "2026-01-15");
  assert.equal(body.serverDate, "2026-01-15");
  assert.equal(body.rsvpCount, 0);
  assert.equal(body.iRsvped, false);
  assert.equal(body.sessionStartsAt, Date.parse("2026-01-15T14:30:00.000Z"));
  assert.equal(body.sessionEndsAt, Date.parse("2026-01-15T16:30:00.000Z"));
  assert.equal(body.serverNow, Date.parse(AT_1700_IST));

  // No identity of any kind is exposed.
  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes(user.email));
  assert.ok(!serialized.includes(user._id.toString()));
  assert.ok(!serialized.includes(user.nickname));
});

test("posting an RSVP is idempotent and counts distinct users", async () => {
  const alice = await createUser("alice");
  const bob = await createUser("bob");

  const first = await requestJson(ctx.baseUrl, "/api/rsvp", {
    method: "POST",
    headers: authHeaders(alice),
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.rsvpCount, 1);
  assert.equal(first.body.iRsvped, true);

  // Duplicate taps (sequential and concurrent) must not create extra rows.
  await requestJson(ctx.baseUrl, "/api/rsvp", {
    method: "POST",
    headers: authHeaders(alice),
  });
  await Promise.all([
    requestJson(ctx.baseUrl, "/api/rsvp", {
      method: "POST",
      headers: authHeaders(alice),
    }),
    requestJson(ctx.baseUrl, "/api/rsvp", {
      method: "POST",
      headers: authHeaders(alice),
    }),
  ]);
  assert.equal(await SessionRsvp.countDocuments({}), 1);

  const bobRes = await requestJson(ctx.baseUrl, "/api/rsvp", {
    method: "POST",
    headers: authHeaders(bob),
  });
  assert.equal(bobRes.body.rsvpCount, 2);
  assert.equal(bobRes.body.iRsvped, true);

  const aliceStatus = await statusOf(alice);
  assert.equal(aliceStatus.rsvpCount, 2);
  assert.equal(aliceStatus.iRsvped, true);
});

test("deleting an RSVP is idempotent", async () => {
  const user = await createUser("cancel");
  await requestJson(ctx.baseUrl, "/api/rsvp", {
    method: "POST",
    headers: authHeaders(user),
  });

  const first = await requestJson(ctx.baseUrl, "/api/rsvp", {
    method: "DELETE",
    headers: authHeaders(user),
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.rsvpCount, 0);
  assert.equal(first.body.iRsvped, false);

  const second = await requestJson(ctx.baseUrl, "/api/rsvp", {
    method: "DELETE",
    headers: authHeaders(user),
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.rsvpCount, 0);
  assert.equal(await SessionRsvp.countDocuments({}), 0);
});

test("after 22:00 IST the RSVP targets tomorrow's session", async () => {
  const user = await createUser("late-night");
  setNow(AT_2230_IST);

  const res = await requestJson(ctx.baseUrl, "/api/rsvp", {
    method: "POST",
    headers: authHeaders(user),
  });

  assert.equal(res.body.sessionDate, "2026-01-16");
  assert.equal(res.body.serverDate, "2026-01-15");
  assert.equal(res.body.rsvpCount, 1);
  assert.equal(
    res.body.sessionStartsAt,
    Date.parse("2026-01-16T14:30:00.000Z")
  );
  assert.equal(await SessionRsvp.countDocuments({ sessionDate: "2026-01-16" }), 1);
});

test("no reminder is sent before 19:50 IST", async () => {
  const user = await createUser("too-early");
  await subscribe(user, "too-early");
  await rsvpFor(user, "2026-01-15");

  setNow(AT_1949_IST);
  const result = await job.runRsvpReminderOnce();

  assert.equal(result.ran, false);
  assert.equal(result.reason, "outside-window");
  assert.equal(sentPushes.length, 0);
  assert.equal(await SessionReminder.countDocuments({ reminderSentAt: { $ne: null } }), 0);
});

test("reminder goes only to RSVP'd, unpaused users with the real count", async () => {
  const active = await createUser("active");
  const pausedTimed = await createUser("paused-timed");
  const pausedForever = await createUser("paused-forever");
  const detached = await createUser("detached");
  const bystander = await createUser("bystander");

  await Promise.all([
    subscribe(active, "active"),
    subscribe(pausedTimed, "paused-timed"),
    subscribe(pausedForever, "paused-forever"),
    subscribe(detached, "detached"),
    subscribe(bystander, "bystander"),
  ]);

  await Promise.all([
    rsvpFor(active, "2026-01-15"),
    rsvpFor(pausedTimed, "2026-01-15"),
    rsvpFor(pausedForever, "2026-01-15"),
    rsvpFor(detached, "2026-01-15"),
  ]);

  await PushSubscription.updateOne(
    { userId: pausedTimed._id },
    { $set: { pausedUntil: new Date("2026-01-15T16:00:00.000Z") } } // 21:30 IST
  );
  await PushSubscription.updateOne(
    { userId: pausedForever._id },
    { $set: { pausedForever: true } }
  );
  await PushSubscription.updateOne(
    { userId: detached._id },
    { $set: { detached: true } }
  );

  setNow(AT_1950_IST);
  const result = await job.runRsvpReminderOnce();

  assert.equal(result.ran, true);
  assert.equal(result.rsvpCount, 4); // real RSVP count, including paused users
  assert.equal(result.recipients, 1);
  assert.equal(result.sent, 1);
  assert.equal(sentPushes.length, 1);
  assert.equal(
    sentPushes[0].subscription.endpoint,
    fakeSubscription("active").endpoint
  );

  const payload = JSON.parse(sentPushes[0].payload);
  assert.equal(
    payload.body,
    "4 students are joining G-Chat at 8 PM. Tap to get in line."
  );
  assert.ok(!JSON.stringify(payload).includes("@"));
  assert.ok(!JSON.stringify(payload).includes(active._id.toString()));
});

test("reminder copy stays generic below the threshold and names the count at it", () => {
  const generic = "Your G-Chat session starts at 8 PM. Tap to get in line.";

  assert.equal(job.buildRsvpReminderMessage(1), generic);
  assert.equal(job.buildRsvpReminderMessage(2), generic);
  assert.equal(
    job.buildRsvpReminderMessage(3),
    "3 students are joining G-Chat at 8 PM. Tap to get in line."
  );

  const payload = JSON.parse(job.buildRsvpReminderPayload(2));
  assert.equal(payload.body, generic);
});

test("a low RSVP count sends the generic reminder without a number", async () => {
  const first = await createUser("low-count-1");
  const second = await createUser("low-count-2");
  await Promise.all([
    subscribe(first, "low-count-1"),
    subscribe(second, "low-count-2"),
  ]);
  await Promise.all([
    rsvpFor(first, "2026-01-15"),
    rsvpFor(second, "2026-01-15"),
  ]);

  setNow(AT_1950_IST);
  const result = await job.runRsvpReminderOnce();

  assert.equal(result.ran, true);
  assert.equal(result.rsvpCount, 2);
  assert.equal(sentPushes.length, 2);
  for (const push of sentPushes) {
    assert.equal(
      JSON.parse(push.payload).body,
      "Your G-Chat session starts at 8 PM. Tap to get in line."
    );
    assert.ok(!push.payload.includes("students"));
  }
});

test("the reminder is not resent on later ticks or after a simulated restart", async () => {
  const user = await createUser("once");
  await subscribe(user, "once");
  await rsvpFor(user, "2026-01-15");

  setNow(AT_1950_IST);
  const first = await job.runRsvpReminderOnce();
  assert.equal(first.ran, true);
  assert.equal(sentPushes.length, 1);

  setNow(AT_2000_IST);
  const second = await job.runRsvpReminderOnce();
  assert.equal(second.ran, false);
  assert.equal(second.reason, "already-sent");

  // A fresh module instance has no in-memory state, exactly like a restart.
  const fresh = await import(
    `../src/jobs/rsvpReminder.js?restart=${Date.now()}`
  );
  setNow(AT_2100_IST);
  const afterRestart = await fresh.runRsvpReminderOnce();
  assert.equal(afterRestart.ran, false);
  assert.equal(afterRestart.reason, "already-sent");
  assert.equal(sentPushes.length, 1);
});

test("a restart late in the window still sends the reminder once", async () => {
  const user = await createUser("catch-up");
  await subscribe(user, "catch-up");
  await rsvpFor(user, "2026-01-15");

  setNow(AT_2100_IST);
  const result = await job.runRsvpReminderOnce();

  assert.equal(result.ran, true);
  assert.equal(sentPushes.length, 1);

  setNow("2026-01-15T15:31:00.000Z"); // 21:01 IST
  const again = await job.runRsvpReminderOnce();
  assert.equal(again.ran, false);
  assert.equal(sentPushes.length, 1);
});

test("concurrent claims produce exactly one winner", async () => {
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      job.claimSessionReminder("2026-01-15", new Date(AT_1950_IST))
    )
  );

  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await SessionReminder.countDocuments({ sessionDate: "2026-01-15" }), 1);
});

test("dead subscriptions are deleted on 410 like the existing push paths", async () => {
  const gone = await createUser("gone");
  const ok = await createUser("ok");
  await subscribe(gone, "gone");
  await subscribe(ok, "ok");
  await rsvpFor(gone, "2026-01-15");
  await rsvpFor(ok, "2026-01-15");

  webpush.sendNotification = async (subscription) => {
    if (subscription.endpoint.endsWith("/gone")) {
      const err = new Error("gone");
      err.statusCode = 410;
      throw err;
    }
    sentPushes.push({ subscription });
    return { statusCode: 201 };
  };

  setNow(AT_1950_IST);
  const result = await job.runRsvpReminderOnce();

  assert.equal(result.sent, 1);
  assert.equal(result.failed, 1);
  assert.equal(await PushSubscription.countDocuments(), 1);
  const remaining = await PushSubscription.findOne({});
  assert.equal(remaining.userId.toString(), ok._id.toString());
});

test("a session with no RSVPs is not claimed, so a later RSVP can still remind", async () => {
  const user = await createUser("late-rsvp");
  await subscribe(user, "late-rsvp");

  setNow(AT_1950_IST);
  const empty = await job.runRsvpReminderOnce();
  assert.equal(empty.ran, false);
  assert.equal(empty.reason, "no-rsvps");
  assert.equal(await SessionReminder.countDocuments({}), 0);

  await rsvpFor(user, "2026-01-15");
  setNow(AT_1952_IST);
  const late = await job.runRsvpReminderOnce();
  assert.equal(late.ran, true);
  assert.equal(sentPushes.length, 1);
});

test("rsvps older than 7 days are purged and newer ones are kept", async () => {
  const oldUser = await createUser("old");
  const recentUser = await createUser("recent");

  await rsvpFor(oldUser, "2026-01-07"); // 8 days before 2026-01-15
  await rsvpFor(recentUser, "2026-01-10"); // 5 days before

  const deleted = await job.cleanupOldRsvps(new Date(AT_1700_IST));

  assert.equal(deleted, 1);
  assert.equal(await SessionRsvp.countDocuments({}), 1);
  assert.equal(
    (await SessionRsvp.findOne({})).sessionDate,
    "2026-01-10"
  );
});

test("the scheduler starts a 60-second unref timer and can be stopped", async () => {
  setNow(AT_1700_IST);

  const timer = await job.startRsvpReminderScheduler();

  assert.ok(timer);
  assert.equal(typeof timer.hasRef, "function");
  assert.equal(timer.hasRef(), false);

  job.stopRsvpReminderScheduler();
  // Let the immediate tick (started by the scheduler) finish before the DB
  // connection is torn down by the suite's after() hook.
  await new Promise((resolve) => setTimeout(resolve, 100));
});
