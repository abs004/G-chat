import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

import { startTestServer, requestJson } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";

let ctx;
let Message;
let Conversation;
let Friendship;
let Report;
let ThreadMessage;
let registerMessageHandlers;
let registerMatchHandlers;
let registerFriendHandlers;
let registerGameHandlers;
let presence;
let registerIo;
let encryptMessage;
let decryptMessage;

let seq = 0;
let socketSeq = 0;
const trackedSockets = [];

// Fake Socket.IO server that implements the room semantics the handlers use:
// - io.to(room).emit() reaches every socket whose rooms include room
// - socket.to(room).emit() reaches the same sockets except the sender
// - io.in(room).fetchSockets() returns the sockets in room
const io = {
  sockets: { sockets: new Map() },
  to(room) {
    return {
      emit: (event, payload) => {
        for (const socket of io.sockets.sockets.values()) {
          if (socket.rooms.has(room.toString())) socket.emit(event, payload);
        }
      },
    };
  },
  in(room) {
    return {
      fetchSockets: async () =>
        [...io.sockets.sockets.values()].filter((socket) =>
          socket.rooms.has(room.toString())
        ),
    };
  },
  async fetchSockets() {
    return [...io.sockets.sockets.values()];
  },
  emit(event, payload) {
    for (const socket of io.sockets.sockets.values()) {
      socket.emit(event, payload);
    }
  },
};

before(async () => {
  ctx = await startTestServer();

  ({ default: Message } = await import("../src/models/Message.js"));
  ({ default: Conversation } = await import("../src/models/Conversation.js"));
  ({ default: Friendship } = await import("../src/models/Friendship.js"));
  ({ default: Report } = await import("../src/models/Report.js"));
  ({ default: ThreadMessage } = await import("../src/models/ThreadMessage.js"));
  ({ default: registerMessageHandlers } = await import(
    "../src/sockets/messageHandler.js"
  ));
  ({ default: registerMatchHandlers } = await import(
    "../src/sockets/matchHandler.js"
  ));
  ({ default: registerFriendHandlers } = await import(
    "../src/sockets/friendHandler.js"
  ));
  ({ default: registerGameHandlers } = await import(
    "../src/sockets/gameHandler.js"
  ));
  ({ encryptMessage, decryptMessage } = await import("../src/utils/crypto.js"));
  presence = await import("../src/sockets/presence.js");
  ({ registerIo } = await import("../src/sockets/socketRegistry.js"));

  registerIo(io);
});

after(async () => {
  for (const { userId, socketId } of trackedSockets) {
    presence.removeUserSocket(userId, socketId);
  }
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([
    Message.deleteMany({}),
    Conversation.deleteMany({}),
    Friendship.deleteMany({}),
    Report.deleteMany({}),
    ThreadMessage.deleteMany({}),
    ctx.User.deleteMany({}),
  ]);

  for (const { userId, socketId } of trackedSockets) {
    presence.removeUserSocket(userId, socketId);
    io.sockets.sockets.delete(socketId);
  }
  trackedSockets.length = 0;
});

const createUser = async (label, extra = {}) => {
  seq += 1;
  const nickname = `${label}${seq}`;
  return ctx.User.create({
    email: `${label}-${seq}@gecskp.ac.in`,
    password: "irrelevant",
    isVerified: true,
    nickname,
    nicknameNormalized: nickname.toLowerCase(),
    avatarSeed: "test-seed",
    ...extra,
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

const createConversation = async (one, two, { isActive = true } = {}) =>
  Conversation.create({ participants: [one._id, two._id], isActive });

const createMessage = async ({
  sender,
  conversation,
  content = "hello",
  type = "text",
  gif = null,
  reactions,
}) =>
  Message.create({
    sender: sender._id,
    conversation: conversation._id,
    content: encryptMessage(content),
    type,
    ...(gif ? { gif } : {}),
    ...(reactions ? { reactions } : {}),
  });

const connect = async (user, { rooms = [] } = {}) => {
  socketSeq += 1;
  const id = `conv-auth-socket-${socketSeq}`;
  const socket = {
    id,
    userId: user._id.toString(),
    nickname: user.nickname,
    connected: true,
    rooms: new Set([id, ...rooms.map((room) => room.toString())]),
    handlers: new Map(),
    emitted: [],
    on(event, handler) {
      if (!this.handlers.has(event)) this.handlers.set(event, []);
      this.handlers.get(event).push(handler);
    },
    emit(event, payload) {
      this.emitted.push({ event, payload });
    },
    to(room) {
      return {
        emit: (event, payload) => {
          for (const target of io.sockets.sockets.values()) {
            if (target.id === this.id) continue;
            if (target.rooms.has(room.toString())) target.emit(event, payload);
          }
        },
      };
    },
    join(room) {
      this.rooms.add(room.toString());
    },
    leave(room) {
      this.rooms.delete(room.toString());
    },
    async trigger(event, payload, ack) {
      const handlers = this.handlers.get(event);
      assert.ok(handlers?.length, `socket handler "${event}" is registered`);
      const results = [];
      for (const handler of handlers) {
        results.push(await handler(payload, ack));
      }
      return results.at(-1);
    },
  };

  io.sockets.sockets.set(id, socket);
  presence.addUserSocket(socket.userId, id);
  registerMessageHandlers(socket, io);
  registerFriendHandlers(socket, io);
  registerGameHandlers(socket, io);
  await registerMatchHandlers(socket, io);
  trackedSockets.push({ userId: socket.userId, socketId: id });

  return socket;
};

const eventsOf = (socket, name) =>
  socket.emitted.filter((entry) => entry.event === name);

const errorMessageOf = (socket, name) =>
  eventsOf(socket, name).at(-1)?.payload?.message;

// ── Confirmed authorization holes (these must fail before the fix) ──────────

test("GET /messages/:conversationId hides history from non-participants with the same 404 as an unknown id", async () => {
  const alice = await createUser("hist-alice");
  const bob = await createUser("hist-bob");
  const carol = await createUser("hist-carol");
  const conversation = await createConversation(alice, bob);
  const message = await createMessage({
    sender: alice,
    conversation,
    content: "private hello",
  });

  const aliceRes = await requestJson(
    ctx.baseUrl,
    `/messages/${conversation._id}`,
    { headers: authHeaders(alice) }
  );
  const bobRes = await requestJson(
    ctx.baseUrl,
    `/messages/${conversation._id}`,
    { headers: authHeaders(bob) }
  );
  assert.equal(aliceRes.status, 200);
  assert.equal(bobRes.status, 200);
  assert.equal(aliceRes.body.data.messages.length, 1);
  assert.equal(aliceRes.body.data.messages[0]._id, message._id.toString());
  assert.equal(aliceRes.body.data.messages[0].content, "private hello");
  assert.equal(aliceRes.body.data.isActive, true);

  const strangerRes = await requestJson(
    ctx.baseUrl,
    `/messages/${conversation._id}`,
    { headers: authHeaders(carol) }
  );
  const missingRes = await requestJson(
    ctx.baseUrl,
    `/messages/${new mongoose.Types.ObjectId()}`,
    { headers: authHeaders(carol) }
  );

  assert.equal(strangerRes.status, 404);
  assert.equal(missingRes.status, 404);
  assert.deepEqual(strangerRes.body, missingRes.body);
  assert.deepEqual(strangerRes.body, {
    success: false,
    message: "Conversation not found",
  });
});

test("send-message blocks a non-participant, an unknown conversation, and an ended conversation", async () => {
  const alice = await createUser("send-alice");
  const bob = await createUser("send-bob");
  const carol = await createUser("send-carol");
  const conversation = await createConversation(alice, bob);
  const aliceSocket = await connect(alice, { rooms: [conversation._id] });
  const bobSocket = await connect(bob, { rooms: [conversation._id] });
  const carolSocket = await connect(carol);

  await carolSocket.trigger("send-message", {
    conversationId: conversation._id.toString(),
    content: "intrusion",
  });

  assert.equal(
    await Message.countDocuments({ conversation: conversation._id }),
    0,
    "a non-participant's message must not be persisted"
  );
  assert.equal(eventsOf(aliceSocket, "receive-message").length, 0);
  assert.equal(eventsOf(bobSocket, "receive-message").length, 0);
  const nonParticipantError = errorMessageOf(carolSocket, "message-error");
  assert.ok(nonParticipantError, "the sender gets a generic message error");

  await carolSocket.trigger("send-message", {
    conversationId: new mongoose.Types.ObjectId().toString(),
    content: "unknown conversation",
  });
  assert.equal(
    errorMessageOf(carolSocket, "message-error"),
    nonParticipantError,
    "unknown and unauthorized conversations share the same generic error"
  );
  assert.equal(
    await Message.countDocuments({ sender: carol._id }),
    0,
    "no message is saved for an unknown conversation either"
  );

  // An ended chat still allows participant history but not new messages.
  await Conversation.findByIdAndUpdate(conversation._id, { isActive: false });
  await aliceSocket.trigger("send-message", {
    conversationId: conversation._id.toString(),
    content: "too late",
  });

  assert.equal(
    await Message.countDocuments({ conversation: conversation._id }),
    0,
    "an ended conversation must not accept new messages"
  );
  assert.equal(eventsOf(bobSocket, "receive-message").length, 0);
  assert.equal(
    errorMessageOf(aliceSocket, "message-error"),
    nonParticipantError,
    "an inactive conversation uses the same generic sender-facing error"
  );
});

test("typing and stop-typing reject non-participants and inactive conversations", async () => {
  const alice = await createUser("type-alice");
  const bob = await createUser("type-bob");
  const carol = await createUser("type-carol");
  const conversation = await createConversation(alice, bob);
  const aliceSocket = await connect(alice, { rooms: [conversation._id] });
  const bobSocket = await connect(bob, { rooms: [conversation._id] });
  const carolSocket = await connect(carol);

  await carolSocket.trigger("typing", {
    conversationId: conversation._id.toString(),
  });
  await carolSocket.trigger("stop-typing", {
    conversationId: conversation._id.toString(),
  });

  assert.equal(eventsOf(aliceSocket, "typing").length, 0);
  assert.equal(eventsOf(bobSocket, "typing").length, 0);
  assert.equal(eventsOf(aliceSocket, "stop-typing").length, 0);
  assert.equal(eventsOf(bobSocket, "stop-typing").length, 0);

  // Positive control: a participant's typing reaches only the other participant.
  await aliceSocket.trigger("typing", {
    conversationId: conversation._id.toString(),
  });
  await aliceSocket.trigger("stop-typing", {
    conversationId: conversation._id.toString(),
  });

  assert.equal(eventsOf(aliceSocket, "typing").length, 0);
  assert.equal(eventsOf(bobSocket, "typing").length, 1);
  assert.equal(eventsOf(aliceSocket, "stop-typing").length, 0);
  assert.equal(eventsOf(bobSocket, "stop-typing").length, 1);
  assert.equal(eventsOf(carolSocket, "typing").length, 0);

  // Typing also stops once the conversation has ended.
  await Conversation.findByIdAndUpdate(conversation._id, { isActive: false });
  await aliceSocket.trigger("typing", {
    conversationId: conversation._id.toString(),
  });
  await aliceSocket.trigger("stop-typing", {
    conversationId: conversation._id.toString(),
  });

  assert.equal(eventsOf(bobSocket, "typing").length, 1);
  assert.equal(eventsOf(bobSocket, "stop-typing").length, 1);
});

test("leave-chat rejects a non-participant without ending the conversation", async () => {
  const alice = await createUser("leave-alice");
  const bob = await createUser("leave-bob");
  const carol = await createUser("leave-carol");
  const conversation = await createConversation(alice, bob);
  const aliceSocket = await connect(alice, { rooms: [conversation._id] });
  const bobSocket = await connect(bob, { rooms: [conversation._id] });
  const carolSocket = await connect(carol);

  await carolSocket.trigger("leave-chat", {
    conversationId: conversation._id.toString(),
  });

  const stored = await Conversation.findById(conversation._id);
  assert.equal(stored.isActive, true, "a stranger must not end the chat");
  assert.equal(eventsOf(aliceSocket, "partner-disconnected").length, 0);
  assert.equal(eventsOf(bobSocket, "partner-disconnected").length, 0);
});

// ── Other client-ID handlers: verify each one ───────────────────────────────

test("react-message already rejects a non-participant, including one inserted into the room", async () => {
  const alice = await createUser("react-alice");
  const bob = await createUser("react-bob");
  const carol = await createUser("react-carol");
  const conversation = await createConversation(alice, bob);
  const message = await createMessage({ sender: alice, conversation });
  const aliceSocket = await connect(alice, { rooms: [conversation._id] });
  const bobSocket = await connect(bob, { rooms: [conversation._id] });
  // Even if the stranger somehow had the room, the participant check holds.
  const carolSocket = await connect(carol, { rooms: [conversation._id] });

  await carolSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "🔥",
  });

  const stored = await Message.findById(message._id).lean();
  assert.deepEqual(stored.reactions, []);
  assert.ok(errorMessageOf(carolSocket, "message-error"));
  assert.equal(eventsOf(aliceSocket, "message-reaction").length, 0);
  assert.equal(eventsOf(bobSocket, "message-reaction").length, 0);
});

test("unsend-message already rejects a non-participant and still lets the sender unsend after the chat ends", async () => {
  const alice = await createUser("unsend-alice");
  const bob = await createUser("unsend-bob");
  const carol = await createUser("unsend-carol");
  const conversation = await createConversation(alice, bob);
  const message = await createMessage({ sender: alice, conversation });
  const aliceSocket = await connect(alice, { rooms: [conversation._id] });
  const bobSocket = await connect(bob, { rooms: [conversation._id] });
  const carolSocket = await connect(carol);

  await carolSocket.trigger("unsend-message", {
    messageId: message._id.toString(),
    conversationId: conversation._id.toString(),
  });

  let stored = await Message.findById(message._id).lean();
  assert.equal(stored.deletedByUser, false);
  assert.equal(eventsOf(aliceSocket, "message-unsent").length, 0);
  assert.equal(eventsOf(bobSocket, "message-unsent").length, 0);

  // Legitimate post-end unsend by the sender still works.
  await Conversation.findByIdAndUpdate(conversation._id, { isActive: false });
  await aliceSocket.trigger("unsend-message", {
    messageId: message._id.toString(),
    conversationId: conversation._id.toString(),
  });

  stored = await Message.findById(message._id).lean();
  assert.equal(stored.deletedByUser, true);
  assert.equal(eventsOf(bobSocket, "message-unsent").length, 1);
});

test("react-message works for a participant while the chat is active", async () => {
  const alice = await createUser("react-ok-alice");
  const bob = await createUser("react-ok-bob");
  const conversation = await createConversation(alice, bob);
  const message = await createMessage({ sender: alice, conversation });
  const aliceSocket = await connect(alice, { rooms: [conversation._id] });
  const bobSocket = await connect(bob, { rooms: [conversation._id] });

  await bobSocket.trigger("react-message", {
    messageId: message._id.toString(),
    emoji: "🔥",
  });

  const stored = await Message.findById(message._id).lean();
  assert.equal(stored.reactions.length, 1);
  assert.equal(stored.reactions[0].user.toString(), bob._id.toString());

  const aliceView = eventsOf(aliceSocket, "message-reaction").at(-1);
  const bobView = eventsOf(bobSocket, "message-reaction").at(-1);
  assert.deepEqual(aliceView.payload.reactions, [{ emoji: "🔥", mine: false }]);
  assert.deepEqual(bobView.payload.reactions, [{ emoji: "🔥", mine: true }]);
});

test("send-friend-request rejects a non-participant with the same error as an unknown conversation", async () => {
  const alice = await createUser("friend-req-alice");
  const bob = await createUser("friend-req-bob");
  const carol = await createUser("friend-req-carol");
  const conversation = await createConversation(alice, bob);
  const carolSocket = await connect(carol);

  await carolSocket.trigger("send-friend-request", {
    conversationId: conversation._id.toString(),
  });
  const nonParticipantError = eventsOf(carolSocket, "friend-error").at(-1);
  assert.ok(nonParticipantError);

  await carolSocket.trigger("send-friend-request", {
    conversationId: new mongoose.Types.ObjectId().toString(),
  });
  const missingError = eventsOf(carolSocket, "friend-error").at(-1);

  assert.deepEqual(nonParticipantError, missingError);
  assert.equal(await Friendship.countDocuments({}), 0);
});

test("question game rejects a non-participant and still works for the two participants", async () => {
  const alice = await createUser("game-alice");
  const bob = await createUser("game-bob");
  const carol = await createUser("game-carol");
  const conversation = await createConversation(alice, bob);
  const aliceSocket = await connect(alice, { rooms: [conversation._id] });
  const bobSocket = await connect(bob, { rooms: [conversation._id] });
  const carolSocket = await connect(carol);

  await carolSocket.trigger("qgame:invite", {
    conversationId: conversation._id.toString(),
  });
  assert.equal(
    eventsOf(carolSocket, "qgame:error").at(-1)?.payload?.code,
    "INVALID_ROOM"
  );
  assert.equal(eventsOf(aliceSocket, "qgame:invite").length, 0);
  assert.equal(eventsOf(bobSocket, "qgame:invite").length, 0);

  await aliceSocket.trigger("qgame:invite", {
    conversationId: conversation._id.toString(),
  });
  assert.equal(eventsOf(bobSocket, "qgame:invite").length, 1);

  const invite = eventsOf(bobSocket, "qgame:invite").at(-1).payload;
  assert.equal(invite.roomId, conversation._id.toString());
  await bobSocket.trigger("qgame:accept", {
    conversationId: conversation._id.toString(),
  });
  assert.equal(eventsOf(bobSocket, "qgame:question").length, 1);
  assert.equal(eventsOf(carolSocket, "qgame:question").length, 0);
});

// ── Legitimate flows (positive coverage) ────────────────────────────────────

test("participants can fetch history after the chat ended and after the sender was banned", async () => {
  const alice = await createUser("ended-alice");
  const bob = await createUser("ended-bob");
  const conversation = await createConversation(alice, bob, { isActive: false });
  const message = await createMessage({
    sender: alice,
    conversation,
    content: "preserved evidence",
    reactions: [{ user: bob._id, emoji: "👍" }],
  });
  await ctx.User.updateOne(
    { _id: alice._id },
    { $set: { isBanned: true, banExpiresAt: null, banReason: "test ban" } }
  );

  const history = await requestJson(
    ctx.baseUrl,
    `/messages/${conversation._id}`,
    { headers: authHeaders(bob) }
  );

  assert.equal(history.status, 200);
  assert.equal(history.body.data.isActive, false);
  assert.equal(history.body.data.messages.length, 1);
  assert.equal(history.body.data.messages[0]._id, message._id.toString());
  assert.equal(history.body.data.messages[0].content, "preserved evidence");
  assert.deepEqual(history.body.data.messages[0].reactions, [
    { emoji: "👍", mine: true },
  ]);
});

test("participants can send text and GIF messages with the existing payload shape", async () => {
  const alice = await createUser("send-ok-alice");
  const bob = await createUser("send-ok-bob");
  const carol = await createUser("send-ok-carol");
  const conversation = await createConversation(alice, bob);
  const aliceSocket = await connect(alice, { rooms: [conversation._id] });
  const bobSocket = await connect(bob, { rooms: [conversation._id] });
  const carolSocket = await connect(carol);

  await aliceSocket.trigger("send-message", {
    conversationId: conversation._id.toString(),
    content: "hello bob",
  });

  const textRows = await Message.find({
    conversation: conversation._id,
    type: "text",
  });
  assert.equal(textRows.length, 1);
  assert.equal(decryptMessage(textRows[0].content), "hello bob");
  assert.notEqual(textRows[0].content, "hello bob");
  assert.equal(eventsOf(aliceSocket, "receive-message").length, 1);
  assert.equal(eventsOf(bobSocket, "receive-message").length, 1);
  assert.equal(eventsOf(carolSocket, "receive-message").length, 0);
  assert.equal(
    eventsOf(bobSocket, "receive-message")[0].payload.content,
    "hello bob"
  );
  assert.deepEqual(eventsOf(bobSocket, "receive-message")[0].payload.reactions, []);

  const sentText = eventsOf(bobSocket, "receive-message")[0].payload;
  await bobSocket.trigger("send-message", {
    conversationId: conversation._id.toString(),
    content: "a reply",
    replyTo: {
      messageId: String(sentText._id),
      content: "hello bob",
      senderIsYou: false,
    },
  });
  const replyBroadcast = eventsOf(aliceSocket, "receive-message").at(-1).payload;
  assert.equal(replyBroadcast.content, "a reply");
  assert.equal(String(replyBroadcast.replyTo.messageId), String(sentText._id));
  assert.equal(replyBroadcast.replyTo.content, "hello bob");

  await aliceSocket.trigger("send-message", {
    conversationId: conversation._id.toString(),
    type: "gif",
    gif: {
      url: "https://static.klipy.com/ii/gif-asset-1/14/af/hello.gif",
      previewUrl: "https://static.klipy.com/ii/gif-asset-1/14/af/preview.jpg",
      width: 200,
      height: 150,
    },
  });

  const gifRows = await Message.find({
    conversation: conversation._id,
    type: "gif",
  });
  assert.equal(gifRows.length, 1);
  assert.equal(gifRows[0].gif.url, "https://static.klipy.com/ii/gif-asset-1/14/af/hello.gif");
  assert.equal(
    eventsOf(bobSocket, "receive-message").at(-1).payload.type,
    "gif"
  );
});

test("a participant can send, react, unsend, and leave; the other participant receives the updates", async () => {
  const alice = await createUser("flow-alice");
  const bob = await createUser("flow-bob");
  const conversation = await createConversation(alice, bob);
  const aliceSocket = await connect(alice, { rooms: [conversation._id] });
  const bobSocket = await connect(bob, { rooms: [conversation._id] });

  await aliceSocket.trigger("send-message", {
    conversationId: conversation._id.toString(),
    content: "flow message",
  });
  const sent = eventsOf(bobSocket, "receive-message").at(-1).payload;
  const sentId = String(sent._id);
  await bobSocket.trigger("react-message", {
    messageId: sentId,
    emoji: "😂",
  });
  assert.equal(eventsOf(aliceSocket, "message-reaction").length, 1);

  await aliceSocket.trigger("unsend-message", {
    messageId: sent._id,
    conversationId: conversation._id.toString(),
  });
  assert.equal(eventsOf(bobSocket, "message-unsent").length, 1);

  await aliceSocket.trigger("leave-chat", {
    conversationId: conversation._id.toString(),
  });
  const stored = await Conversation.findById(conversation._id);
  assert.equal(stored.isActive, false);
  assert.equal(eventsOf(bobSocket, "partner-disconnected").length, 1);
  assert.equal(aliceSocket.rooms.has(conversation._id.toString()), false);
});

test("1v1 matchmaking still pairs two waiting users into a conversation", async () => {
  const alice = await createUser("match-alice");
  const bob = await createUser("match-bob");
  const aliceSocket = await connect(alice);
  const bobSocket = await connect(bob);

  await aliceSocket.trigger("match-me");
  assert.equal(eventsOf(aliceSocket, "waiting").length, 1);

  await bobSocket.trigger("match-me");

  const aliceFound = eventsOf(aliceSocket, "match-found").at(-1);
  const bobFound = eventsOf(bobSocket, "match-found").at(-1);
  assert.ok(aliceFound && bobFound);

  const conversationId = String(aliceFound.payload.conversationId);
  assert.equal(String(bobFound.payload.conversationId), conversationId);
  const conversation = await Conversation.findById(conversationId);
  assert.ok(conversation);
  assert.deepEqual(
    conversation.participants.map((p) => p.toString()).sort(),
    [alice._id.toString(), bob._id.toString()].sort()
  );
  assert.equal(aliceSocket.rooms.has(conversationId), true);
  assert.equal(bobSocket.rooms.has(conversationId), true);
});

test("accepted friends can create a direct chat and both participants receive its conversation id", async () => {
  const alice = await createUser("direct-alice");
  const bob = await createUser("direct-bob");
  const carol = await createUser("direct-carol");
  const aliceSocket = await connect(alice);
  const bobSocket = await connect(bob);
  const carolSocket = await connect(carol);

  const ids = [alice._id.toString(), bob._id.toString()].sort();
  const oldConversation = await createConversation(alice, bob, {
    isActive: false,
  });
  const friendship = await Friendship.create({
    userA: ids[0],
    userB: ids[1],
    pairKey: `${ids[0]}_${ids[1]}`,
    status: "accepted",
    requestedBy: alice._id,
    conversationId: oldConversation._id,
    acceptedAt: new Date(),
  });

  await aliceSocket.trigger("invite-friend-chat", {
    friendshipId: friendship._id.toString(),
  });

  const sent = eventsOf(aliceSocket, "friend-chat-invite-sent").at(-1);
  assert.ok(sent, "the inviter gets the invite id");
  const received = eventsOf(bobSocket, "friend-chat-invite").at(-1);
  assert.ok(received, "the friend gets the invite");
  assert.equal(received.payload.inviteId, sent.payload.inviteId);
  assert.equal(eventsOf(carolSocket, "friend-chat-invite").length, 0);

  await bobSocket.trigger("respond-friend-chat-invite", {
    inviteId: sent.payload.inviteId,
    accept: true,
  });

  const aliceReady = eventsOf(aliceSocket, "friend-chat-ready").at(-1);
  const bobReady = eventsOf(bobSocket, "friend-chat-ready").at(-1);
  assert.ok(aliceReady && bobReady);
  const conversationId = aliceReady.payload.conversationId.toString();
  assert.equal(bobReady.payload.conversationId.toString(), conversationId);
  assert.equal(eventsOf(carolSocket, "friend-chat-ready").length, 0);

  const conversation = await Conversation.findById(conversationId);
  assert.ok(conversation);
  assert.deepEqual(
    conversation.participants.map((p) => p.toString()).sort(),
    ids
  );
  assert.equal(aliceSocket.rooms.has(conversationId), true);
  assert.equal(bobSocket.rooms.has(conversationId), true);
  assert.equal(carolSocket.rooms.has(conversationId), false);
});

test("POST /report still works for a participant after the chat ended", async () => {
  const alice = await createUser("report-ok-alice");
  const bob = await createUser("report-ok-bob");
  const conversation = await createConversation(alice, bob, { isActive: false });

  const res = await requestJson(ctx.baseUrl, "/report", {
    method: "POST",
    headers: authHeaders(alice),
    body: {
      reportedUserId: bob._id.toString(),
      conversationId: conversation._id.toString(),
      reason: "spam",
    },
  });

  assert.equal(res.status, 201);
  assert.equal(await Report.countDocuments({ conversationId: conversation._id }), 1);
  const stored = await Conversation.findById(conversation._id).lean();
  assert.equal(stored.reported, true);
});

// ── Report response normalization and admin separation ──────────────────────

test("POST /report rejects a non-participant with the same 404 as an unknown conversation", async () => {
  const alice = await createUser("report-bad-alice");
  const bob = await createUser("report-bad-bob");
  const carol = await createUser("report-bad-carol");
  const conversation = await createConversation(alice, bob);

  const strangerRes = await requestJson(ctx.baseUrl, "/report", {
    method: "POST",
    headers: authHeaders(carol),
    body: {
      reportedUserId: alice._id.toString(),
      conversationId: conversation._id.toString(),
      reason: "spam",
    },
  });
  const missingRes = await requestJson(ctx.baseUrl, "/report", {
    method: "POST",
    headers: authHeaders(carol),
    body: {
      reportedUserId: alice._id.toString(),
      conversationId: new mongoose.Types.ObjectId().toString(),
      reason: "spam",
    },
  });

  assert.equal(strangerRes.status, 404);
  assert.equal(missingRes.status, 404);
  assert.deepEqual(strangerRes.body, missingRes.body);
  assert.equal(await Report.countDocuments({}), 0);
});

test("admin report endpoints still work for reported 1v1 and thread content, while normal users are forbidden", async () => {
  const alice = await createUser("admin-alice");
  const bob = await createUser("admin-bob");
  const admin = await createUser("admin-user", { isAdmin: true });
  const carol = await createUser("admin-carol");

  const conversation = await createConversation(alice, bob, { isActive: false });
  conversation.reported = true;
  conversation.reportedAt = new Date();
  await conversation.save();
  const message = await createMessage({
    sender: alice,
    conversation,
    content: "reported 1v1 evidence",
  });
  await Report.create({
    reporter: bob._id,
    reported: alice._id,
    conversationId: conversation._id,
    reason: "harassment",
  });

  const threadMessage = await ThreadMessage.create({
    sender: alice._id,
    nickname: alice.nickname,
    avatarSeed: alice.avatarSeed,
    content: encryptMessage("reported thread evidence"),
  });
  await Report.create({
    reporter: bob._id,
    reported: alice._id,
    threadMessageId: threadMessage._id,
    reason: "spam",
  });

  const adminHeaders = authHeaders(admin);

  const adminConv = await requestJson(
    ctx.baseUrl,
    `/admin/reports/${conversation._id}/messages`,
    { headers: adminHeaders }
  );
  assert.equal(adminConv.status, 200);
  assert.equal(adminConv.body.length, 1);
  assert.equal(adminConv.body[0]._id, message._id.toString());
  assert.equal(adminConv.body[0].content, "reported 1v1 evidence");

  const adminList = await requestJson(ctx.baseUrl, "/admin/reports", {
    headers: adminHeaders,
  });
  assert.equal(adminList.status, 200);
  assert.ok(Array.isArray(adminList.body));
  assert.ok(
    adminList.body.some(
      (report) => report.conversationId?.toString() === conversation._id.toString()
    )
  );
  assert.ok(
    adminList.body.some(
      (report) =>
        report.threadMessageId?.toString() === threadMessage._id.toString()
    )
  );

  const adminThread = await requestJson(
    ctx.baseUrl,
    `/admin/reports/thread/${threadMessage._id}`,
    { headers: adminHeaders }
  );
  assert.equal(adminThread.status, 200);
  assert.equal(adminThread.body.reportedId, threadMessage._id.toString());
  assert.ok(
    adminThread.body.messages.some(
      (entry) =>
        entry.context === "reported" &&
        entry.content === "reported thread evidence"
    )
  );

  // A normal user (even a participant in the report) cannot use admin routes.
  for (const path of [
    `/admin/reports/${conversation._id}/messages`,
    "/admin/reports",
    `/admin/reports/thread/${threadMessage._id}`,
  ]) {
    const forbidden = await requestJson(ctx.baseUrl, path, {
      headers: authHeaders(alice),
    });
    assert.equal(forbidden.status, 403, path);
    assert.equal(forbidden.body.message, "Access denied", path);
  }

  // The admin cannot use the participant-only user route for this same chat.
  const adminUserRoute = await requestJson(
    ctx.baseUrl,
    `/messages/${conversation._id}`,
    { headers: adminHeaders }
  );
  assert.equal(adminUserRoute.status, 404);

  // A non-admin non-participant still cannot read the reported conversation.
  const strangerUserRoute = await requestJson(
    ctx.baseUrl,
    `/messages/${conversation._id}`,
    { headers: authHeaders(carol) }
  );
  assert.equal(strangerUserRoute.status, 404);

  // Admin report viewing is not widened to unreported conversations.
  const unreported = await createConversation(alice, bob, { isActive: false });
  await createMessage({ sender: alice, conversation: unreported });
  const unreportedRes = await requestJson(
    ctx.baseUrl,
    `/admin/reports/${unreported._id}/messages`,
    { headers: adminHeaders }
  );
  assert.equal(unreportedRes.status, 403);
});
