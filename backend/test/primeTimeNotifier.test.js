import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import { startTestServer, requestJson } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";
const AT_2000_IST = "2026-01-15T14:30:00.000Z"; // 20:00 IST
const AT_1959_IST = "2026-01-15T14:29:00.000Z"; // 19:59 IST
const AT_2010_IST = "2026-01-15T14:40:00.000Z"; // 20:10 IST
const AT_2300_IST = "2026-01-15T17:30:00.000Z"; // 23:00 IST
const NEXT_DAY_2000_IST = "2026-01-16T14:30:00.000Z";

let ctx;
let PushSubscription;
let JobRun;
let Conversation;
let SessionRsvp;
let webpush;
let presence;
let pushPause;
let job;

let sentPushes = [];
let logs = [];

const originalConsoleLog = console.log;
const originalConsoleError = console.error;
let originalSendNotification;

before(async () => {
  ctx = await startTestServer({
    PRIME_TIME_ENABLED: "true",
    PRIME_TIME_HOUR_IST: "20",
    PRIME_TIME_CATCHUP_MINUTES: "60",
  });

  ({ default: PushSubscription } = await import(
    "../src/models/PushSubscription.js"
  ));
  ({ default: JobRun } = await import("../src/models/JobRun.js"));
  ({ default: Conversation } = await import(
    "../src/models/Conversation.js"
  ));
  ({ default: SessionRsvp } = await import(
    "../src/models/SessionRsvp.js"
  ));
  ({ default: webpush } = await import("web-push"));
  presence = await import("../src/sockets/presence.js");
  pushPause = await import("../src/services/pushPause.js");
  job = await import("../src/jobs/primeTimeNotifier.js");

  // The concurrency test needs the unique `name` index to be in place.
  await JobRun.init();

  originalSendNotification = webpush.sendNotification;

  console.log = (...args) => {
    logs.push(args.join(" "));
  };
  console.error = () => {};
});

after(async () => {
  job.stopPrimeTimeNotifier();
  webpush.sendNotification = originalSendNotification;
  console.log = originalConsoleLog;
  console.error = originalConsoleError;
  job.resetPrimeTimeNowProvider();
  pushPause.resetNowProvider();
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([
    PushSubscription.deleteMany({}),
    JobRun.deleteMany({}),
    Conversation.deleteMany({}),
    SessionRsvp.deleteMany({}),
    ctx.User.deleteMany({}),
  ]);

  sentPushes = [];
  logs = [];
  webpush.sendNotification = async (subscription, payload, options) => {
    sentPushes.push({ subscription, payload, options });
    return { statusCode: 201 };
  };

  setNow(AT_2000_IST);
});

const setNow = (iso) => {
  const instant = new Date(iso);
  pushPause.setNowProvider(() => instant);
  job.setPrimeTimeNowProvider(() => instant);
  return instant;
};

const fakeSubscription = (label) => ({
  endpoint: `https://push.example/${label}`,
  keys: { p256dh: "test-p256dh", auth: "test-auth" },
});

const createUser = (suffix, overrides = {}) =>
  ctx.User.create({
    email: `prime-${suffix}@gecskp.ac.in`,
    password: "irrelevant",
    isVerified: true,
    nickname: `prime-${suffix}`,
    ...overrides,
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

const payloadOf = (push) => JSON.parse(push.payload);

test("does not send before 20:00 IST and sends at 20:00", async () => {
  const user = await createUser("on-time");
  await subscribe(user, "on-time");

  setNow(AT_1959_IST);
  const early = await job.runPrimeTimeOnce();

  assert.equal(early.ran, false);
  assert.equal(early.reason, "outside-window");
  assert.equal(sentPushes.length, 0);
  assert.equal(await JobRun.countDocuments(), 0);

  setNow(AT_2000_IST);
  const onTime = await job.runPrimeTimeOnce();

  assert.equal(onTime.ran, true);
  assert.equal(onTime.dateKey, "2026-01-15");
  assert.equal(sentPushes.length, 1);

  const payload = payloadOf(sentPushes[0]);
  assert.deepEqual(payload, {
    title: "Prime time on G-Chat 💬",
    body: "It's 8 PM, a great time to meet someone new. Hop in!",
    tag: "gchat-prime-time",
    url: "/chat-landing",
    icon: "/favicon-96x96.png",
    badge: "/favicon-96x96.png",
  });
  assert.deepEqual(sentPushes[0].options, { TTL: 3600, urgency: "normal" });
});

test("two ticks produce exactly one run", async () => {
  const user = await createUser("two-ticks");
  await subscribe(user, "two-ticks");
  setNow(AT_2000_IST);

  const first = await job.runPrimeTimeOnce();
  const second = await job.runPrimeTimeOnce();

  assert.equal(first.ran, true);
  assert.equal(second.ran, false);
  assert.equal(second.reason, "already-claimed");
  assert.equal(sentPushes.length, 1);
  assert.equal(await JobRun.countDocuments(), 1);
});

test("the broadcast skips RSVP'd users, uses the real count, and keeps the generic text below the threshold", async () => {
  const rsvped = await createUser("rsvped");
  const notRsvped = await createUser("not-rsvped");
  const rsvpedNoSubscription = await createUser("rsvped-no-sub");

  await Promise.all([
    subscribe(rsvped, "rsvped"),
    subscribe(notRsvped, "not-rsvped"),
  ]);
  await Promise.all([
    SessionRsvp.create({ user: rsvped._id, sessionDate: "2026-01-15" }),
    SessionRsvp.create({
      user: rsvpedNoSubscription._id,
      sessionDate: "2026-01-15",
    }),
  ]);

  setNow(AT_2000_IST);
  const result = await job.runPrimeTimeOnce();

  assert.equal(result.ran, true);
  // The count is the real number of RSVPs, including users without a browser
  // subscription; it is not the number of pushes.
  assert.equal(result.rsvpCount, 2);
  assert.equal(result.candidates, 1);
  // RSVP'd users are not misreported as paused.
  assert.equal(result.skipped.paused, 0);
  assert.equal(sentPushes.length, 1);
  assert.equal(
    sentPushes[0].subscription.endpoint,
    fakeSubscription("not-rsvped").endpoint
  );

  const payload = payloadOf(sentPushes[0]);
  assert.equal(payload.title, "Prime time on G-Chat 💬");
  // Two RSVPs is below RSVP_PUSH_MIN_COUNT, so the original text is kept.
  assert.equal(
    payload.body,
    "It's 8 PM, a great time to meet someone new. Hop in!"
  );
  assert.equal(payload.tag, "gchat-prime-time");
  assert.ok(!sentPushes[0].payload.includes(rsvped._id.toString()));
  assert.ok(!sentPushes[0].payload.includes("@"));
  assert.ok(!sentPushes[0].payload.includes("userId"));

  // The exactly-once JobRun claim is unchanged.
  const again = await job.runPrimeTimeOnce();
  assert.equal(again.ran, false);
  assert.equal(again.reason, "already-claimed");
  assert.equal(await JobRun.countDocuments(), 1);
  assert.equal(sentPushes.length, 1);
});

test("the broadcast names the count once it reaches the threshold", async () => {
  const notRsvped = await createUser("thr-not-rsvp");
  await subscribe(notRsvped, "thr-not-rsvp");

  const rsvpedUsers = await Promise.all([
    createUser("thr-rsvp-1"),
    createUser("thr-rsvp-2"),
    createUser("thr-rsvp-3"),
  ]);
  await Promise.all(
    rsvpedUsers.map((user) =>
      SessionRsvp.create({ user: user._id, sessionDate: "2026-01-15" })
    )
  );

  setNow(AT_2000_IST);
  const result = await job.runPrimeTimeOnce();

  assert.equal(result.ran, true);
  assert.equal(result.rsvpCount, 3);
  assert.equal(result.candidates, 1);
  assert.equal(sentPushes.length, 1);
  assert.equal(
    sentPushes[0].subscription.endpoint,
    fakeSubscription("thr-not-rsvp").endpoint
  );

  const payload = payloadOf(sentPushes[0]);
  assert.equal(payload.title, "Prime time on G-Chat 💬");
  assert.equal(
    payload.body,
    "3 students are joining G-Chat tonight. Tap to get in line."
  );
  assert.ok(!sentPushes[0].payload.includes(rsvpedUsers[0]._id.toString()));
  assert.ok(!sentPushes[0].payload.includes("@"));
});

test("the broadcast keeps the current text when the session has no RSVPs", async () => {
  const user = await createUser("no-rsvp");
  const otherSession = await createUser("other-session");
  await subscribe(user, "no-rsvp");
  // An RSVP for a different session date must not leak into tonight's count.
  await SessionRsvp.create({
    user: otherSession._id,
    sessionDate: "2026-01-14",
  });

  setNow(AT_2000_IST);
  const result = await job.runPrimeTimeOnce();

  assert.equal(result.rsvpCount, 0);
  assert.equal(sentPushes.length, 1);
  assert.equal(
    payloadOf(sentPushes[0]).body,
    "It's 8 PM, a great time to meet someone new. Hop in!"
  );
});

test("a simulated restart the same day does not resend", async () => {
  const user = await createUser("restart");
  await subscribe(user, "restart");
  setNow(AT_2000_IST);

  await job.runPrimeTimeOnce();
  assert.equal(sentPushes.length, 1);

  // A fresh module instance simulates a new process with no in-memory state.
  const fresh = await import(
    `../src/jobs/primeTimeNotifier.js?restart=${Date.now()}`
  );
  fresh.setPrimeTimeNowProvider(() => new Date(AT_2000_IST));

  const afterRestart = await fresh.runPrimeTimeOnce();

  assert.equal(afterRestart.ran, false);
  assert.equal(afterRestart.reason, "already-claimed");
  assert.equal(sentPushes.length, 1);
  assert.equal(await JobRun.countDocuments(), 1);
});

test("a restart inside the catch-up window sends once", async () => {
  const user = await createUser("catch-up");
  await subscribe(user, "catch-up");
  setNow(AT_2010_IST);

  const first = await job.runPrimeTimeOnce();
  assert.equal(first.ran, true);
  assert.equal(sentPushes.length, 1);

  setNow("2026-01-15T14:41:00.000Z");
  const again = await job.runPrimeTimeOnce();

  assert.equal(again.ran, false);
  assert.equal(again.reason, "already-claimed");
  assert.equal(sentPushes.length, 1);
});

test("a restart after the catch-up window skips that day and the next day sends", async () => {
  const user = await createUser("late");
  await subscribe(user, "late");

  setNow(AT_2300_IST);
  const late = await job.runPrimeTimeOnce();

  assert.equal(late.ran, false);
  assert.equal(late.reason, "outside-window");
  assert.equal(sentPushes.length, 0);
  assert.equal(await JobRun.countDocuments(), 0);

  setNow(NEXT_DAY_2000_IST);
  const nextDay = await job.runPrimeTimeOnce();

  assert.equal(nextDay.ran, true);
  assert.equal(nextDay.dateKey, "2026-01-16");
  assert.equal(sentPushes.length, 1);
  assert.equal(await JobRun.countDocuments(), 1);
});

test("two concurrent claimers produce exactly one winner", async () => {
  const results = await Promise.all([
    job.claimPrimeTimeRun("2026-01-15"),
    job.claimPrimeTimeRun("2026-01-15"),
  ]);

  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await JobRun.countDocuments(), 1);

  const document = await JobRun.findOne({ name: job.PRIME_TIME_JOB_NAME });
  assert.equal(document.lastRunDate, "2026-01-15");
});

test("IST time is independent of the server timezone and crosses UTC midnight", () => {
  const at2000Ist = new Date(AT_2000_IST);
  const at2000IstParts = job.getIstDateTime(at2000Ist);
  assert.equal(at2000IstParts.hour, 20);
  assert.equal(at2000IstParts.minute, 0);
  assert.equal(job.getIstDateKey(at2000Ist), "2026-01-15");
  assert.equal(
    job.getPrimeTimeWindow(at2000Ist, {
      enabled: true,
      hourIst: 20,
      catchupMinutes: 60,
    }).inWindow,
    true
  );

  // 20:00 UTC is 01:30 IST on the next calendar day.
  const afterUtcMidnight = new Date("2026-01-15T20:00:00.000Z");
  const afterParts = job.getIstDateTime(afterUtcMidnight);
  assert.equal(afterParts.hour, 1);
  assert.equal(afterParts.minute, 30);
  assert.equal(job.getIstDateKey(afterUtcMidnight), "2026-01-16");
  assert.equal(
    job.getPrimeTimeWindow(afterUtcMidnight, {
      enabled: true,
      hourIst: 20,
      catchupMinutes: 60,
    }).inWindow,
    false
  );
});

test("paused, banned, in-chat and online users are excluded", async () => {
  const active = await createUser("active");
  const pausedForever = await createUser("paused-forever");
  const pausedTimed = await createUser("paused-timed");
  const banned = await createUser("banned", {
    isBanned: true,
    banExpiresAt: null,
  });
  const inChat = await createUser("in-chat");
  const online = await createUser("online");
  const chatPartner = await createUser("chat-partner");

  await Promise.all([
    subscribe(active, "active"),
    subscribe(pausedForever, "paused-forever"),
    subscribe(pausedTimed, "paused-timed"),
    subscribe(banned, "banned"),
    subscribe(inChat, "in-chat"),
    subscribe(online, "online"),
  ]);

  await PushSubscription.updateOne(
    { userId: pausedForever._id },
    { $set: { pausedForever: true } }
  );
  await PushSubscription.updateOne(
    { userId: pausedTimed._id },
    { $set: { pausedUntil: new Date("2026-01-15T14:45:00.000Z") } }
  );
  await Conversation.create({
    participants: [inChat._id, chatPartner._id],
    isActive: true,
  });

  const socketId = "prime-time-online-socket";
  presence.addUserSocket(online._id.toString(), socketId);

  try {
    setNow(AT_2000_IST);
    const result = await job.runPrimeTimeOnce();

    assert.equal(result.ran, true);
    assert.equal(sentPushes.length, 1);
    assert.equal(
      sentPushes[0].subscription.endpoint,
      fakeSubscription("active").endpoint
    );
    assert.deepEqual(result.skipped, {
      paused: 2,
      banned: 1,
      inConversation: 1,
      online: 1,
    });
  } finally {
    presence.removeUserSocket(online._id.toString(), socketId);
  }
});

test("detached subscriptions are excluded from prime time", async () => {
  const active = await createUser("prime-attached");
  const detached = await createUser("prime-detached");

  await Promise.all([
    subscribe(active, "prime-attached"),
    subscribe(detached, "prime-detached"),
  ]);
  await PushSubscription.updateOne(
    { userId: detached._id },
    { $set: { detached: true } }
  );

  setNow(AT_2000_IST);
  const result = await job.runPrimeTimeOnce();

  assert.equal(result.ran, true);
  assert.equal(sentPushes.length, 1);
  assert.equal(
    sentPushes[0].subscription.endpoint,
    fakeSubscription("prime-attached").endpoint
  );
  // Detached documents are not counted as paused.
  assert.equal(result.skipped.paused, 0);
});

test("dead subscriptions are deleted on 410 and 404", async () => {
  const gone = await createUser("gone");
  const missing = await createUser("missing");
  const ok = await createUser("ok");

  await Promise.all([
    subscribe(gone, "gone"),
    subscribe(missing, "missing"),
    subscribe(ok, "ok"),
  ]);

  webpush.sendNotification = async (subscription) => {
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
    sentPushes.push({ subscription });
    return { statusCode: 201 };
  };

  setNow(AT_2000_IST);
  const result = await job.runPrimeTimeOnce();

  assert.equal(result.sent, 1);
  assert.equal(result.failed, 2);
  assert.equal(await PushSubscription.countDocuments(), 1);

  const remaining = await PushSubscription.findOne({});
  assert.equal(remaining.userId.toString(), ok._id.toString());
});

test("the payload contains no user ids or emails", async () => {
  const user = await createUser("private");
  await subscribe(user, "private");

  setNow(AT_2000_IST);
  await job.runPrimeTimeOnce();

  assert.equal(sentPushes.length, 1);
  const payload = sentPushes[0].payload;

  assert.ok(!payload.includes(user._id.toString()));
  assert.ok(!payload.includes(user.email));
  assert.ok(!payload.includes("userId"));
  assert.ok(!payload.includes("@"));
});

test("the admin test endpoint requires admin and only sends to the caller", async () => {
  const admin = await createUser("admin", { isAdmin: true });
  const other = await createUser("other");
  await subscribe(admin, "admin");
  await subscribe(other, "other");

  // An existing claim for today must not block the manual test.
  await JobRun.create({
    name: job.PRIME_TIME_JOB_NAME,
    lastRunDate: "2026-01-15",
    lastRunAt: new Date(AT_2000_IST),
  });

  // Outside the normal run window, too.
  setNow("2026-01-15T05:00:00.000Z"); // 10:30 IST

  const sent = await requestJson(
    ctx.baseUrl,
    "/admin/push/prime-time/test",
    { method: "POST", headers: authHeaders(admin) }
  );

  assert.equal(sent.status, 200);
  assert.deepEqual(sent.body, { sent: true });
  assert.equal(sentPushes.length, 1);
  assert.equal(
    sentPushes[0].subscription.endpoint,
    fakeSubscription("admin").endpoint
  );

  const forbidden = await requestJson(
    ctx.baseUrl,
    "/admin/push/prime-time/test",
    { method: "POST", headers: authHeaders(other) }
  );
  assert.equal(forbidden.status, 403);
  assert.equal(sentPushes.length, 1);

  const unauthenticated = await requestJson(
    ctx.baseUrl,
    "/admin/push/prime-time/test",
    { method: "POST" }
  );
  assert.equal(unauthenticated.status, 401);
  assert.equal(sentPushes.length, 1);

  await PushSubscription.updateOne(
    { userId: admin._id },
    { $set: { pausedForever: true } }
  );
  const paused = await requestJson(
    ctx.baseUrl,
    "/admin/push/prime-time/test",
    { method: "POST", headers: authHeaders(admin) }
  );
  assert.deepEqual(paused.body, { sent: false });
  assert.equal(sentPushes.length, 1);

  // A detached subscription is treated exactly like no subscription.
  await PushSubscription.updateOne(
    { userId: admin._id },
    { $set: { pausedForever: false, detached: true } }
  );
  const detached = await requestJson(
    ctx.baseUrl,
    "/admin/push/prime-time/test",
    { method: "POST", headers: authHeaders(admin) }
  );
  assert.deepEqual(detached.body, { sent: false });
  assert.equal(sentPushes.length, 1);
});

test("the scheduler starts a 30-second unref timer and can be stopped", async () => {
  setNow(AT_2300_IST);

  const timer = await job.startPrimeTimeNotifier();

  assert.ok(timer);
  assert.equal(typeof timer.hasRef, "function");
  assert.equal(timer.hasRef(), false);

  job.stopPrimeTimeNotifier();
});

test("missing or invalid prime-time env vars fall back to safe defaults", () => {
  assert.deepEqual(job.readPrimeTimeConfig({}), {
    enabled: true,
    hourIst: 20,
    catchupMinutes: 60,
  });

  assert.deepEqual(
    job.readPrimeTimeConfig({
      PRIME_TIME_ENABLED: "false",
      PRIME_TIME_HOUR_IST: "not-a-number",
      PRIME_TIME_CATCHUP_MINUTES: "-3",
    }),
    {
      enabled: false,
      hourIst: 20,
      catchupMinutes: 60,
    }
  );
});

test("a run logs one summary line without endpoints", async () => {
  const user = await createUser("summary");
  await subscribe(user, "summary");

  setNow(AT_2000_IST);
  logs = [];
  await job.runPrimeTimeOnce();

  const summaries = logs.filter((line) => line.startsWith("[PrimeTime]"));
  assert.equal(summaries.length, 1);
  assert.match(summaries[0], /candidates=1/);
  assert.match(summaries[0], /sent=1/);
  assert.match(summaries[0], /failed=0/);
  assert.ok(!summaries[0].includes("https://push.example"));
});
