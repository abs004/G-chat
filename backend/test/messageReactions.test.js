import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import { startTestServer, requestJson } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";

let ctx;
let Message;
let Conversation;
let registerMessageHandlers;
let presence;
let registerIo;
let webpush;
let encryptMessage;

let sentPushes = [];
let originalSendNotification;

// Fake Socket.IO server so presence lookups resolve the sockets we register.
const io = {
  sockets: { sockets: new Map() },
  to: () => ({ emit: () => {} }),
};

const trackedSockets = [];
let seq = 0;
let socketSeq = 0;

before(async () => {
  ctx = await startTestServer();

  ({ default: Message } = await import("../src/models/Message.js"));
  ({ default: Conversation } = await import("../src/models/Conversation.js"));
  ({ default: registerMessageHandlers } = await import(
    "../src/sockets/messageHandler.js"
  ));
  ({ encryptMessage } = await import("../src/utils/crypto.js"));
  presence = await import("../src/sockets/presence.js");
  ({ registerIo } = await import("../src/sockets/socketRegistry.js"));
  ({ default: webpush } = await import("web-push"));

  registerIo(io);

  originalSendNotification = webpush.sendNotification;
  webpush.sendNotification = async (subscription, payload, options) => {
    sentPushes.push({ subscription, payload, options });
    return { statusCode: 201 };
  };
});

after(async () => {
  webpush.sendNotification = originalSendNotification;
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([
    Message.deleteMany({}),
    Conversation.deleteMany({}),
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

/**
 * Registers a fake socket that records emitted events and exposes the handlers
 * registered by messageHandler via `.trigger(event, payload)`.
 */
const connect = (user, rooms = []) => {
  socketSeq += 1;
  const userId = (user?._id ?? user).toString();
  const socket = {
    id: `reaction-socket-${socketSeq}`,
    userId,
    connected: true,
    rooms: new Set(rooms.map((room) => room.toString())),
    handlers: new Map(),
    emitted: [],
    on(event, handler) {
      this.handlers.set(event, handler);
    },
    emit(event, payload) {
      this.emitted.push({ event, payload });
    },
    trigger(event, payload) {
      const handler = this.handlers.get(event);
      assert.ok(handler, `socket handler "${event}" is registered`);
      return handler(payload);
    },
  };

  io.sockets.sockets.set(socket.id, socket);
  presence.addUserSocket(userId, socket.id);
  registerMessageHandlers(socket, io);
  trackedSockets.push({ userId: userId.toString(), socketId: socket.id });

  return socket;
};

const eventsOf = (socket, name) =>
  socket.emitted.filter((entry) => entry.event === name);

const errorsOf = (socket) =>
  eventsOf(socket, "message-error").map((entry) => entry.payload?.message ?? "");

const createConversation = async (one, two, { isActive = true } = {}) =>
  Conversation.create({ participants: [one._id, two._id], isActive });

const createMessage = async ({
  sender,
  conversation,
  content = "hello",
  reactions,
}) =>
  Message.create({
    sender: sender._id,
    conversation: conversation._id,
    content: encryptMessage(content),
    ...(reactions ? { reactions } : {}),
  });

const storedReactions = async (messageId) => {
  const doc = await Message.findById(messageId).lean();
  return doc?.reactions ?? [];
};

/** Both users connected and joined to the conversation room. */
const setupPair = async ({ isActive = true } = {}) => {
  const alice = await createUser("react-alice");
  const bob = await createUser("react-bob");
  const conversation = await createConversation(alice, bob, { isActive });
  const aliceSocket = connect(alice, [conversation._id]);
  const bobSocket = connect(bob, [conversation._id]);
  const message = await createMessage({
    sender: alice,
    conversation,
  });

  return { alice, bob, conversation, aliceSocket, bobSocket, message };
};

test("a valid reaction is stored once and broadcast per recipient without user ids", async () => {
  const { alice, aliceSocket, bobSocket, message } = await setupPair();

  await aliceSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "🔥",
  });

  const stored = await storedReactions(message._id);
  assert.equal(
    stored.length,
    1,
    `emitted: ${JSON.stringify(aliceSocket.emitted)}`
  );
  assert.equal(stored[0].emoji, "🔥");
  assert.equal(stored[0].user.toString(), alice._id.toString());

  const aliceEvent = eventsOf(aliceSocket, "message-reaction").at(-1);
  const bobEvent = eventsOf(bobSocket, "message-reaction").at(-1);

  assert.ok(aliceEvent, "sender receives the broadcast");
  assert.ok(bobEvent, "the other participant receives the broadcast");
  assert.equal(aliceEvent.payload.messageId, message._id.toString());
  assert.equal(bobEvent.payload.messageId, message._id.toString());

  // Per-recipient `mine`, and no identifier beyond emoji/mine.
  assert.deepEqual(aliceEvent.payload.reactions, [
    { emoji: "🔥", mine: true },
  ]);
  assert.deepEqual(bobEvent.payload.reactions, [
    { emoji: "🔥", mine: false },
  ]);
  for (const reaction of [...aliceEvent.payload.reactions, ...bobEvent.payload.reactions]) {
    assert.deepEqual(Object.keys(reaction).sort(), ["emoji", "mine"]);
  }

  // Reactions never trigger a push notification.
  assert.equal(sentPushes.length, 0);
});

test("a different emoji replaces the user's reaction", async () => {
  const { alice, aliceSocket, message } = await setupPair();

  await aliceSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "👍",
  });
  await aliceSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "😂",
  });

  const stored = await storedReactions(message._id);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].emoji, "😂");
});

test("both participants can react and replacing one keeps the other", async () => {
  const { alice, bob, aliceSocket, bobSocket, message } = await setupPair();
  const messageId = message._id.toString();

  await aliceSocket.trigger("react-message", { messageId, emoji: "👍" });
  await bobSocket.trigger("react-message", { messageId, emoji: "👍" });

  // Alice switches emoji; Bob's reaction must survive.
  await aliceSocket.trigger("react-message", { messageId, emoji: "🔥" });

  const stored = await storedReactions(message._id);
  assert.equal(stored.length, 2);
  const byUser = Object.fromEntries(
    stored.map((reaction) => [reaction.user.toString(), reaction.emoji])
  );
  assert.equal(byUser[alice._id.toString()], "🔥");
  assert.equal(byUser[bob._id.toString()], "👍");

  assert.deepEqual(eventsOf(aliceSocket, "message-reaction").at(-1).payload.reactions, [
    { emoji: "🔥", mine: true },
    { emoji: "👍", mine: false },
  ]);
  assert.deepEqual(eventsOf(bobSocket, "message-reaction").at(-1).payload.reactions, [
    { emoji: "🔥", mine: false },
    { emoji: "👍", mine: true },
  ]);
});

test("the same emoji again toggles the reaction off", async () => {
  const { alice, aliceSocket, message } = await setupPair();

  await aliceSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "❤️",
  });
  await aliceSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "❤️",
  });

  assert.deepEqual(await storedReactions(message._id), []);
});

test("emoji null removes the user's reaction", async () => {
  const { bob, aliceSocket, bobSocket, message } = await setupPair();

  await bobSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "😮",
  });
  await bobSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: null,
  });

  assert.deepEqual(await storedReactions(message._id), []);

  const aliceEvent = eventsOf(aliceSocket, "message-reaction").at(-1);
  assert.deepEqual(aliceEvent.payload.reactions, []);
  assert.equal(
    eventsOf(bobSocket, "message-reaction").length,
    2,
    "both the add and the remove are broadcast"
  );
});

test("a disallowed emoji is rejected and changes nothing", async () => {
  const { aliceSocket, message } = await setupPair();

  await aliceSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "💩",
  });

  assert.deepEqual(await storedReactions(message._id), []);
  assert.ok(
    errorsOf(aliceSocket).includes("This message can't be reacted to"),
    "sender is told the reaction was rejected"
  );
});

test("a message from another conversation cannot be reacted to", async () => {
  // Alice is a participant of both conversations, but her socket is only in
  // the first room.
  const alice = await createUser("other-alice");
  const bob = await createUser("other-bob");
  const carol = await createUser("other-carol");
  const current = await createConversation(alice, bob);
  const other = await createConversation(alice, carol);

  const aliceSocket = connect(alice, [current._id]);
  connect(bob, [current._id]);

  const otherMessage = await createMessage({
    sender: alice,
    conversation: other,
  });

  await aliceSocket.trigger("react-message", {
    messageId: otherMessage._id.toString(),
    emoji: "👍",
  });

  assert.deepEqual(await storedReactions(otherMessage._id), []);
  assert.equal(errorsOf(aliceSocket).length, 1);
});

test("a non-participant cannot react even when joined to the conversation room", async () => {
  const alice = await createUser("owner-alice");
  const bob = await createUser("owner-bob");
  const stranger = await createUser("stranger");
  const conversation = await createConversation(alice, bob);

  const aliceSocket = connect(alice, [conversation._id]);
  connect(bob, [conversation._id]);
  // The stranger somehow has the conversation room.
  const strangerSocket = connect(stranger, [conversation._id]);

  const message = await createMessage({ sender: alice, conversation });

  await strangerSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "👍",
  });

  assert.deepEqual(await storedReactions(message._id), []);
  assert.equal(errorsOf(strangerSocket).length, 1);
  assert.equal(eventsOf(aliceSocket, "message-reaction").length, 0);
});

test("an unsent (deleted) message cannot be reacted to", async () => {
  const { aliceSocket, message } = await setupPair();

  await Message.findByIdAndDelete(message._id);

  await aliceSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "👍",
  });

  assert.equal(await Message.findById(message._id), null);
  assert.equal(errorsOf(aliceSocket).length, 1);
});

test("a question game card (no message document) cannot be reacted to", async () => {
  const { aliceSocket } = await setupPair();
  const fakeCardId = new (await import("mongoose")).default.Types.ObjectId();

  await aliceSocket.trigger("react-message", {
    messageId: fakeCardId.toString(),
    emoji: "👍",
  });

  assert.equal(errorsOf(aliceSocket).length, 1);
});

test("a system message cannot be reacted to", async () => {
  const { alice, conversation, aliceSocket } = await setupPair();

  // Bypass the schema enum to emulate a legacy/system document in the DB.
  const now = new Date();
  const { insertedId } = await Message.collection.insertOne({
    sender: alice._id,
    conversation: conversation._id,
    content: encryptMessage("system notice"),
    type: "system",
    createdAt: now,
    updatedAt: now,
  });

  await aliceSocket.trigger("react-message", {
    messageId: insertedId.toString(),
    emoji: "👍",
  });

  const doc = await Message.collection.findOne({ _id: insertedId });
  assert.equal(doc.reactions, undefined);
  assert.equal(errorsOf(aliceSocket).length, 1);
});

test("an inactive conversation cannot be reacted to", async () => {
  const { aliceSocket, message } = await setupPair({ isActive: false });

  await aliceSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "👍",
  });

  assert.deepEqual(await storedReactions(message._id), []);
  assert.equal(errorsOf(aliceSocket).length, 1);
});

test("rapid duplicate events never create two reactions for one user", async () => {
  const { alice, aliceSocket, message } = await setupPair();
  const messageId = message._id.toString();

  // Same emoji twice at once: the toggle may end on or off, but never twice.
  await Promise.all([
    aliceSocket.trigger("react-message", { messageId, emoji: "👍" }),
    aliceSocket.trigger("react-message", { messageId, emoji: "👍" }),
  ]);

  let mine = (await storedReactions(message._id)).filter(
    (reaction) => reaction.user.toString() === alice._id.toString()
  );
  assert.ok(mine.length <= 1, `expected at most one reaction, got ${mine.length}`);

  // Two different emojis at once: exactly one survives.
  await Promise.all([
    aliceSocket.trigger("react-message", { messageId, emoji: "❤️" }),
    aliceSocket.trigger("react-message", { messageId, emoji: "🔥" }),
  ]);

  mine = (await storedReactions(message._id)).filter(
    (reaction) => reaction.user.toString() === alice._id.toString()
  );
  assert.equal(mine.length, 1);
  assert.ok(["❤️", "🔥"].includes(mine[0].emoji));
});

test("the 21st reaction in a 10 second window is rate limited", async () => {
  const { aliceSocket, message } = await setupPair();
  const messageId = message._id.toString();

  for (let i = 0; i < 20; i += 1) {
    await aliceSocket.trigger("react-message", { messageId, emoji: "👍" });
  }

  assert.equal(
    errorsOf(aliceSocket).length,
    0,
    "the first 20 reactions are accepted"
  );

  await aliceSocket.trigger("react-message", { messageId, emoji: "👍" });

  assert.ok(
    errorsOf(aliceSocket).some((message) => /reacting too fast/i.test(message)),
    "the 21st reaction is rejected"
  );
});

test("history shapes reactions per viewer and tolerates old messages", async () => {
  const alice = await createUser("history-alice");
  const bob = await createUser("history-bob");
  const conversation = await createConversation(alice, bob);

  const reacted = await createMessage({
    sender: alice,
    conversation,
    reactions: [
      { user: alice._id, emoji: "👍" },
      { user: bob._id, emoji: "👍" },
    ],
  });

  // Simulate a message written before the field existed.
  const legacy = await createMessage({ sender: bob, conversation });
  await Message.collection.updateOne(
    { _id: legacy._id },
    { $unset: { reactions: "" } }
  );

  const tokenFor = (user) =>
    jwt.sign(
      { userId: user._id.toString(), email: user.email },
      JWT_SECRET,
      { expiresIn: "15m" }
    );

  const aliceHistory = await requestJson(
    ctx.baseUrl,
    `/messages/${conversation._id}`,
    { headers: { Authorization: `Bearer ${tokenFor(alice)}` } }
  );
  const bobHistory = await requestJson(
    ctx.baseUrl,
    `/messages/${conversation._id}`,
    { headers: { Authorization: `Bearer ${tokenFor(bob)}` } }
  );

  assert.equal(aliceHistory.status, 200);
  assert.equal(bobHistory.status, 200);

  const findMessage = (history, id) =>
    history.body.data.messages.find((entry) => entry._id === id.toString());

  const aliceView = findMessage(aliceHistory, reacted._id);
  const bobView = findMessage(bobHistory, reacted._id);

  assert.deepEqual(aliceView.reactions, [
    { emoji: "👍", mine: true },
    { emoji: "👍", mine: false },
  ]);
  assert.deepEqual(bobView.reactions, [
    { emoji: "👍", mine: false },
    { emoji: "👍", mine: true },
  ]);

  assert.deepEqual(findMessage(aliceHistory, legacy._id).reactions, []);
  assert.deepEqual(findMessage(bobHistory, legacy._id).reactions, []);
});
