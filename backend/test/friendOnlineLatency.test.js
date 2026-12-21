import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

import { startTestServer } from "./helpers/harness.js";

const T0 = 1_700_000_000_000;

let ctx;
let Friendship;
let Conversation;
let PushSubscription;
let notifier;
let presence;
let sent;
let seq = 0;

before(async () => {
  ctx = await startTestServer();

  ({ default: Friendship } = await import("../src/models/Friendship.js"));
  ({ default: Conversation } = await import("../src/models/Conversation.js"));
  ({ default: PushSubscription } = await import(
    "../src/models/PushSubscription.js"
  ));
  notifier = await import("../src/services/onlineNotifier.js");
  presence = await import("../src/sockets/presence.js");
});

after(async () => {
  notifier.resetOnlineNotifier();
  await ctx.close();
});

beforeEach(async () => {
  notifier.resetOnlineNotifier();
  sent = [];
  notifier.setOnlinePushSender(async (recipientId) => {
    sent.push({ recipientId, at: performance.now() });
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

/** Marks the user offline and completes the short reconnect grace. */
const goOffline = (user) => {
  const id = user._id.toString();
  notifier.registerUserOffline(id, T0);
  notifier.confirmUserOffline(id);
};

test("first socket connect -> push send is immediate", async (t) => {
  const subject = await createUser("latency-subject");
  const friend = await createUser("latency-friend");
  await makeFriendship(subject, friend);
  await subscribe(friend);

  goOffline(subject);

  // This mirrors the socket connect handler for the first socket after a
  // genuine absence: record presence, then call the notifier helper.
  const started = performance.now();
  presence.addUserSocket(subject._id.toString(), "latency-socket");
  try {
    const result = await notifier.handleUserConnected(
      subject._id.toString(),
      T0 + 1000
    );
    const finished = performance.now();

    assert.equal(result.shouldNotify, true);
    assert.equal(result.sent, 1);
    assert.equal(sent.length, 1);

    const connectToSendMs = sent[0].at - started;
    const totalMs = finished - started;

    t.diagnostic(`connect -> push send: ${connectToSendMs.toFixed(2)} ms`);
    t.diagnostic(`connect -> handler finish: ${totalMs.toFixed(2)} ms`);

    // The server-side work is a batched DB lookup plus a mocked provider call.
    // Keep a generous ceiling so slow CI machines do not make this flaky.
    assert.ok(
      connectToSendMs < 1000,
      `push send took ${connectToSendMs.toFixed(2)} ms`
    );
  } finally {
    presence.removeUserSocket(subject._id.toString(), "latency-socket");
  }
});

test("multiple friends are sent in parallel, not one after another", async (t) => {
  const subject = await createUser("parallel-subject");
  const friends = [];

  for (let i = 0; i < 5; i += 1) {
    const friend = await createUser(`parallel-friend${i}`);
    await makeFriendship(subject, friend);
    await subscribe(friend);
    friends.push(friend);
  }

  // Every provider call takes 60 ms. Sequential sends would need ~300 ms.
  notifier.setOnlinePushSender(async (recipientId) => {
    sent.push({ recipientId, at: performance.now() });
    await new Promise((resolve) => setTimeout(resolve, 60));
    return true;
  });

  goOffline(subject);

  const started = performance.now();
  const result = await notifier.handleUserConnected(
    subject._id.toString(),
    T0 + 1000
  );
  const elapsed = performance.now() - started;

  assert.equal(result.sent, friends.length);
  assert.equal(sent.length, friends.length);

  t.diagnostic(`5 parallel provider calls finished in ${elapsed.toFixed(2)} ms`);
  assert.ok(elapsed < 250, `parallel send took ${elapsed.toFixed(2)} ms`);
});
