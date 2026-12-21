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
let enableFriendOnlineNotify;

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
  ({ enableFriendOnlineNotify } = await import(
    "../scripts/enableFriendOnlineNotify.js"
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
  notifier.setOnlinePushSender(async (recipientId) => {
    sent.push({ recipientId });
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

const makeFriendship = async (one, two, overrides = {}) => {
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
    ...overrides,
  });
};

/** Enables/disables the alert for `recipient` about `subject` only. */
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

const VALID_P256DH = Buffer.concat([
  Buffer.from([0x04]),
  Buffer.alloc(64, 1),
]).toString("base64url");
const VALID_AUTH = Buffer.alloc(16, 2).toString("base64url");

const subscribe = (user) =>
  PushSubscription.create({
    userId: user._id,
    subscription: {
      endpoint: `https://fcm.googleapis.com/fcm/send/${user._id}`,
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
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

test("a genuine return sends one push immediately, even after a short absence", async () => {
  const subject = await createUser("subject");
  const friend = await createUser("friend");
  await makeFriendship(subject, friend);
  await subscribe(friend);

  goOffline(subject, T0);

  const result = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + notifier.MIN_OFFLINE_MS + 1000
  );

  assert.equal(result.shouldNotify, true);
  assert.equal(result.offlineMs, notifier.MIN_OFFLINE_MS + 1000);
  assert.equal(result.sent, 1);
  assert.deepEqual(sent, [{ recipientId: friend._id.toString() }]);
});

test("a reconnect inside the short grace does not count as offline", async () => {
  const subject = await createUser("short");
  const friend = await createUser("shortfriend");
  await makeFriendship(subject, friend);
  await subscribe(friend);

  // Reconnect while still inside the reconnect grace period.
  notifier.registerUserOffline(subject._id.toString(), T0);
  const insideGrace = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + notifier.OFFLINE_GRACE_MS - 1000
  );

  assert.equal(insideGrace.shouldNotify, false);
  assert.equal(sent.length, 0);
});

test("a reconnect after the grace notifies immediately without a minimum absence", async () => {
  const subject = await createUser("shortgrace");
  const friend = await createUser("shortgracefriend");
  await makeFriendship(subject, friend);
  await subscribe(friend);

  // The absence is only a few seconds past the short grace, far below the old
  // 10-minute threshold. It must still be announced right away.
  notifier.registerUserOffline(subject._id.toString(), T0);
  const result = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + notifier.OFFLINE_GRACE_MS + 1000
  );

  assert.equal(result.shouldNotify, true);
  assert.equal(result.sent, 1);
  assert.deepEqual(sent, [{ recipientId: friend._id.toString() }]);
});

test("a missing offline record after a restart means no notification", async () => {
  const subject = await createUser("restart");
  const friend = await createUser("restartfriend");
  await makeFriendship(subject, friend);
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
    await makeFriendship(subject, friend);
    await subscribe(friend);

    // Establish real offline state before the simulated restart.
    goOffline(subject, T0);
    pairs.push(subject);
  }

  // Restart: all in-memory offline/cooldown state is gone.
  notifier.resetOnlineNotifier();
  notifier.setOnlinePushSender(async (recipientId) => {
    sent.push({ recipientId });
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

test("per-pair 30-minute cooldown blocks a repeat then allows it again", async () => {
  const subject = await createUser("cooldown");
  const friend = await createUser("cooldownfriend");
  await makeFriendship(subject, friend);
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

test("per-pair cooldown suppresses one friend flapping but not a different friend", async () => {
  const recipient = await createUser("sharedrecipient");
  const friendA = await createUser("firstfriend");
  const friendB = await createUser("secondfriend");
  await makeFriendship(recipient, friendA);
  await makeFriendship(recipient, friendB);
  await subscribe(recipient);

  const firstAt = T0 + notifier.MIN_OFFLINE_MS + 1000;

  goOffline(friendA, T0);
  const first = await notifier.handleUserConnected(
    friendA._id.toString(),
    firstAt
  );
  assert.equal(first.sent, 1);

  // Friend A flaps again inside the cooldown: same pair is suppressed.
  goOffline(friendA, firstAt + 1000);
  const repeat = await notifier.handleUserConnected(
    friendA._id.toString(),
    firstAt + 2000
  );
  assert.equal(repeat.shouldNotify, true);
  assert.equal(repeat.sent, 0);
  assert.equal(sent.length, 1);

  // Friend B comes online 5 minutes later. That is a different pair, so the
  // first alert about B is not delayed by A's cooldown.
  const secondAt = firstAt + 5 * 60 * 1000;
  goOffline(friendB, secondAt - notifier.MIN_OFFLINE_MS - 1000);
  const second = await notifier.handleUserConnected(
    friendB._id.toString(),
    secondAt
  );

  assert.equal(second.shouldNotify, true);
  assert.equal(second.sent, 1);
  assert.equal(sent.length, 2);

  // After 30 minutes from A's first send, A can be delivered again.
  const thirdAt = firstAt + notifier.NOTIFY_COOLDOWN_MS + 60_000;
  goOffline(friendA, thirdAt - notifier.MIN_OFFLINE_MS - 1000);
  const third = await notifier.handleUserConnected(
    friendA._id.toString(),
    thirdAt
  );

  assert.equal(third.sent, 1);
  assert.equal(sent.length, 3);
  assert.deepEqual(
    sent.map((entry) => entry.recipientId),
    [
      recipient._id.toString(),
      recipient._id.toString(),
      recipient._id.toString(),
    ]
  );
});

test("a skipped friend does not start the pair cooldown", async () => {
  const recipient = await createUser("skippedrecipient");
  const friendA = await createUser("skippedfirst");
  const friendB = await createUser("skippedsecond");
  await makeFriendship(recipient, friendA);
  await makeFriendship(recipient, friendB);

  const firstAt = T0 + notifier.MIN_OFFLINE_MS + 1000;

  // Friend A is skipped: the recipient has no push subscription yet.
  goOffline(friendA, T0);
  const first = await notifier.handleUserConnected(
    friendA._id.toString(),
    firstAt
  );
  assert.equal(first.sent, 0);

  // Once the subscription exists, friend B is delivered immediately because
  // the skipped attempt did not consume a cooldown slot.
  await subscribe(recipient);
  const secondAt = firstAt + 5 * 60 * 1000;
  goOffline(friendB, secondAt - notifier.MIN_OFFLINE_MS - 1000);
  const second = await notifier.handleUserConnected(
    friendB._id.toString(),
    secondAt
  );

  assert.equal(second.sent, 1);
  assert.equal(sent.length, 1);
});

test("appearOffline suppresses the push", async () => {
  const subject = await createUser("invisible");
  const friend = await createUser("invisiblefriend");
  await makeFriendship(subject, friend);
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
  await makeFriendship(subject, friend);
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

test("per-friend opt-in off and missing subscription both suppress the push", async () => {
  const subject = await createUser("optout");
  const friend = await createUser("optoutfriend");
  const friendship = await makeFriendship(subject, friend);

  // Turn off this one friendship's alert for the friend.
  await setNotifyFor(friendship, friend, false);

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

test("master switch off suppresses the push and does not start a cooldown", async () => {
  const subject = await createUser("masterswitch");
  const friend = await createUser("masterswitchfriend");
  await makeFriendship(subject, friend);
  await subscribe(friend);
  await ctx.User.updateOne(
    { _id: friend._id },
    { $set: { friendOnlineNotifications: false } }
  );

  goOffline(subject, T0);
  const off = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + notifier.MIN_OFFLINE_MS + 1000
  );
  assert.equal(off.sent, 0);
  assert.equal(sent.length, 0);

  // Turning it back on lets the next alert through immediately.
  await ctx.User.updateOne(
    { _id: friend._id },
    { $set: { friendOnlineNotifications: true } }
  );
  const nextAt = T0 + 2 * notifier.MIN_OFFLINE_MS;
  goOffline(subject, nextAt);
  const on = await notifier.handleUserConnected(
    subject._id.toString(),
    nextAt + notifier.MIN_OFFLINE_MS + 1000
  );

  assert.equal(on.sent, 1);
});

test("master switch on with the per-friend bell off still suppresses the push", async () => {
  const subject = await createUser("belloff");
  const friend = await createUser("bellofffriend");
  const friendship = await makeFriendship(subject, friend);
  await setNotifyFor(friendship, friend, false);
  await subscribe(friend);
  await ctx.User.updateOne(
    { _id: friend._id },
    { $set: { friendOnlineNotifications: true } }
  );

  goOffline(subject, T0);
  const result = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + notifier.MIN_OFFLINE_MS + 1000
  );

  assert.equal(result.sent, 0);
  assert.equal(sent.length, 0);
});

test("new friendships default to notifications on for both sides", async () => {
  const one = await createUser("defaultone");
  const two = await createUser("defaulttwo");

  const friendship = await makeFriendship(one, two);
  const stored = await Friendship.findById(friendship._id).lean();

  assert.equal(stored.notifyOnlineA, true);
  assert.equal(stored.notifyOnlineB, true);
});

test("the migration is idempotent and enables both sides", async () => {
  const one = await createUser("migrateone");
  const two = await createUser("migratetwo");
  const alreadyOn = await createUser("migrateon");
  await makeFriendship(
    one,
    two,
    { notifyOnlineA: false, notifyOnlineB: false }
  );
  await makeFriendship(alreadyOn, two);

  const first = await enableFriendOnlineNotify();
  assert.equal(first.matched, 1);
  assert.equal(first.modified, 1);

  const second = await enableFriendOnlineNotify();
  assert.equal(second.matched, 0);
  assert.equal(second.modified, 0);

  const stored = await Friendship.find({}).lean();
  assert.equal(stored.length, 2);
  for (const friendship of stored) {
    assert.equal(friendship.notifyOnlineA, true);
    assert.equal(friendship.notifyOnlineB, true);
  }
});

test("generic push content contains no nickname and opens /friends", async () => {
  const subject = await createUser("content");
  const friend = await createUser("contentfriend");
  await subscribe(friend);

  const original = webpush.sendNotification;
  let captured = null;
  webpush.sendNotification = async (_subscription, payload, options) => {
    captured = { raw: payload, payload: JSON.parse(payload), options };
  };

  try {
    const ok = await sendFriendOnlinePush(friend._id.toString());
    assert.equal(ok, true);
  } finally {
    webpush.sendNotification = original;
  }

  assert.equal(captured.payload.title, "G-Chat");
  assert.equal(captured.payload.body, "A friend is online. Say hi!");
  assert.equal(captured.payload.tag, "friend-online");
  assert.equal(captured.payload.url, "/friends");
  assert.equal(captured.raw.includes(subject.nickname), false);
  assert.equal(captured.options.TTL, 60);
  assert.equal(captured.options.urgency, "high");
});

test("GET /friends returns notifyOnline on by default and hides appear-offline status", async () => {
  const requester = await createUser("list");
  const friend = await createUser("listfriend");
  const friendship = await makeFriendship(requester, friend);

  presence.addUserSocket(friend._id.toString(), "list-socket");
  try {
    const beforeOptOut = await requestJson(ctx.baseUrl, "/friends", {
      headers: authHeaders(requester),
    });

    assert.equal(beforeOptOut.status, 200);
    assert.equal(beforeOptOut.body.data.friends.length, 1);
    assert.equal(beforeOptOut.body.data.friends[0].online, true);
    assert.equal(beforeOptOut.body.data.friends[0].notifyOnline, true);

    await setNotifyFor(friendship, requester, false);

    const afterOptOut = await requestJson(ctx.baseUrl, "/friends", {
      headers: authHeaders(requester),
    });
    assert.equal(afterOptOut.body.data.friends[0].notifyOnline, false);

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
  await Friendship.updateOne(
    { _id: friendship._id },
    { $set: { notifyOnlineA: false, notifyOnlineB: false } }
  );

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

test("GET and PATCH /profile expose appearOffline and the master switch", async () => {
  const user = await createUser("privacy");

  const initial = await requestJson(ctx.baseUrl, "/profile", {
    headers: authHeaders(user),
  });
  assert.equal(initial.status, 200);
  assert.equal(initial.body.data.appearOffline, false);
  assert.equal(initial.body.data.friendOnlineNotifications, true);

  const updated = await requestJson(ctx.baseUrl, "/profile", {
    method: "PATCH",
    body: { appearOffline: true },
    headers: authHeaders(user),
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.appearOffline, true);
  assert.equal(updated.body.data.friendOnlineNotifications, true);

  const notificationsOff = await requestJson(ctx.baseUrl, "/profile", {
    method: "PATCH",
    body: { friendOnlineNotifications: false },
    headers: authHeaders(user),
  });
  assert.equal(notificationsOff.status, 200);
  assert.equal(notificationsOff.body.data.appearOffline, true);
  assert.equal(notificationsOff.body.data.friendOnlineNotifications, false);

  const stored = await ctx.User.findById(user._id).select(
    "appearOffline friendOnlineNotifications"
  );
  assert.equal(stored.appearOffline, true);
  assert.equal(stored.friendOnlineNotifications, false);

  const invalidAppear = await requestJson(ctx.baseUrl, "/profile", {
    method: "PATCH",
    body: { appearOffline: "yes" },
    headers: authHeaders(user),
  });
  assert.equal(invalidAppear.status, 400);

  const invalidMaster = await requestJson(ctx.baseUrl, "/profile", {
    method: "PATCH",
    body: { friendOnlineNotifications: "yes" },
    headers: authHeaders(user),
  });
  assert.equal(invalidMaster.status, 400);

  const empty = await requestJson(ctx.baseUrl, "/profile", {
    method: "PATCH",
    body: {},
    headers: authHeaders(user),
  });
  assert.equal(empty.status, 400);
});
