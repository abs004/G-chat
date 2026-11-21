import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import { startTestServer, requestJson } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";
const T0 = 1_700_000_000_000;

let ctx;
let Friendship;
let PushSubscription;
let Conversation;
let notifier;
let presence;
let sendFriendOnlinePush;
let webpush;

let sent;
let seq = 0;

before(async () => {
  ctx = await startTestServer();

  ({ default: Friendship } = await import("../src/models/Friendship.js"));
  ({ default: PushSubscription } = await import(
    "../src/models/PushSubscription.js"
  ));
  ({ default: Conversation } = await import("../src/models/Conversation.js"));
  notifier = await import("../src/services/onlineNotifier.js");
  presence = await import("../src/sockets/presence.js");
  ({ sendFriendOnlinePush } = await import(
    "../src/controllers/pushController.js"
  ));
  ({ default: webpush } = await import("web-push"));
});

after(async () => {
  notifier.resetOnlineNotifier();
  await ctx.close();
});

beforeEach(async () => {
  notifier.resetOnlineNotifier();
  sent = [];
  notifier.setOnlinePushSender(async (recipientId, nickname) => {
    sent.push({ recipientId, nickname });
    return true;
  });

  await Promise.all([
    Friendship.deleteMany({}),
    PushSubscription.deleteMany({}),
    Conversation.deleteMany({}),
    ctx.User.deleteMany({}),
  ]);
});

const createUser = async (label) => {
  seq += 1;
  const nickname = `${label}${seq}`;
  return ctx.User.create({
    email: `${label}-${seq}@gecskp.ac.in`,
    password: "irrelevant",
    isVerified: true,
    nickname,
    nicknameNormalized: nickname.toLowerCase(),
    avatarSeed: "test-seed",
  });
};

const makeFriendship = async (one, two) => {
  const ids = [one._id.toString(), two._id.toString()].sort();
  const conversation = await Conversation.create({
    participants: [one._id, two._id],
    isActive: false,
  });

  return Friendship.create({
    userA: ids[0],
    userB: ids[1],
    pairKey: `${ids[0]}_${ids[1]}`,
    status: "accepted",
    requestedBy: one._id,
    conversationId: conversation._id,
    acceptedAt: new Date(),
  });
};

/** Enables the alert for `recipient` about `subject` only. */
const setNotifyFor = async (friendship, recipient, enabled = true) => {
  const recipientIsA =
    friendship.userA.toString() === recipient._id.toString();
  const field = recipientIsA ? "notifyOnlineA" : "notifyOnlineB";
  await Friendship.updateOne(
    { _id: friendship._id },
    { $set: { [field]: enabled } }
  );
  friendship[field] = enabled;
};

const subscribe = (user) =>
  PushSubscription.create({
    userId: user._id,
    subscription: {
      endpoint: `https://push.example/${user._id}`,
      keys: { p256dh: "test-p256dh", auth: "test-auth" },
    },
    detached: false,
  });

/** Simulates a disconnect followed by the 60-second grace period elapsing. */
const goOffline = (user, atMs) => {
  const id = user._id.toString();
  notifier.registerUserOffline(id, atMs);
  notifier.confirmUserOffline(id);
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

test("offline for 10+ minutes sends one push to an opted-in offline friend", async () => {
  const subject = await createUser("subject");
  const friend = await createUser("friend");
  const friendship = await makeFriendship(subject, friend);
  await setNotifyFor(friendship, friend, true);
  await subscribe(friend);

  goOffline(subject, T0);

  const result = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + notifier.MIN_OFFLINE_MS + 1000
  );

  assert.equal(result.shouldNotify, true);
  assert.equal(result.offlineMs, notifier.MIN_OFFLINE_MS + 1000);
  assert.equal(result.sent, 1);
  assert.deepEqual(sent, [
    {
      recipientId: friend._id.toString(),
      nickname: subject.nickname,
    },
  ]);
});

test("short reconnect does not count as offline", async () => {
  const subject = await createUser("short");
  const friend = await createUser("shortfriend");
  const friendship = await makeFriendship(subject, friend);
  await setNotifyFor(friendship, friend, true);
  await subscribe(friend);

  // Reconnect while still inside the 60-second grace period.
  notifier.registerUserOffline(subject._id.toString(), T0);
  const insideGrace = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + 30_000
  );

  assert.equal(insideGrace.shouldNotify, false);
  assert.equal(sent.length, 0);

  // Grace elapsed, but the absence was shorter than 10 minutes.
  goOffline(subject, T0 + 60_000);
  const shortAbsence = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + 5 * 60 * 1000
  );

  assert.equal(shortAbsence.shouldNotify, false);
  assert.equal(sent.length, 0);
});

test("a missing offline record after a restart means no notification", async () => {
  const subject = await createUser("restart");
  const friend = await createUser("restartfriend");
  const friendship = await makeFriendship(subject, friend);
  await setNotifyFor(friendship, friend, true);
  await subscribe(friend);

  // No registerUserOffline record exists for this user in this process, which
  // is exactly the state right after a restart/deploy.
  const result = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + 24 * 60 * 60 * 1000
  );

  assert.equal(result.shouldNotify, false);
  assert.equal(result.offlineMs, 0);
  assert.equal(result.sent, 0);
  assert.equal(sent.length, 0);
});

test("a server restart followed by mass reconnects sends zero notifications", async () => {
  const pairs = [];

  for (let i = 0; i < 3; i += 1) {
    const subject = await createUser(`mass${i}`);
    const friend = await createUser(`massfriend${i}`);
    const friendship = await makeFriendship(subject, friend);
    await setNotifyFor(friendship, friend, true);
    await subscribe(friend);

    // Establish real offline state before the simulated restart.
    goOffline(subject, T0);
    pairs.push(subject);
  }

  // Restart: all in-memory offline/cooldown state is gone.
  notifier.resetOnlineNotifier();
  notifier.setOnlinePushSender(async (recipientId, nickname) => {
    sent.push({ recipientId, nickname });
    return true;
  });

  for (const subject of pairs) {
    const result = await notifier.handleUserConnected(
      subject._id.toString(),
      T0 + 2 * 60 * 60 * 1000
    );
    assert.equal(result.shouldNotify, false);
    assert.equal(result.sent, 0);
  }

  assert.equal(sent.length, 0);
});

test("30-minute cooldown blocks a repeat then allows it again", async () => {
  const subject = await createUser("cooldown");
  const friend = await createUser("cooldownfriend");
  const friendship = await makeFriendship(subject, friend);
  await setNotifyFor(friendship, friend, true);
  await subscribe(friend);

  const firstConnectAt = T0 + notifier.MIN_OFFLINE_MS + 1000;

  goOffline(subject, T0);
  const first = await notifier.handleUserConnected(
    subject._id.toString(),
    firstConnectAt
  );
  assert.equal(first.sent, 1);

  // Back online and offline again shortly afterwards: still inside cooldown.
  const secondOfflineAt = firstConnectAt + 1000;
  goOffline(subject, secondOfflineAt);
  const second = await notifier.handleUserConnected(
    subject._id.toString(),
    secondOfflineAt + notifier.MIN_OFFLINE_MS + 1000
  );

  assert.equal(second.shouldNotify, true);
  assert.equal(second.sent, 0);
  assert.equal(sent.length, 1);

  // After the 30-minute window a new absence is delivered again.
  const thirdOfflineAt = firstConnectAt + notifier.NOTIFY_COOLDOWN_MS + 1000;
  goOffline(subject, thirdOfflineAt);
  const third = await notifier.handleUserConnected(
    subject._id.toString(),
    thirdOfflineAt + notifier.MIN_OFFLINE_MS + 1000
  );

  assert.equal(third.sent, 1);
  assert.equal(sent.length, 2);
});

test("appearOffline suppresses the push", async () => {
  const subject = await createUser("invisible");
  const friend = await createUser("invisiblefriend");
  const friendship = await makeFriendship(subject, friend);
  await setNotifyFor(friendship, friend, true);
  await subscribe(friend);
  await ctx.User.updateOne(
    { _id: subject._id },
    { $set: { appearOffline: true } }
  );

  goOffline(subject, T0);
  const result = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + notifier.MIN_OFFLINE_MS + 1000
  );

  assert.equal(result.shouldNotify, true);
  assert.equal(result.sent, 0);
  assert.equal(result.reason, "APPEAR_OFFLINE");
  assert.equal(sent.length, 0);
});

test("a friend who is already online is not notified", async () => {
  const subject = await createUser("onlinecheck");
  const friend = await createUser("onlinefriend");
  const friendship = await makeFriendship(subject, friend);
  await setNotifyFor(friendship, friend, true);
  await subscribe(friend);

  presence.addUserSocket(friend._id.toString(), "online-check-socket");
  try {
    goOffline(subject, T0);
    const result = await notifier.handleUserConnected(
      subject._id.toString(),
      T0 + notifier.MIN_OFFLINE_MS + 1000
    );

    assert.equal(result.sent, 0);
    assert.equal(sent.length, 0);
  } finally {
    presence.removeUserSocket(friend._id.toString(), "online-check-socket");
  }
});

test("opt-in off and missing subscription both suppress the push", async () => {
  const subject = await createUser("optout");
  const friend = await createUser("optoutfriend");
  const friendship = await makeFriendship(subject, friend);

  // Default is false on both sides.
  goOffline(subject, T0);
  const off = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + notifier.MIN_OFFLINE_MS + 1000
  );
  assert.equal(off.sent, 0);

  await setNotifyFor(friendship, friend, true);

  // Opted in, but no push subscription on the friend's account.
  goOffline(subject, T0 + 2 * notifier.MIN_OFFLINE_MS);
  const noSub = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + 3 * notifier.MIN_OFFLINE_MS + 1000
  );
  assert.equal(noSub.sent, 0);

  await subscribe(friend);
  goOffline(subject, T0 + 4 * notifier.MIN_OFFLINE_MS);
  const on = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + 5 * notifier.MIN_OFFLINE_MS + 1000
  );
  assert.equal(on.sent, 1);
});

test("online push content uses only the nickname and opens /friends", async () => {
  const subject = await createUser("content");
  const friend = await createUser("contentfriend");
  await subscribe(friend);

  const original = webpush.sendNotification;
  let captured = null;
  webpush.sendNotification = async (_subscription, payload, options) => {
    captured = { payload: JSON.parse(payload), options };
  };

  try {
    const ok = await sendFriendOnlinePush(friend._id.toString(), subject.nickname);
    assert.equal(ok, true);
  } finally {
    webpush.sendNotification = original;
  }

  assert.equal(captured.payload.title, "G-Chat");
  assert.equal(
    captured.payload.body,
    `${subject.nickname} is online. Say hi?`
  );
  assert.equal(captured.payload.url, "/friends");
  assert.equal(captured.options.TTL, 600);
  assert.equal(captured.options.urgency, "normal");
});

test("GET /friends returns notifyOnline and hides appear-offline status", async () => {
  const requester = await createUser("list");
  const friend = await createUser("listfriend");
  const friendship = await makeFriendship(requester, friend);

  presence.addUserSocket(friend._id.toString(), "list-socket");
  try {
    const beforeOptIn = await requestJson(ctx.baseUrl, "/friends", {
      headers: authHeaders(requester),
    });

    assert.equal(beforeOptIn.status, 200);
    assert.equal(beforeOptIn.body.data.friends.length, 1);
    assert.equal(beforeOptIn.body.data.friends[0].online, true);
    assert.equal(beforeOptIn.body.data.friends[0].notifyOnline, false);

    await setNotifyFor(friendship, requester, true);

    const afterOptIn = await requestJson(ctx.baseUrl, "/friends", {
      headers: authHeaders(requester),
    });
    assert.equal(afterOptIn.body.data.friends[0].notifyOnline, true);

    await ctx.User.updateOne(
      { _id: friend._id },
      { $set: { appearOffline: true } }
    );

    const hidden = await requestJson(ctx.baseUrl, "/friends", {
      headers: authHeaders(requester),
    });
    assert.equal(hidden.body.data.friends[0].online, false);
  } finally {
    presence.removeUserSocket(friend._id.toString(), "list-socket");
  }
});

test("PATCH /friends/:id/notify only updates the requester's side", async () => {
  const one = await createUser("patchone");
  const two = await createUser("patchtwo");
  const outsider = await createUser("patchoutsider");
  const friendship = await makeFriendship(one, two);

  const enabled = await requestJson(
    ctx.baseUrl,
    `/friends/${friendship._id}/notify`,
    {
      method: "PATCH",
      body: { enabled: true },
      headers: authHeaders(one),
    }
  );
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.data.notifyOnline, true);

  const stored = await Friendship.findById(friendship._id);
  const oneIsA = stored.userA.toString() === one._id.toString();
  assert.equal(oneIsA ? stored.notifyOnlineA : stored.notifyOnlineB, true);
  assert.equal(oneIsA ? stored.notifyOnlineB : stored.notifyOnlineA, false);

  const notMember = await requestJson(
    ctx.baseUrl,
    `/friends/${friendship._id}/notify`,
    {
      method: "PATCH",
      body: { enabled: true },
      headers: authHeaders(outsider),
    }
  );
  assert.equal(notMember.status, 404);

  const invalid = await requestJson(
    ctx.baseUrl,
    `/friends/${friendship._id}/notify`,
    {
      method: "PATCH",
      body: { enabled: "yes" },
      headers: authHeaders(one),
    }
  );
  assert.equal(invalid.status, 400);
});

test("PATCH /profile toggles appearOffline", async () => {
  const user = await createUser("privacy");

  const initial = await requestJson(ctx.baseUrl, "/profile", {
    headers: authHeaders(user),
  });
  assert.equal(initial.status, 200);
  assert.equal(initial.body.data.appearOffline, false);

  const updated = await requestJson(ctx.baseUrl, "/profile", {
    method: "PATCH",
    body: { appearOffline: true },
    headers: authHeaders(user),
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.appearOffline, true);

  const stored = await ctx.User.findById(user._id).select("appearOffline");
  assert.equal(stored.appearOffline, true);

  const invalid = await requestJson(ctx.baseUrl, "/profile", {
    method: "PATCH",
    body: { appearOffline: "yes" },
    headers: authHeaders(user),
  });
  assert.equal(invalid.status, 400);
});
