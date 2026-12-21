import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { startTestServer } from "./helpers/harness.js";

let ctx;
let Friendship;
let Conversation;
let PushSubscription;
let registerFriendHandlers;
let presence;
let registerIo;
let webpush;

let sentPushes = [];
let originalSendNotification;
let originalConsoleLog;
let originalConsoleError;

// Fake Socket.IO server so presence lookups resolve the sockets we register.
const io = { sockets: { sockets: new Map() } };
const trackedSockets = [];
let seq = 0;

before(async () => {
  ctx = await startTestServer();

  ({ default: Friendship } = await import("../src/models/Friendship.js"));
  ({ default: Conversation } = await import("../src/models/Conversation.js"));
  ({ default: PushSubscription } = await import(
    "../src/models/PushSubscription.js"
  ));
  ({ default: registerFriendHandlers } = await import(
    "../src/sockets/friendHandler.js"
  ));
  presence = await import("../src/sockets/presence.js");
  ({ registerIo } = await import("../src/sockets/socketRegistry.js"));
  ({ default: webpush } = await import("web-push"));

  registerIo(io);

  originalSendNotification = webpush.sendNotification;
  originalConsoleLog = console.log;
  originalConsoleError = console.error;
  console.log = () => {};
  console.error = () => {};

  webpush.sendNotification = async (subscription, payload, options) => {
    sentPushes.push({ subscription, payload, options });
    return { statusCode: 201 };
  };
});

after(async () => {
  webpush.sendNotification = originalSendNotification;
  console.log = originalConsoleLog;
  console.error = originalConsoleError;
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([
    Friendship.deleteMany({}),
    Conversation.deleteMany({}),
    PushSubscription.deleteMany({}),
    ctx.User.deleteMany({}),
  ]);

  for (const { userId, socketId } of trackedSockets) {
    presence.removeUserSocket(userId, socketId);
    io.sockets.sockets.delete(socketId);
  }
  trackedSockets.length = 0;
  sentPushes = [];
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

/** Registers a fake connected socket for `user` and returns its emitted events. */
const connectSocket = (user) => {
  const socketId = `socket-${user._id}`;
  const events = [];
  const socket = {
    id: socketId,
    connected: true,
    emit: (event, payload) => events.push({ event, payload }),
  };

  io.sockets.sockets.set(socketId, socket);
  presence.addUserSocket(user._id.toString(), socketId);
  trackedSockets.push({ userId: user._id.toString(), socketId });

  return { socketId, events };
};

/** Builds the inviter's handler socket and captures what the client receives. */
const makeInviterSocket = (user) => {
  const handlers = {};
  const events = [];

  const socket = {
    userId: user._id.toString(),
    nickname: user.nickname,
    on: (event, handler) => {
      handlers[event] = handler;
    },
    emit: (event, payload) => events.push({ event, payload }),
  };

  registerFriendHandlers(socket, io);
  return { handlers, events };
};

/**
 * Runs one invite through the real handler and then cancels it so the invite
 * timer is cleared. Returns what the inviter saw and how many pushes went out.
 */
const sendInvite = async (inviter, friendship) => {
  const { handlers, events } = makeInviterSocket(inviter);
  const pushesBefore = sentPushes.length;

  await handlers["invite-friend-chat"]({
    friendshipId: friendship._id.toString(),
  });

  const senderEvent = events.find(
    (entry) => entry.event === "friend-chat-invite-sent"
  );

  if (senderEvent) {
    await handlers["cancel-friend-chat-invite"]({
      inviteId: senderEvent.payload.inviteId,
    });
  }

  return {
    events,
    senderEvent,
    pushes: sentPushes.slice(pushesBefore),
  };
};

const ONLINE_TTL_MS = 30 * 1000;
const OFFLINE_TTL_MS = 2 * 60 * 1000;

test("an appear-offline friend is indistinguishable from a genuinely offline friend", async () => {
  // ── Case 1: friend is connected but has appearOffline on ────────────────
  const inviterA = await createUser("appear-inviter");
  const appearFriend = await createUser("appear-friend");
  const friendshipA = await makeFriendship(inviterA, appearFriend);
  await ctx.User.updateOne(
    { _id: appearFriend._id },
    { $set: { appearOffline: true } }
  );
  await subscribe(appearFriend);
  const appearSocket = connectSocket(appearFriend);

  const appearResult = await sendInvite(inviterA, friendshipA);

  // ── Case 2: friend is genuinely offline ─────────────────────────────────
  const inviterB = await createUser("offline-inviter");
  const offlineFriend = await createUser("offline-friend");
  const friendshipB = await makeFriendship(inviterB, offlineFriend);
  await subscribe(offlineFriend);

  const offlineResult = await sendInvite(inviterB, friendshipB);

  // ── The inviter sees the same thing in both cases ───────────────────────
  assert.ok(appearResult.senderEvent, "appear-offline invite was rejected");
  assert.ok(offlineResult.senderEvent, "offline invite was rejected");

  assert.equal(appearResult.senderEvent.payload.offline, true);
  assert.equal(offlineResult.senderEvent.payload.offline, true);
  assert.deepEqual(
    Object.keys(appearResult.senderEvent.payload).sort(),
    Object.keys(offlineResult.senderEvent.payload).sort()
  );

  // Offline invites use the long TTL; the 30-second online TTL would leak.
  const now = Date.now();
  for (const result of [appearResult, offlineResult]) {
    const ttl = result.senderEvent.payload.expiresAt - now;
    assert.ok(
      ttl > ONLINE_TTL_MS && ttl <= OFFLINE_TTL_MS + 1000,
      `expected the offline TTL, got ${ttl}ms`
    );
  }

  // The appear-offline friend's live socket must NOT receive the invite; that
  // would reveal to the inviter that the invite was delivered instantly.
  assert.equal(
    appearSocket.events.filter((entry) => entry.event === "friend-chat-invite")
      .length,
    0
  );

  // Both friends get exactly one invite push with identical delivery options.
  assert.equal(appearResult.pushes.length, 1);
  assert.equal(offlineResult.pushes.length, 1);
  assert.equal(appearResult.pushes[0].options.TTL, 120);
  assert.equal(appearResult.pushes[0].options.urgency, "high");
  assert.deepEqual(
    Object.keys(appearResult.pushes[0].options).sort(),
    Object.keys(offlineResult.pushes[0].options).sort()
  );
});

test("an appear-offline friend in an active chat does not leak that they are online", async () => {
  const inviter = await createUser("busy-inviter");
  const appearFriend = await createUser("busy-appear");
  const thirdUser = await createUser("busy-third");

  const friendship = await makeFriendship(inviter, appearFriend);
  await ctx.User.updateOne(
    { _id: appearFriend._id },
    { $set: { appearOffline: true } }
  );
  await subscribe(appearFriend);
  connectSocket(appearFriend);

  // The appear-offline friend is actually chatting with someone else.
  await Conversation.create({
    participants: [appearFriend._id, thirdUser._id],
    isActive: true,
  });

  const result = await sendInvite(inviter, friendship);

  const errorEvent = result.events.find(
    (entry) => entry.event === "friend-error"
  );
  assert.equal(errorEvent, undefined, "inviter saw an online-only error");
  assert.ok(result.senderEvent, "inviter did not get the offline invite path");
  assert.equal(result.senderEvent.payload.offline, true);
  assert.equal(result.pushes.length, 1);
});

test("an appear-offline friend without a subscription is unreachable, like any offline friend", async () => {
  const inviter = await createUser("nosub-inviter");
  const appearFriend = await createUser("nosub-appear");
  const friendship = await makeFriendship(inviter, appearFriend);
  await ctx.User.updateOne(
    { _id: appearFriend._id },
    { $set: { appearOffline: true } }
  );
  connectSocket(appearFriend);

  const { handlers, events } = makeInviterSocket(inviter);
  await handlers["invite-friend-chat"]({
    friendshipId: friendship._id.toString(),
  });

  assert.deepEqual(
    events.map((entry) => entry.event),
    ["friend-error"]
  );
  assert.equal(events[0].payload.code, "FRIEND_UNREACHABLE");
  assert.equal(sentPushes.length, 0);
});
