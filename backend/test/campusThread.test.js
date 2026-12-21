import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import { requestJson, startTestServer } from "./helpers/harness.js";

let ctx;
let ThreadMessage;
let ThreadSettings;
let ThreadFriendRequestDecline;
let Report;
let Friendship;
let Conversation;
let Message;
let User;
let registerThreadHandlers;
let registerFriendHandlers;
let resetThreadRateLimits;
let getThreadHistory;
let getThreadSettings;
let setThreadSettings;
let purgeExpiredThreadMessages;
let expirePendingFriendRequests;
let deleteConversationMessages;
let encryptMessage;
let decryptMessage;
let registerIo;
let handleGetThreadFriendRequests;
let handleGetThreadReportContext;
let handleGetReports;
let handleGetThreadSettings;
let handleUpdateThreadSettings;
let recordThreadDecline;
let findThreadDeclineBlock;
let migrateLegacyThreadDeclines;
let THREAD_DECLINE_BLOCK_MS;
let THREAD_DECLINE_STRIKE_WINDOW_MS;
let THREAD_FRIEND_REQUEST_RECEIVED;
let THREAD_FRIEND_REQUEST_CLOSED;
let THREAD_BULK_REMOVE_CAP;

let seq = 0;
let socketSeq = 0;
let liveSockets = new Set();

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
  async fetchSockets() {
    return [...liveSockets];
  },
};

before(async () => {
  ctx = await startTestServer();

  ({ default: ThreadMessage } = await import("../src/models/ThreadMessage.js"));
  ({ default: ThreadSettings } = await import("../src/models/ThreadSettings.js"));
  ({ default: ThreadFriendRequestDecline } = await import(
    "../src/models/ThreadFriendRequestDecline.js"
  ));
  ({ default: Report } = await import("../src/models/Report.js"));
  ({ default: Friendship } = await import("../src/models/Friendship.js"));
  ({ default: Conversation } = await import("../src/models/Conversation.js"));
  ({ default: Message } = await import("../src/models/Message.js"));
  User = ctx.User;
  ({ default: registerThreadHandlers } = await import(
    "../src/sockets/threadHandler.js"
  ));
  ({ default: registerFriendHandlers } = await import(
    "../src/sockets/friendHandler.js"
  ));
  ({ resetThreadRateLimits } = await import("../src/sockets/threadHandler.js"));
  ({ getThreadHistory, getThreadSettings } = await import(
    "../src/services/threadService.js"
  ));
  ({ purgeExpiredThreadMessages, expirePendingFriendRequests, deleteConversationMessages } = await import(
    "../src/utils/messageCleanup.js"
  ));
  ({ setThreadSettings } = await import("../src/services/threadService.js"));
  ({ encryptMessage, decryptMessage } = await import("../src/utils/crypto.js"));
  ({ registerIo } = await import("../src/sockets/socketRegistry.js"));
  ({ handleGetThreadFriendRequests } = await import(
    "../src/controllers/friendController.js"
  ));
  ({
    handleGetThreadReportContext,
    handleGetReports,
    handleGetThreadSettings,
    handleUpdateThreadSettings,
    THREAD_BULK_REMOVE_CAP,
  } = await import("../src/controllers/adminController.js"));
  ({
    recordThreadDecline,
    findThreadDeclineBlock,
    migrateLegacyThreadDeclines,
  } = await import("../src/services/threadDeclineService.js"));
  ({
    THREAD_DECLINE_BLOCK_MS,
    THREAD_DECLINE_STRIKE_WINDOW_MS,
  } = await import("../src/config/thread.js"));
  ({
    THREAD_FRIEND_REQUEST_RECEIVED,
    THREAD_FRIEND_REQUEST_CLOSED,
  } = await import("../src/services/threadFriendRequestLive.js"));
  registerIo(io);
});

after(async () => {
  await ctx.close();
});

beforeEach(async () => {
  liveSockets = new Set();
  io.sockets.sockets.clear();

  await Promise.all([
    ThreadMessage.deleteMany({}),
    ThreadSettings.deleteMany({}),
    ThreadFriendRequestDecline.deleteMany({}),
    Report.deleteMany({}),
    Friendship.deleteMany({}),
    Conversation.deleteMany({}),
    Message.deleteMany({}),
    User.deleteMany({}),
  ]);

  resetThreadRateLimits();
});

const createUser = async (label, overrides = {}) => {
  seq += 1;
  const nickname = `${label}${seq}`;
  return User.create({
    email: `${label}-${seq}@gecskp.ac.in`,
    password: "irrelevant",
    isVerified: true,
    nickname,
    nicknameNormalized: nickname.toLowerCase(),
    avatarSeed: "test-seed",
    ...overrides,
  });
};

const createThreadMessage = async (
  sender,
  content = "hello",
  {
    createdAt = null,
    nickname = null,
    avatarSeed = null,
    type = "text",
    gif = null,
    replyTo = null,
  } = {}
) => {
  const doc = await ThreadMessage.create({
    sender: sender._id,
    nickname: nickname || sender.nickname || `Tester${seq}`,
    avatarSeed: avatarSeed || sender.avatarSeed || "test-seed",
    avatarOptions: {},
    content: encryptMessage(content),
    type,
    ...(gif ? { gif } : {}),
    ...(replyTo ? { replyTo } : {}),
  });

  if (createdAt) {
    await ThreadMessage.collection.updateOne(
      { _id: doc._id },
      { $set: { createdAt } }
    );
    doc.createdAt = createdAt;
  }

  return doc;
};

const createMockResponse = () => {
  const result = { statusCode: 200, body: null };
  result.res = {
    status(code) {
      result.statusCode = code;
      return this;
    },
    json(body) {
      result.body = body;
      return body;
    },
  };
  return result;
};

const sortedPairKey = (userA, userB) => {
  const ids = [userA._id.toString(), userB._id.toString()].sort();
  return { userA: ids[0], userB: ids[1], pairKey: `${ids[0]}_${ids[1]}` };
};

const authHeaders = (user) => ({
  Authorization: `Bearer ${jwt.sign(
    { userId: user._id.toString(), email: user.email },
    "test-jwt-secret",
    { expiresIn: "15m" }
  )}`,
});

const connect = (user, { thread = true, friends = false } = {}) => {
  socketSeq += 1;
  const socket = {
    id: `thread-socket-${socketSeq}`,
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

  if (thread) registerThreadHandlers(socket, io);
  if (friends) registerFriendHandlers(socket, io);

  return socket;
};

const emitWithAck = (socket, event, payload) =>
  new Promise((resolve) => socket.trigger(event, payload, resolve));

const sendThreadRequest = (socket, message) =>
  emitWithAck(socket, "send-friend-request-from-thread", {
    messageId: message._id.toString(),
  });

const declineThreadRequest = (socket, friendshipId) =>
  socket.trigger("respond-friend-request", {
    friendshipId: friendshipId.toString(),
    accept: false,
  });

const directionKey = (sender, recipient) =>
  `${sender._id.toString()}_${recipient._id.toString()}`;

const eventsNamed = (socket, event) =>
  socket.emitted.filter((entry) => entry.event === event);

const joinThread = (socket) => emitWithAck(socket, "join-thread", {});

// Files a real Campus Thread report through the HTTP endpoint, because the
// auto-hide threshold is wired into that handler.
const postThreadReport = (reporter, message, reason = "harassment") =>
  requestJson(ctx.baseUrl, "/report", {
    method: "POST",
    headers: authHeaders(reporter),
    body: { threadMessageId: message._id.toString(), reason },
  });

test("posting stores an encrypted message and broadcasts without any user id", async () => {
  const alice = await createUser("thread-alice");
  const bob = await createUser("thread-bob");

  const aliceSocket = connect(alice);
  const bobSocket = connect(bob);

  const bobJoin = await emitWithAck(bobSocket, "join-thread", {});
  assert.equal(bobJoin.ok, true);
  assert.equal(bobJoin.nickname, bob.nickname);
  assert.equal(bobJoin.avatarSeed, bob.avatarSeed);
  assert.ok(!("handle" in bobJoin), "the random handle is gone");

  const ack = await emitWithAck(aliceSocket, "send-thread-message", {
    content: "hello campus",
  });

  assert.equal(ack.ok, true);
  assert.ok(ack.messageId);

  const stored = await ThreadMessage.findById(ack.messageId).lean();
  assert.equal(decryptMessage(stored.content), "hello campus");
  assert.equal(stored.nickname, alice.nickname);
  assert.equal(stored.avatarSeed, alice.avatarSeed);
  assert.equal(stored.handle, undefined);

  const received = bobSocket.emitted.find(
    (entry) => entry.event === "thread-message"
  );
  assert.ok(received, "the other room member receives the message");

  assert.deepEqual(
    Object.keys(received.payload).sort(),
    [
      "_id",
      "adminView",
      "avatarOptions",
      "avatarSeed",
      "content",
      "createdAt",
      "deletedByUser",
      "gif",
      "mine",
      "moderated",
      "nickname",
      "postedInAdminOnly",
      "reactions",
      "relationship",
      "replyTo",
      "reportedByMe",
      "type",
    ].sort()
  );
  assert.equal(received.payload.mine, false);
  assert.equal(received.payload.postedInAdminOnly, false);
  assert.equal(received.payload.nickname, alice.nickname);
  assert.equal(received.payload.avatarSeed, alice.avatarSeed);
  assert.ok(
    !JSON.stringify(received.payload).includes(alice._id.toString()),
    "no account id appears in the thread payload"
  );
});

test("history carries a per-viewer relationship and never an account id", async () => {
  const viewer = await createUser("rel-viewer");
  const friendSender = await createUser("rel-friend");
  const sentSender = await createUser("rel-sent");
  const receivedSender = await createUser("rel-received");
  const strangerSender = await createUser("rel-stranger");
  const expiredSender = await createUser("rel-expired");
  const moderatedSender = await createUser("rel-moderated");

  const friendMessage = await createThreadMessage(friendSender, "friend message");
  const sentMessage = await createThreadMessage(sentSender, "sent message");
  const receivedMessage = await createThreadMessage(
    receivedSender,
    "received message"
  );
  const strangerMessage = await createThreadMessage(
    strangerSender,
    "stranger message"
  );
  const expiredMessage = await createThreadMessage(
    expiredSender,
    "expired message"
  );
  const ownMessage = await createThreadMessage(viewer, "own message");
  const moderatedMessage = await createThreadMessage(
    moderatedSender,
    "moderated message"
  );

  // Accepted friendships count regardless of origin (1v1 conversation here).
  const conversation = await Conversation.create({
    participants: [friendSender._id, viewer._id],
    isActive: true,
  });
  const friendFriendship = await Friendship.create({
    ...sortedPairKey(friendSender, viewer),
    status: "accepted",
    requestedBy: friendSender._id,
    origin: "conversation",
    conversationId: conversation._id,
    acceptedAt: new Date(),
  });

  const sentFriendship = await Friendship.create({
    ...sortedPairKey(sentSender, viewer),
    status: "pending",
    requestedBy: viewer._id,
    origin: "thread",
    threadMessageId: sentMessage._id,
  });

  await Friendship.create({
    ...sortedPairKey(receivedSender, viewer),
    status: "pending",
    requestedBy: receivedSender._id,
    origin: "thread",
    threadMessageId: receivedMessage._id,
  });

  // An opt-out and a live decline memory exist for the stranger, but neither
  // may change the public state: it must look exactly like "none".
  await User.updateOne(
    { _id: strangerSender._id },
    { $set: { threadFriendRequestsOptOut: true } }
  );
  await ThreadFriendRequestDecline.create({
    sender: strangerSender._id,
    recipient: viewer._id,
    pairKey: `${strangerSender._id}_${viewer._id}`,
    declinedAt: new Date(),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });

  // An expired pending row must read as "none" immediately, before TTL deletes it.
  await Friendship.create({
    ...sortedPairKey(expiredSender, viewer),
    status: "pending",
    requestedBy: expiredSender._id,
    origin: "thread",
    threadMessageId: expiredMessage._id,
    pendingExpiresAt: new Date(Date.now() - 60 * 1000),
  });

  await ThreadMessage.updateOne(
    { _id: moderatedMessage._id },
    { $set: { deletedByAdmin: true, deletedByAdminAt: new Date() } }
  );

  const page = await getThreadHistory({ viewerId: viewer._id });
  const byId = (doc) =>
    page.messages.find((message) => String(message._id) === String(doc._id));

  assert.equal(byId(friendMessage).relationship, "friend");
  assert.equal(byId(sentMessage).relationship, "pending_sent");
  assert.equal(byId(sentMessage).friendshipId, String(sentFriendship._id));
  assert.ok(byId(sentMessage).relationshipExpiresAt);
  assert.equal(byId(receivedMessage).relationship, "pending_received");
  assert.equal(byId(strangerMessage).relationship, "none");
  assert.equal(byId(expiredMessage).relationship, "none");
  assert.equal(
    Object.prototype.hasOwnProperty.call(byId(ownMessage), "relationship"),
    false,
    "own messages never carry a relationship"
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(byId(moderatedMessage), "relationship"),
    false,
    "moderator placeholders never carry a relationship"
  );

  // The new field (and its opaque request id) must never contain a user id.
  const relationshipFields = page.messages.map((message) => ({
    relationship: message.relationship,
    friendshipId: message.friendshipId,
  }));
  const serialized = JSON.stringify(relationshipFields);
  for (const user of [
    viewer,
    friendSender,
    sentSender,
    receivedSender,
    strangerSender,
    expiredSender,
    moderatedSender,
  ]) {
    assert.ok(
      !serialized.includes(user._id.toString()),
      "relationship contains no account id"
    );
  }
  assert.ok(
    !JSON.stringify(page).includes(viewer._id.toString()),
    "the whole history payload contains no account id"
  );
});

test("live thread messages shape the relationship per viewer", async () => {
  const alice = await createUser("live-alice");
  const bob = await createUser("live-bob");
  const carol = await createUser("live-carol");
  const dave = await createUser("live-dave");

  const aliceSocket = connect(alice);
  const bobSocket = connect(bob);
  const carolSocket = connect(carol);
  const daveSocket = connect(dave);

  await emitWithAck(aliceSocket, "join-thread", {});
  await emitWithAck(bobSocket, "join-thread", {});
  await emitWithAck(carolSocket, "join-thread", {});
  await emitWithAck(daveSocket, "join-thread", {});

  // Bob asked Alice; Alice asked Carol; Dave has no relationship.
  const bobFriendship = await Friendship.create({
    ...sortedPairKey(bob, alice),
    status: "pending",
    requestedBy: bob._id,
    origin: "thread",
  });
  await Friendship.create({
    ...sortedPairKey(carol, alice),
    status: "pending",
    requestedBy: alice._id,
    origin: "thread",
  });

  const ack = await emitWithAck(aliceSocket, "send-thread-message", {
    content: "live relationship check",
  });
  assert.equal(ack.ok, true);

  const latest = (socket) =>
    socket.emitted.filter((entry) => entry.event === "thread-message").at(-1)
      ?.payload;

  const bobView = latest(bobSocket);
  assert.equal(bobView.relationship, "pending_sent");
  assert.equal(bobView.friendshipId, String(bobFriendship._id));

  const carolView = latest(carolSocket);
  assert.equal(carolView.relationship, "pending_received");

  const daveView = latest(daveSocket);
  assert.equal(daveView.relationship, "none");

  const aliceView = latest(aliceSocket);
  assert.equal(
    Object.prototype.hasOwnProperty.call(aliceView, "relationship"),
    false,
    "the author does not receive a self relationship"
  );

  for (const view of [bobView, carolView, daveView, aliceView]) {
    assert.ok(
      !JSON.stringify(view).includes(alice._id.toString()),
      "no account id appears in the live payload"
    );
  }

  // The refresh hook recomputes rows the client holds without exposing ids.
  const refresh = await emitWithAck(bobSocket, "get-thread-relationships", {
    messageIds: [ack.messageId.toString()],
  });
  assert.equal(refresh.ok, true);
  assert.equal(
    refresh.relationships[ack.messageId.toString()].relationship,
    "pending_sent"
  );
  assert.ok(!JSON.stringify(refresh).includes(alice._id.toString()));

  const ownRefresh = await emitWithAck(aliceSocket, "get-thread-relationships", {
    messageIds: [ack.messageId.toString()],
  });
  assert.equal(ownRefresh.ok, true);
  assert.equal(ownRefresh.relationships[ack.messageId.toString()], undefined);
});

test("per-user rate limit allows a burst of five then rejects", async () => {
  const alice = await createUser("rate-alice");
  const socket = connect(alice);

  const results = [];
  for (let i = 0; i < 6; i += 1) {
    results.push(await emitWithAck(socket, "send-thread-message", { content: `m${i}` }));
  }

  assert.equal(results.slice(0, 5).every((r) => r.ok), true);
  assert.equal(results[5].ok, false);
  assert.equal(results[5].code, "THREAD_RATE_LIMITED");
  assert.equal(await ThreadMessage.countDocuments({ sender: alice._id }), 5);
});

test("history only includes messages from the last 72 hours", async () => {
  const alice = await createUser("history-alice");
  const viewer = await createUser("history-viewer");

  const tooOld = await createThreadMessage(alice, "too old", {
    createdAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
  });
  const inside = await createThreadMessage(alice, "inside window", {
    createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
  });
  const newest = await createThreadMessage(alice, "newest");

  const page = await getThreadHistory({ viewerId: viewer._id });

  const ids = page.messages.map((message) => String(message._id));
  assert.equal(ids.includes(String(tooOld._id)), false);
  assert.equal(ids.includes(String(inside._id)), true);
  assert.equal(ids.includes(String(newest._id)), true);
  assert.equal(page.messages.at(-1).content, "newest");
});

test("history uses the sender's current profile identity and falls back to the stored snapshot", async () => {
  const author = await createUser("identity-author");
  const viewer = await createUser("identity-viewer");

  const message = await createThreadMessage(author, "identity check", {
    nickname: "Old Thread Nick",
    avatarSeed: "old-thread-seed",
  });

  // The 1v1 chat renders the current profile, so thread history must too.
  await User.updateOne(
    { _id: author._id },
    {
      $set: {
        nickname: "Current Thread Nick",
        avatarSeed: "current-thread-seed",
        avatarOptions: { hair: "short01" },
      },
    }
  );

  let page = await getThreadHistory({ viewerId: viewer._id });
  let shaped = page.messages.find((m) => String(m._id) === String(message._id));
  assert.equal(shaped.nickname, "Current Thread Nick");
  assert.equal(shaped.avatarSeed, "current-thread-seed");
  assert.deepEqual(shaped.avatarOptions, { hair: "short01" });
  assert.ok(
    !JSON.stringify(page).includes(author._id.toString()),
    "history never exposes the sender id"
  );

  // A deleted account cannot be resolved live; the post-time snapshot keeps
  // the row readable without leaking the account.
  await User.deleteOne({ _id: author._id });
  page = await getThreadHistory({ viewerId: viewer._id });
  shaped = page.messages.find((m) => String(m._id) === String(message._id));
  assert.equal(shaped.nickname, "Old Thread Nick");
  assert.equal(shaped.avatarSeed, "old-thread-seed");
});

test("thread friend-request cards and admin context use the requester's current profile", async () => {
  const requester = await createUser("card-requester");
  const recipient = await createUser("card-recipient");

  const message = await createThreadMessage(requester, "request me", {
    nickname: "Stale Thread Nick",
    avatarSeed: "stale-thread-seed",
  });

  const pair = sortedPairKey(requester, recipient);
  await Friendship.create({
    ...pair,
    status: "pending",
    requestedBy: requester._id,
    origin: "thread",
    threadMessageId: message._id,
    threadNickname: "Stale Thread Nick",
    threadAvatarSeed: "stale-thread-seed",
    threadAvatarOptions: { hair: "stale" },
    threadPreview: "request me",
  });

  await User.updateOne(
    { _id: requester._id },
    {
      $set: {
        nickname: "Fresh Thread Nick",
        avatarSeed: "fresh-thread-seed",
        avatarOptions: { hair: "short01" },
      },
    }
  );

  const cardResponse = createMockResponse();
  await handleGetThreadFriendRequests(
    { user: { userId: recipient._id } },
    cardResponse.res,
    (err) => {
      throw err;
    }
  );

  const card = cardResponse.body.data.requests[0];
  assert.equal(card.nickname, "Fresh Thread Nick");
  assert.equal(card.avatarSeed, "fresh-thread-seed");
  assert.deepEqual(card.avatarOptions, { hair: "short01" });
  assert.equal(
    Object.prototype.hasOwnProperty.call(card, "preview"),
    false,
    "the recipient payload has no message preview field"
  );
  assert.ok(
    !JSON.stringify(cardResponse.body).includes("request me"),
    "the recipient payload never includes the triggering message text"
  );
  assert.ok(
    !JSON.stringify(cardResponse.body).includes(requester._id.toString()),
    "the friend card never exposes the requester id"
  );

  await Report.create({
    reporter: recipient._id,
    reported: requester._id,
    threadMessageId: message._id,
    reason: "harassment",
  });

  const adminResponse = createMockResponse();
  await handleGetThreadReportContext(
    { params: { messageId: message._id.toString() } },
    adminResponse.res,
    (err) => {
      throw err;
    }
  );

  const reported = adminResponse.body.messages.find(
    (m) => m.context === "reported"
  );
  assert.equal(reported.nickname, "Fresh Thread Nick");
  assert.equal(reported.avatarSeed, "fresh-thread-seed");
  assert.deepEqual(reported.avatarOptions, { hair: "short01" });
  assert.equal(
    adminResponse.body.threadFriendRequest.nickname,
    "Fresh Thread Nick"
  );
  assert.equal(
    adminResponse.body.threadFriendRequest.avatarSeed,
    "fresh-thread-seed"
  );
  // Moderation still needs the conversation context the request came from.
  assert.equal(adminResponse.body.threadFriendRequest.preview, "request me");
});

test("purge deletes expired thread messages but keeps pending report evidence", async () => {
  const reporter = await createUser("purge-reporter");
  const sender = await createUser("purge-sender");

  const reported = await createThreadMessage(sender, "reported", {
    createdAt: new Date(Date.now() - 100 * 60 * 60 * 1000),
  });
  const plain = await createThreadMessage(sender, "plain", {
    createdAt: new Date(Date.now() - 100 * 60 * 60 * 1000),
  });
  const fresh = await createThreadMessage(sender, "fresh");

  await Report.create({
    reporter: reporter._id,
    reported: sender._id,
    threadMessageId: reported._id,
    reason: "harassment",
  });

  const result = await purgeExpiredThreadMessages();

  assert.equal(result.deletedCount, 1);
  assert.ok(await ThreadMessage.findById(reported._id), "reported evidence is kept");
  assert.equal(await ThreadMessage.findById(plain._id), null);
  assert.ok(await ThreadMessage.findById(fresh._id), "messages inside 72h are kept");
});

test("unsend soft-deletes the message and removes it from history", async () => {
  const alice = await createUser("unsend-alice");
  const bob = await createUser("unsend-bob");

  const message = await createThreadMessage(alice, "kill me");
  const socket = connect(alice);

  const ack = await emitWithAck(socket, "unsend-thread-message", {
    messageId: message._id.toString(),
  });
  assert.equal(ack.ok, true);

  const stored = await ThreadMessage.findById(message._id).lean();
  assert.ok(stored, "the row remains for moderation");
  assert.equal(stored.deletedByUser, true);
  assert.ok(stored.deletedAt instanceof Date);
  assert.equal(stored.deletedBy.toString(), alice._id.toString());

  const page = await getThreadHistory({ viewerId: bob._id });
  assert.equal(
    page.messages.some((m) => String(m._id) === String(message._id)),
    false
  );
});

test("admins can remove any thread message and users only receive a placeholder", async () => {
  const admin = await createUser("thread-admin", { isAdmin: true });
  const author = await createUser("remove-author");
  const viewer = await createUser("remove-viewer");

  const gif = {
    url: "https://static.klipy.com/ii/secret/14/af/secret.gif",
    previewUrl: "https://static.klipy.com/ii/secret/14/af/secret-preview.jpg",
    animatedUrl: "https://static.klipy.com/ii/secret/14/af/secret.mp4",
    animatedPreviewUrl:
      "https://static.klipy.com/ii/secret/14/af/secret-preview.webp",
    width: 200,
    height: 150,
    provider: "klipy",
  };
  const message = await createThreadMessage(author, "highly sensitive text", {
    type: "gif",
    gif,
  });
  const reply = await createThreadMessage(viewer, "quoting the secret", {
    replyTo: {
      messageId: message._id,
      sender: author._id,
      content: message.content,
      type: "gif",
      nickname: author.nickname,
    },
  });
  await ThreadMessage.updateOne(
    { _id: message._id },
    { $set: { reactions: [{ user: viewer._id, emoji: "👍" }] } }
  );

  const report = await Report.create({
    reporter: viewer._id,
    reported: author._id,
    threadMessageId: message._id,
    reason: "harassment",
  });

  const adminSocket = connect(admin);
  const viewerSocket = connect(viewer);
  await emitWithAck(adminSocket, "join-thread", {});
  await emitWithAck(viewerSocket, "join-thread", {});

  // Non-admins get a rejection and the message is untouched.
  const forbidden = await requestJson(
    ctx.baseUrl,
    `/admin/thread/messages/${message._id}/delete`,
    { method: "PATCH", headers: authHeaders(viewer) }
  );
  assert.equal(forbidden.status, 403);
  assert.equal(
    (await ThreadMessage.findById(message._id)).deletedByAdmin,
    false
  );

  const removed = await requestJson(
    ctx.baseUrl,
    `/admin/thread/messages/${message._id}/delete`,
    {
      method: "PATCH",
      headers: authHeaders(admin),
      body: { reason: "doxxing" },
    }
  );
  assert.equal(removed.status, 200);

  // Content is retained for moderation, never deleted.
  const stored = await ThreadMessage.findById(message._id).lean();
  assert.equal(decryptMessage(stored.content), "highly sensitive text");
  assert.equal(stored.deletedByAdmin, true);
  assert.equal(stored.deletedByUser, false);
  assert.equal(stored.deletedByAdminId.toString(), admin._id.toString());
  assert.equal(stored.deletedByAdminReason, "doxxing");

  // A reply that quoted this message no longer stores the copied text either.
  const storedReply = await ThreadMessage.findById(reply._id).lean();
  assert.equal(storedReply.replyTo.content, null);
  assert.equal(storedReply.replyTo.type, "text");

  // The pending report records the action taken.
  const updatedReport = await Report.findById(report._id).lean();
  assert.equal(updatedReport.actionTaken, "thread_message_removed");
  assert.equal(updatedReport.actionTakenBy.toString(), admin._id.toString());
  assert.equal(updatedReport.actionTakenReason, "doxxing");

  // Live broadcast: regular users get a content-free placeholder.
  const viewerBroadcast = viewerSocket.emitted
    .filter((entry) => entry.event === "thread-message-moderated")
    .at(-1)?.payload;
  assert.ok(viewerBroadcast, "the removal is broadcast to the room");
  assert.equal(String(viewerBroadcast._id), String(message._id));
  assert.equal(viewerBroadcast.moderated, true);
  assert.equal(viewerBroadcast.adminView, false);
  assert.equal(viewerBroadcast.content, null);
  assert.equal(viewerBroadcast.gif, null);
  assert.equal(viewerBroadcast.type, "text");
  assert.equal(viewerBroadcast.replyTo, null);
  assert.deepEqual(viewerBroadcast.reactions, []);
  assert.ok(
    !JSON.stringify(viewerBroadcast).includes("highly sensitive text")
  );
  assert.ok(!JSON.stringify(viewerBroadcast).includes(gif.url));
  assert.ok(!JSON.stringify(viewerBroadcast).includes(gif.animatedUrl));
  assert.ok(
    !JSON.stringify(viewerBroadcast).includes(gif.animatedPreviewUrl)
  );

  // Admin sockets still receive the original evidence and removal metadata.
  const adminBroadcast = adminSocket.emitted
    .filter((entry) => entry.event === "thread-message-moderated")
    .at(-1)?.payload;
  assert.ok(adminBroadcast);
  assert.equal(adminBroadcast.adminView, true);
  assert.equal(adminBroadcast.content, "highly sensitive text");
  assert.equal(adminBroadcast.gif.url, gif.url);
  assert.equal(adminBroadcast.gif.animatedUrl, gif.animatedUrl);
  assert.equal(
    adminBroadcast.gif.animatedPreviewUrl,
    gif.animatedPreviewUrl
  );
  assert.equal(adminBroadcast.removedBy, admin.nickname);
  assert.equal(adminBroadcast.removedReason, "doxxing");
  assert.ok(adminBroadcast.removedAt);

  // History for regular users returns the placeholder, including quoted text
  // from replies that were stored before the removal.
  let page = await getThreadHistory({ viewerId: viewer._id });
  const userShaped = page.messages.find(
    (m) => String(m._id) === String(message._id)
  );
  assert.equal(userShaped.content, null);
  assert.equal(userShaped.gif, null);
  assert.equal(userShaped.moderated, true);
  assert.deepEqual(userShaped.reactions, []);
  const replyShaped = page.messages.find(
    (m) => String(m._id) === String(reply._id)
  );
  assert.equal(replyShaped.replyTo.content, null);
  assert.equal(replyShaped.replyTo.removed, true);
  assert.ok(!JSON.stringify(page).includes("highly sensitive text"));
  assert.ok(!JSON.stringify(page).includes(gif.url));
  assert.ok(!JSON.stringify(page).includes(gif.animatedUrl));
  assert.ok(!JSON.stringify(page).includes(gif.animatedPreviewUrl));

  // A reconnect fetches history through the socket and sees the placeholder.
  const reconnectSocket = connect(viewer);
  const rejoin = await emitWithAck(reconnectSocket, "join-thread", {});
  assert.equal(rejoin.ok, true);
  const reconnectedHistory = await emitWithAck(
    reconnectSocket,
    "get-thread-history",
    {}
  );
  assert.equal(reconnectedHistory.ok, true);
  const reconnected = reconnectedHistory.messages.find(
    (m) => String(m._id) === String(message._id)
  );
  assert.ok(reconnected);
  assert.equal(reconnected.content, null);
  assert.equal(reconnected.moderated, true);

  // Admin history returns the original body plus who/when/why.
  page = await getThreadHistory({
    viewerId: admin._id,
    viewerIsAdmin: true,
  });
  const adminShaped = page.messages.find(
    (m) => String(m._id) === String(message._id)
  );
  assert.equal(adminShaped.adminView, true);
  assert.equal(adminShaped.content, "highly sensitive text");
  assert.equal(adminShaped.gif.url, gif.url);
  assert.equal(adminShaped.removedBy, admin.nickname);
  assert.equal(adminShaped.removedReason, "doxxing");
  assert.ok(adminShaped.removedAt);

  // The admin report context keeps the distinct removed state plus who/when/why.
  const adminContext = createMockResponse();
  await handleGetThreadReportContext(
    { params: { messageId: message._id.toString() } },
    adminContext.res,
    (err) => {
      throw err;
    }
  );
  const reportedContext = adminContext.body.messages.find(
    (m) => m.context === "reported"
  );
  assert.equal(reportedContext.deletedByAdmin, true);
  assert.equal(reportedContext.deletedByAdminName, admin.nickname);
  assert.equal(reportedContext.deletedByAdminReason, "doxxing");
  assert.equal(reportedContext.content, "highly sensitive text");

  // The report list card carries the action and moderator metadata too.
  const reportListResponse = createMockResponse();
  await handleGetReports({ query: {} }, reportListResponse.res, (err) => {
    throw err;
  });
  const reportCard = reportListResponse.body.find(
    (r) => String(r._id) === String(report._id)
  );
  assert.ok(reportCard);
  assert.equal(reportCard.actionTaken, "thread_message_removed");
  assert.equal(reportCard.threadDeletedByAdmin, true);
  assert.equal(reportCard.threadDeletedByUser, false);
  assert.equal(reportCard.threadRemovedBy, admin.nickname);
  assert.equal(reportCard.threadRemovedReason, "doxxing");
  assert.ok(reportCard.threadRemovedAt);

  // Repeated removal is an idempotent success and does not rebroadcast.
  const moderatedBefore = viewerSocket.emitted.filter(
    (entry) => entry.event === "thread-message-moderated"
  ).length;
  const again = await requestJson(
    ctx.baseUrl,
    `/admin/thread/messages/${message._id}/delete`,
    {
      method: "PATCH",
      headers: authHeaders(admin),
      body: { reason: "different reason" },
    }
  );
  assert.equal(again.status, 200);
  assert.equal(again.body.alreadyRemoved, true);
  assert.equal(
    viewerSocket.emitted.filter(
      (entry) => entry.event === "thread-message-moderated"
    ).length,
    moderatedBefore
  );
  const unchanged = await ThreadMessage.findById(message._id).lean();
  assert.equal(unchanged.deletedByAdminReason, "doxxing");
  assert.equal(
    unchanged.deletedByAdminAt.getTime(),
    stored.deletedByAdminAt.getTime()
  );
});

test("admin removal after an author unsend records both states and stays hidden", async () => {
  const admin = await createUser("post-unsend-admin", { isAdmin: true });
  const author = await createUser("post-unsend-author");
  const viewer = await createUser("post-unsend-viewer");

  const message = await createThreadMessage(author, "already unsent words");
  await ThreadMessage.updateOne(
    { _id: message._id },
    {
      $set: {
        deletedByUser: true,
        deletedAt: new Date(),
        deletedBy: author._id,
      },
    }
  );
  const report = await Report.create({
    reporter: viewer._id,
    reported: author._id,
    threadMessageId: message._id,
    reason: "harassment",
  });

  const adminSocket = connect(admin);
  const viewerSocket = connect(viewer);
  await emitWithAck(adminSocket, "join-thread", {});
  await emitWithAck(viewerSocket, "join-thread", {});

  const removed = await requestJson(
    ctx.baseUrl,
    `/admin/thread/messages/${message._id}/delete`,
    {
      method: "PATCH",
      headers: authHeaders(admin),
      body: { reason: "post-unsend review" },
    }
  );
  assert.equal(removed.status, 200);

  const stored = await ThreadMessage.findById(message._id).lean();
  assert.equal(stored.deletedByUser, true);
  assert.equal(stored.deletedByAdmin, true);
  assert.equal(stored.deletedByAdminReason, "post-unsend review");

  // Regular users never see the message reappear.
  const page = await getThreadHistory({ viewerId: viewer._id });
  assert.equal(
    page.messages.some((m) => String(m._id) === String(message._id)),
    false
  );
  assert.equal(
    viewerSocket.emitted.some(
      (entry) => entry.event === "thread-message-moderated"
    ),
    false
  );
  assert.ok(
    viewerSocket.emitted.some(
      (entry) =>
        entry.event === "thread-message-unsent" &&
        String(entry.payload.messageId) === String(message._id)
    )
  );

  // Admins do not re-expose author-unsent messages in the thread; they keep the
  // original evidence in report context instead.
  const adminPage = await getThreadHistory({
    viewerId: admin._id,
    viewerIsAdmin: true,
  });
  assert.equal(
    adminPage.messages.some((m) => String(m._id) === String(message._id)),
    false
  );

  const adminContext = createMockResponse();
  await handleGetThreadReportContext(
    { params: { messageId: message._id.toString() } },
    adminContext.res,
    (err) => {
      throw err;
    }
  );
  const reportedContext = adminContext.body.messages.find(
    (m) => m.context === "reported"
  );
  assert.equal(reportedContext.content, "already unsent words");
  assert.equal(reportedContext.deletedByUser, true);
  assert.equal(reportedContext.deletedByAdmin, true);
  assert.equal(reportedContext.deletedByAdminReason, "post-unsend review");

  // The report card keeps author-deletion and moderator-removal as distinct
  // states, while still recording the action taken.
  const updatedReport = await Report.findById(report._id).lean();
  assert.equal(updatedReport.actionTaken, "thread_message_removed");
  const reportListResponse = createMockResponse();
  await handleGetReports({ query: {} }, reportListResponse.res, (err) => {
    throw err;
  });
  const reportCard = reportListResponse.body.find(
    (r) => String(r._id) === String(report._id)
  );
  assert.equal(reportCard.threadDeletedByUser, true);
  assert.equal(reportCard.threadDeletedByAdmin, true);
  assert.equal(reportCard.actionTaken, "thread_message_removed");
  assert.equal(reportCard.threadRemovedReason, "post-unsend review");
});


test("thread reactions aggregate counts and never expose reactor ids", async () => {
  const alice = await createUser("react-alice");
  const bob = await createUser("react-bob");
  const carol = await createUser("react-carol");

  const message = await createThreadMessage(alice, "react to me");
  const aliceSocket = connect(alice);
  const bobSocket = connect(bob);
  const carolSocket = connect(carol);

  await emitWithAck(aliceSocket, "join-thread", {});
  await emitWithAck(bobSocket, "join-thread", {});
  await emitWithAck(carolSocket, "join-thread", {});

  const first = await emitWithAck(bobSocket, "react-thread-message", {
    messageId: message._id.toString(),
    emoji: "👍",
  });
  assert.equal(first.ok, true);

  let broadcast = aliceSocket.emitted
    .filter((entry) => entry.event === "thread-message-reaction")
    .at(-1);
  assert.deepEqual(broadcast.payload.reactions, [
    { emoji: "👍", count: 1, mine: false },
  ]);

  const second = await emitWithAck(carolSocket, "react-thread-message", {
    messageId: message._id.toString(),
    emoji: "👍",
  });
  assert.equal(second.ok, true);

  broadcast = bobSocket.emitted
    .filter((entry) => entry.event === "thread-message-reaction")
    .at(-1);
  assert.deepEqual(broadcast.payload.reactions, [
    { emoji: "👍", count: 2, mine: true },
  ]);
  assert.ok(
    !JSON.stringify(broadcast.payload).includes(bob._id.toString()) &&
      !JSON.stringify(broadcast.payload).includes(carol._id.toString()),
    "no reactor account ids are exposed"
  );

  // A second tap with the same emoji toggles the viewer's reaction off.
  const removed = await emitWithAck(bobSocket, "react-thread-message", {
    messageId: message._id.toString(),
    emoji: null,
  });
  assert.equal(removed.ok, true);

  broadcast = aliceSocket.emitted
    .filter((entry) => entry.event === "thread-message-reaction")
    .at(-1);
  assert.deepEqual(broadcast.payload.reactions, [
    { emoji: "👍", count: 1, mine: false },
  ]);

  const stored = await ThreadMessage.findById(message._id).lean();
  assert.equal(stored.reactions.length, 1);
  assert.equal(stored.reactions[0].emoji, "👍");
  assert.equal(stored.reactions[0].user.toString(), carol._id.toString());
});

test("thread GIF messages validate the URL and keep the provider server-side", async () => {
  const alice = await createUser("gif-alice");
  const bob = await createUser("gif-bob");
  const socket = connect(alice);
  const bobSocket = connect(bob);

  await emitWithAck(socket, "join-thread", {});
  await emitWithAck(bobSocket, "join-thread", {});

  const gif = {
    url: "https://static.klipy.com/ii/loop/14/af/loop.gif",
    previewUrl: "https://static.klipy.com/ii/loop/14/af/loop-preview.jpg",
    animatedUrl: "https://static.klipy.com/ii/loop/14/af/loop.mp4",
    animatedPreviewUrl:
      "https://static.klipy.com/ii/loop/14/af/loop-small.webp",
    width: 320,
    height: 200,
    provider: "evil-provider",
  };

  const ack = await emitWithAck(socket, "send-thread-message", {
    type: "gif",
    gif,
  });
  assert.equal(ack.ok, true);

  const stored = await ThreadMessage.findById(ack.messageId).lean();
  assert.equal(stored.type, "gif");
  assert.equal(stored.gif.provider, "klipy");
  assert.equal(stored.gif.url, gif.url);
  assert.equal(stored.gif.animatedUrl, gif.animatedUrl);
  assert.equal(stored.gif.animatedPreviewUrl, gif.animatedPreviewUrl);
  assert.equal(decryptMessage(stored.content), "[GIF]");

  const received = bobSocket.emitted.find(
    (entry) => entry.event === "thread-message" && entry.payload.type === "gif"
  );
  assert.ok(received);
  assert.equal(received.payload.gif.url, gif.url);
  assert.equal(received.payload.gif.animatedUrl, gif.animatedUrl);
  assert.equal(
    received.payload.gif.animatedPreviewUrl,
    gif.animatedPreviewUrl
  );

  // A cross-asset animatedUrl is dropped by validation instead of failing the
  // send: the stored row and the broadcast carry only the validated URLs.
  const mixedAck = await emitWithAck(socket, "send-thread-message", {
    type: "gif",
    gif: {
      ...gif,
      animatedUrl: "https://static.klipy.com/ii/other/loop.mp4",
    },
  });
  assert.equal(mixedAck.ok, true);

  const mixedStored = await ThreadMessage.findById(mixedAck.messageId).lean();
  assert.equal(mixedStored.gif.url, gif.url);
  assert.equal("animatedUrl" in mixedStored.gif, false);
  assert.equal(mixedStored.gif.animatedPreviewUrl, gif.animatedPreviewUrl);
  assert.ok(!JSON.stringify(mixedStored).includes("ii/other/loop.mp4"));

  const mixedBroadcast = bobSocket.emitted
    .filter(
      (entry) =>
        entry.event === "thread-message" &&
        entry.payload.gif?.url === gif.url
    )
    .at(-1)?.payload;
  assert.ok(mixedBroadcast);
  assert.equal(mixedBroadcast.gif.animatedUrl, null);
  assert.equal(
    mixedBroadcast.gif.animatedPreviewUrl,
    gif.animatedPreviewUrl
  );
  assert.ok(!JSON.stringify(mixedBroadcast).includes("ii/other/loop.mp4"));

  // Quoting a GIF keeps only the placeholder text; no GIF URL (including the
  // animated renditions) is copied into the reply snapshot.
  const quoteAck = await emitWithAck(bobSocket, "send-thread-message", {
    content: "quoting the gif",
    replyTo: { messageId: String(ack.messageId) },
  });
  assert.equal(quoteAck.ok, true);
  const quotePayload = socket.emitted.find(
    (entry) =>
      entry.event === "thread-message" &&
      String(entry.payload.replyTo?.messageId) === String(ack.messageId)
  )?.payload;
  assert.ok(quotePayload);
  assert.equal(quotePayload.gif, null);
  assert.equal(quotePayload.replyTo.type, "gif");
  assert.equal(quotePayload.replyTo.content, "[GIF]");
  assert.ok(!JSON.stringify(quotePayload).includes(gif.url));
  assert.ok(!JSON.stringify(quotePayload).includes(gif.animatedUrl));
  assert.ok(
    !JSON.stringify(quotePayload).includes(gif.animatedPreviewUrl)
  );

  const rejected = await emitWithAck(socket, "send-thread-message", {
    type: "gif",
    gif: { ...gif, url: "https://evil.example/loop.gif" },
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, "THREAD_VALIDATION");

  // An animated rendition is held to the same host allowlist as the main GIF.
  const rejectedAnimated = await emitWithAck(socket, "send-thread-message", {
    type: "gif",
    gif: { ...gif, animatedUrl: "https://evil.example/loop.mp4" },
  });
  assert.equal(rejectedAnimated.ok, false);
  assert.equal(rejectedAnimated.code, "THREAD_VALIDATION");
});

test("thread replies are resolved server-side and labelled per viewer", async () => {
  const alice = await createUser("reply-alice");
  const bob = await createUser("reply-bob");
  const carol = await createUser("reply-carol");

  const original = await createThreadMessage(alice, "the original take");
  const bobSocket = connect(bob);
  const aliceSocket = connect(alice);
  const carolSocket = connect(carol);

  await emitWithAck(bobSocket, "join-thread", {});
  await emitWithAck(aliceSocket, "join-thread", {});
  await emitWithAck(carolSocket, "join-thread", {});

  const ack = await emitWithAck(bobSocket, "send-thread-message", {
    content: "replying",
    replyTo: {
      messageId: original._id.toString(),
      // Client-supplied content/nickname must be ignored.
      content: "spoofed",
      nickname: "Spoofed",
    },
  });
  assert.equal(ack.ok, true);

  const aliceView = aliceSocket.emitted
    .filter((entry) => entry.event === "thread-message")
    .at(-1).payload;
  assert.equal(aliceView.replyTo.content, "the original take");
  assert.equal(aliceView.replyTo.nickname, alice.nickname);
  assert.equal(aliceView.replyTo.viewerRelative, true);
  assert.equal(aliceView.replyTo.senderIsYou, true);

  const carolView = carolSocket.emitted
    .filter((entry) => entry.event === "thread-message")
    .at(-1).payload;
  assert.equal(carolView.replyTo.content, "the original take");
  assert.equal(carolView.replyTo.nickname, alice.nickname);
  assert.equal(carolView.replyTo.senderIsYou, false);
  assert.ok(
    !JSON.stringify(carolView.replyTo).includes(alice._id.toString()),
    "reply shape contains no account id"
  );
});

test("a first thread decline is only a strike; a second blocks for five days", async () => {
  const recipient = await createUser("strike-recipient");
  const requester = await createUser("strike-requester");

  const message = await createThreadMessage(recipient, "friend me");
  const requesterSocket = connect(requester, { thread: false, friends: true });
  const recipientSocket = connect(recipient, { thread: false, friends: true });

  const first = await sendThreadRequest(requesterSocket, message);
  assert.equal(first.ok, true);
  await declineThreadRequest(recipientSocket, first.friendshipId);

  assert.equal(
    await Friendship.countDocuments({ requestedBy: requester._id }),
    0
  );

  const afterFirst = await ThreadFriendRequestDecline.findOne({
    pairKey: directionKey(requester, recipient),
  }).lean();
  assert.ok(afterFirst, "the decline is remembered directionally");
  assert.equal(afterFirst.strikeCount, 1);
  assert.equal(afterFirst.blockedUntil, null);
  assert.ok(afterFirst.expiresAt.getTime() > Date.now());

  // Strike 1 does not block: the same sender may ask again immediately.
  const second = await sendThreadRequest(requesterSocket, message);
  assert.equal(second.ok, true);
  assert.notEqual(
    second.friendshipId.toString(),
    first.friendshipId.toString(),
    "the retry creates a new request"
  );

  await declineThreadRequest(recipientSocket, second.friendshipId);

  const afterSecond = await ThreadFriendRequestDecline.findOne({
    pairKey: directionKey(requester, recipient),
  }).lean();
  assert.equal(afterSecond.strikeCount, 2);
  assert.ok(afterSecond.blockedUntil, "the second strike starts a block");
  const expectedBlockEnd = Date.now() + THREAD_DECLINE_BLOCK_MS;
  assert.ok(
    Math.abs(afterSecond.blockedUntil.getTime() - expectedBlockEnd) < 5000,
    "the block lasts five days"
  );
  assert.ok(
    afterSecond.expiresAt.getTime() >= afterSecond.blockedUntil.getTime(),
    "TTL outlives the active block"
  );

  // While blocked: same code and wording as an opt-out, with nothing leaked.
  const blocked = await sendThreadRequest(requesterSocket, message);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "THREAD_REQUESTS_OPTED_OUT");
  assert.deepEqual(Object.keys(blocked).sort(), ["code", "message", "ok"]);
  assert.equal(
    blocked.message,
    "This person isn't accepting friend requests from the thread.",
    "the block is indistinguishable from an opt-out"
  );

  // A rejected attempt creates no row, so it consumes neither cap.
  assert.equal(
    await Friendship.countDocuments({
      requestedBy: requester._id,
      origin: "thread",
    }),
    0
  );

  // The public relationship must still read "none" after the decline.
  const page = await getThreadHistory({ viewerId: requester._id });
  const viewed = page.messages.find(
    (item) => String(item._id) === String(message._id)
  );
  assert.equal(viewed.relationship, "none");

  // Blocks are directional: the recipient may still ask the requester.
  const reverseMessage = await createThreadMessage(requester, "reverse");
  const reverse = await sendThreadRequest(recipientSocket, reverseMessage);
  assert.equal(reverse.ok, true, "the other direction is not blocked");
});

test("accepting a thread request clears its directional decline strike", async () => {
  const recipient = await createUser("clear-recipient");
  const requester = await createUser("clear-requester");

  const message = await createThreadMessage(recipient, "friend me");
  const requesterSocket = connect(requester, { thread: false, friends: true });
  const recipientSocket = connect(recipient, { thread: false, friends: true });

  const first = await sendThreadRequest(requesterSocket, message);
  assert.equal(first.ok, true);
  await declineThreadRequest(recipientSocket, first.friendshipId);
  assert.ok(
    await ThreadFriendRequestDecline.exists({
      pairKey: directionKey(requester, recipient),
    })
  );

  // A first strike does not block, so the sender can ask again and this time
  // the recipient accepts.
  const second = await sendThreadRequest(requesterSocket, message);
  assert.equal(second.ok, true);
  await recipientSocket.trigger("respond-friend-request", {
    friendshipId: second.friendshipId.toString(),
    accept: true,
  });

  assert.equal(
    await ThreadFriendRequestDecline.countDocuments({
      pairKey: directionKey(requester, recipient),
    }),
    0,
    "acceptance supersedes the decline record"
  );
  const friendship = await Friendship.findOne({
    pairKey: sortedPairKey(requester, recipient).pairKey,
  }).lean();
  assert.equal(friendship.status, "accepted");
});

test("decline strikes use injected timestamps for the window and block expiry", async () => {
  const sender = await createUser("clock-sender");
  const recipient = await createUser("clock-recipient");
  const day = 24 * 60 * 60 * 1000;
  const t0 = new Date("2026-01-01T00:00:00.000Z");

  const first = await recordThreadDecline({
    sender: sender._id,
    recipient: recipient._id,
    now: t0,
  });
  assert.equal(first.strikeCount, 1);
  assert.equal(first.blockedUntil, null);
  assert.equal(
    await findThreadDeclineBlock(sender._id, recipient._id, t0),
    null
  );

  const secondAt = new Date(t0.getTime() + day);
  const second = await recordThreadDecline({
    sender: sender._id,
    recipient: recipient._id,
    now: secondAt,
  });
  assert.equal(second.strikeCount, 2);
  assert.equal(
    second.blockedUntil.getTime(),
    secondAt.getTime() + THREAD_DECLINE_BLOCK_MS
  );

  // Blocked until the instant ends; after it, a new decline starts at strike 1.
  assert.ok(
    await findThreadDeclineBlock(
      sender._id,
      recipient._id,
      new Date(secondAt.getTime() + 4 * day)
    )
  );
  assert.equal(
    await findThreadDeclineBlock(
      sender._id,
      recipient._id,
      new Date(secondAt.getTime() + THREAD_DECLINE_BLOCK_MS + 1000)
    ),
    null
  );

  const afterBlock = await recordThreadDecline({
    sender: sender._id,
    recipient: recipient._id,
    now: new Date(secondAt.getTime() + THREAD_DECLINE_BLOCK_MS + 1000),
  });
  assert.equal(afterBlock.strikeCount, 1);
  assert.equal(afterBlock.blockedUntil, null);

  // A strike older than the strike window also resets to 1.
  const staleAt = new Date(
    afterBlock.declinedAt.getTime() + THREAD_DECLINE_STRIKE_WINDOW_MS + 1000
  );
  const stale = await recordThreadDecline({
    sender: sender._id,
    recipient: recipient._id,
    now: staleAt,
  });
  assert.equal(stale.strikeCount, 1);
  assert.equal(stale.blockedUntil, null);
});

test("legacy 30-day decline records migrate to strike 1 without blocking", async () => {
  const sender = await createUser("legacy-sender");
  const recipient = await createUser("legacy-recipient");
  const declinedAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

  // Simulate a pre-strike-count document: no strikeCount/blockedUntil fields.
  await ThreadFriendRequestDecline.collection.insertOne({
    sender: sender._id,
    recipient: recipient._id,
    pairKey: directionKey(sender, recipient),
    declinedAt,
    expiresAt: new Date(Date.now() + 28 * 24 * 60 * 60 * 1000),
    createdAt: declinedAt,
    updatedAt: declinedAt,
  });

  const legacy = await ThreadFriendRequestDecline.findOne({
    pairKey: directionKey(sender, recipient),
  }).lean();
  assert.ok(legacy, "old documents remain readable");
  assert.equal(legacy.strikeCount, undefined);
  assert.equal(
    await findThreadDeclineBlock(sender._id, recipient._id),
    null,
    "an unmigrated legacy record does not block"
  );

  const migrated = await migrateLegacyThreadDeclines();
  assert.equal(migrated, 1);

  const after = await ThreadFriendRequestDecline.findOne({
    pairKey: directionKey(sender, recipient),
  }).lean();
  assert.equal(after.strikeCount, 1);
  assert.equal(after.blockedUntil, null);
  assert.equal(
    after.declinedAt.getTime(),
    declinedAt.getTime(),
    "migration preserves the original decline time"
  );
  assert.equal(
    await findThreadDeclineBlock(sender._id, recipient._id),
    null,
    "a migrated record does not block"
  );

  // The migrated record still counts as the first strike.
  const second = await recordThreadDecline({
    sender: sender._id,
    recipient: recipient._id,
  });
  assert.equal(second.strikeCount, 2);
  assert.ok(second.blockedUntil);
});

test("concurrent declines are counted atomically", async () => {
  const sender = await createUser("race-sender");
  const recipient = await createUser("race-recipient");

  await Promise.all(
    [0, 1, 2].map(() =>
      recordThreadDecline({ sender: sender._id, recipient: recipient._id })
    )
  );

  const rows = await ThreadFriendRequestDecline.find({
    pairKey: directionKey(sender, recipient),
  }).lean();
  assert.equal(rows.length, 1, "the unique pair key keeps one row");
  assert.equal(rows[0].strikeCount, 3, "no decline is skipped or double counted");
  assert.ok(rows[0].blockedUntil, "the threshold block is applied");
});

test("thread friend-request popups reach only the recipient's thread sockets with no identifiers", async () => {
  const recipient = await createUser("pd-recip");
  const requester = await createUser("pd-requ");
  const outsider = await createUser("pd-outs");

  const message = await createThreadMessage(recipient, "friend me");
  const requesterSocket = connect(requester, { thread: false, friends: true });
  const recipientThreadA = connect(recipient, { thread: true, friends: true });
  const recipientThreadB = connect(recipient, { thread: true, friends: true });
  const recipientFriendsOnly = connect(recipient, {
    thread: false,
    friends: true,
  });
  const outsiderThread = connect(outsider, { thread: true, friends: true });

  await Promise.all([
    joinThread(recipientThreadA),
    joinThread(recipientThreadB),
    joinThread(outsiderThread),
  ]);

  const sent = await sendThreadRequest(requesterSocket, message);
  assert.equal(sent.ok, true);

  for (const socket of [recipientThreadA, recipientThreadB]) {
    const popups = eventsNamed(socket, THREAD_FRIEND_REQUEST_RECEIVED);
    assert.equal(popups.length, 1, "each recipient thread socket gets one popup");
    const payload = popups[0].payload;
    assert.equal(String(payload.friendshipId), String(sent.friendshipId));
    assert.equal(payload.nickname, requester.nickname);
    assert.equal(payload.avatarSeed, requester.avatarSeed);
    assert.ok(payload.expiresAt, "the popup carries the request expiry");
    assert.equal(Object.prototype.hasOwnProperty.call(payload, "preview"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(payload, "content"), false);
    assert.equal(
      Object.prototype.hasOwnProperty.call(payload, "threadPreview"),
      false
    );

    const serialized = JSON.stringify(payload);
    for (const user of [recipient, requester, outsider]) {
      assert.equal(
        serialized.includes(user._id.toString()),
        false,
        "no account id is included"
      );
    }
  }

  assert.equal(
    eventsNamed(recipientFriendsOnly, THREAD_FRIEND_REQUEST_RECEIVED).length,
    0,
    "a recipient socket outside the thread room gets no popup"
  );
  assert.equal(
    eventsNamed(outsiderThread, THREAD_FRIEND_REQUEST_RECEIVED).length,
    0,
    "another user's thread socket gets no popup"
  );
  assert.equal(
    eventsNamed(requesterSocket, THREAD_FRIEND_REQUEST_RECEIVED).length,
    0,
    "the requester gets no popup"
  );
});

test("no popup is emitted when the recipient is not in the thread", async () => {
  const recipient = await createUser("nr-recip");
  const requester = await createUser("nr-requ");
  const message = await createThreadMessage(recipient, "friend me");

  const requesterSocket = connect(requester, { thread: false, friends: true });
  const recipientSocket = connect(recipient, { thread: false, friends: true });

  const sent = await sendThreadRequest(requesterSocket, message);
  assert.equal(sent.ok, true);
  assert.equal(
    eventsNamed(recipientSocket, THREAD_FRIEND_REQUEST_RECEIVED).length,
    0
  );
});

test("declining from a thread popup uses the same strike path and closes the popup", async () => {
  const recipient = await createUser("pdec-recip");
  const requester = await createUser("pdec-requ");
  const message = await createThreadMessage(recipient, "friend me");

  const requesterSocket = connect(requester, { thread: false, friends: true });
  const recipientThread = connect(recipient, { thread: true, friends: true });
  const recipientOtherTab = connect(recipient, { thread: false, friends: true });
  await joinThread(recipientThread);

  const sent = await sendThreadRequest(requesterSocket, message);
  assert.equal(
    eventsNamed(recipientThread, THREAD_FRIEND_REQUEST_RECEIVED).length,
    1
  );

  // The Friends tab / another device answers; the thread popup must close.
  await recipientOtherTab.trigger("respond-friend-request", {
    friendshipId: sent.friendshipId.toString(),
    accept: false,
  });

  assert.equal(await Friendship.countDocuments({ _id: sent.friendshipId }), 0);
  const memory = await ThreadFriendRequestDecline.findOne({
    pairKey: directionKey(requester, recipient),
  }).lean();
  assert.equal(memory.strikeCount, 1);
  assert.equal(memory.blockedUntil, null);

  const closed = eventsNamed(recipientThread, THREAD_FRIEND_REQUEST_CLOSED);
  assert.equal(closed.length, 1);
  assert.equal(String(closed[0].payload.friendshipId), String(sent.friendshipId));
  assert.equal(
    eventsNamed(requesterSocket, "friend-request-declined").length,
    1
  );
});

test("accepting from the thread popup closes it and notifies both sides", async () => {
  const recipient = await createUser("pacc-recip");
  const requester = await createUser("pacc-requ");
  const message = await createThreadMessage(recipient, "friend me");

  const requesterSocket = connect(requester, { thread: false, friends: true });
  const recipientThreadA = connect(recipient, { thread: true, friends: true });
  const recipientThreadB = connect(recipient, { thread: true, friends: true });
  const recipientOtherTab = connect(recipient, { thread: false, friends: true });
  await Promise.all([joinThread(recipientThreadA), joinThread(recipientThreadB)]);

  const sent = await sendThreadRequest(requesterSocket, message);
  // Another device answers; both thread popups must close.
  await recipientOtherTab.trigger("respond-friend-request", {
    friendshipId: sent.friendshipId.toString(),
    accept: true,
  });

  const friendship = await Friendship.findById(sent.friendshipId).lean();
  assert.equal(friendship.status, "accepted");
  for (const socket of [recipientThreadA, recipientThreadB]) {
    const closed = eventsNamed(socket, THREAD_FRIEND_REQUEST_CLOSED);
    assert.equal(closed.length, 1);
    assert.equal(
      String(closed[0].payload.friendshipId),
      String(sent.friendshipId)
    );
  }

  const accepted = eventsNamed(requesterSocket, "friend-request-accepted");
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].payload.friend.nickname, recipient.nickname);
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      accepted[0].payload.friend,
      "userId"
    ),
    false
  );
});

test("cancelling a thread request closes the recipient popup", async () => {
  const recipient = await createUser("pcan-recip");
  const requester = await createUser("pcan-requ");
  const message = await createThreadMessage(recipient, "friend me");

  const requesterSocket = connect(requester, { thread: false, friends: true });
  const recipientThread = connect(recipient, { thread: true, friends: true });
  await joinThread(recipientThread);

  const sent = await sendThreadRequest(requesterSocket, message);
  const cancel = await emitWithAck(requesterSocket, "cancel-friend-request", {
    friendshipId: sent.friendshipId.toString(),
  });
  assert.equal(cancel.ok, true);

  const closed = eventsNamed(recipientThread, THREAD_FRIEND_REQUEST_CLOSED);
  assert.equal(closed.length, 1);
  assert.equal(String(closed[0].payload.friendshipId), String(sent.friendshipId));
});

test("expiring a thread request closes the recipient popup", async () => {
  const recipient = await createUser("pexp-recip");
  const requester = await createUser("pexp-requ");
  const message = await createThreadMessage(recipient, "friend me");

  const requesterSocket = connect(requester, { thread: false, friends: true });
  const recipientThread = connect(recipient, { thread: true, friends: true });
  await joinThread(recipientThread);

  const sent = await sendThreadRequest(requesterSocket, message);
  await Friendship.updateOne(
    { _id: sent.friendshipId },
    { $set: { pendingExpiresAt: new Date(Date.now() - 1000) } }
  );

  await expirePendingFriendRequests();

  assert.equal(await Friendship.countDocuments({ _id: sent.friendshipId }), 0);
  const closed = eventsNamed(recipientThread, THREAD_FRIEND_REQUEST_CLOSED);
  assert.equal(closed.length, 1);
  assert.equal(String(closed[0].payload.friendshipId), String(sent.friendshipId));
});

test("a mutual request auto-accepts and closes any existing popup", async () => {
  const recipient = await createUser("pmut-recip");
  const requester = await createUser("pmut-requ");
  const message = await createThreadMessage(recipient, "friend me");
  const reverseMessage = await createThreadMessage(requester, "me too");

  const requesterSocket = connect(requester, { thread: false, friends: true });
  const recipientThread = connect(recipient, { thread: true, friends: true });
  await joinThread(recipientThread);

  const sent = await sendThreadRequest(requesterSocket, message);
  assert.equal(
    eventsNamed(recipientThread, THREAD_FRIEND_REQUEST_RECEIVED).length,
    1
  );

  const reverse = await sendThreadRequest(recipientThread, reverseMessage);
  assert.equal(reverse.ok, true);
  assert.equal(reverse.accepted, true);

  const friendship = await Friendship.findById(sent.friendshipId).lean();
  assert.equal(friendship.status, "accepted");
  const closed = eventsNamed(recipientThread, THREAD_FRIEND_REQUEST_CLOSED);
  assert.equal(closed.length, 1);
  assert.equal(String(closed[0].payload.friendshipId), String(sent.friendshipId));
});

test("opted-out recipients and blocked senders never emit a popup", async () => {
  const optedOut = await createUser("popt", {
    threadFriendRequestsOptOut: true,
  });
  const requester = await createUser("popt-requester");
  const optOutMessage = await createThreadMessage(optedOut, "friend me");

  const requesterSocket = connect(requester, { thread: false, friends: true });
  const optedOutThread = connect(optedOut, { thread: true, friends: true });
  await joinThread(optedOutThread);

  const optedOutAck = await sendThreadRequest(requesterSocket, optOutMessage);
  assert.equal(optedOutAck.ok, false);
  assert.equal(optedOutAck.code, "THREAD_REQUESTS_OPTED_OUT");
  assert.equal(
    eventsNamed(optedOutThread, THREAD_FRIEND_REQUEST_RECEIVED).length,
    0
  );

  const blockedRecipient = await createUser("pblk-recip");
  const blockedMessage = await createThreadMessage(blockedRecipient, "friend me");
  const blockedRecipientThread = connect(blockedRecipient, {
    thread: true,
    friends: true,
  });
  await joinThread(blockedRecipientThread);

  await ThreadFriendRequestDecline.create({
    sender: requester._id,
    recipient: blockedRecipient._id,
    pairKey: directionKey(requester, blockedRecipient),
    strikeCount: 2,
    declinedAt: new Date(),
    blockedUntil: new Date(Date.now() + 60 * 60 * 1000),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });

  const blockedAck = await sendThreadRequest(requesterSocket, blockedMessage);
  assert.equal(blockedAck.ok, false);
  assert.equal(blockedAck.code, "THREAD_REQUESTS_OPTED_OUT");
  assert.equal(
    eventsNamed(blockedRecipientThread, THREAD_FRIEND_REQUEST_RECEIVED).length,
    0
  );
});

test("pending request expiry keeps 1v1 at 10 minutes and normalizes thread to 72 hours", async () => {
  const alice = await createUser("expire-alice");
  const bob = await createUser("expire-bob");
  const carol = await createUser("expire-carol");

  const pair1 = [alice._id.toString(), bob._id.toString()].sort();
  const conversation = await Conversation.create({
    participants: [alice._id, bob._id],
    isActive: true,
  });
  const expired = await Friendship.create({
    userA: pair1[0],
    userB: pair1[1],
    pairKey: pair1.join("_"),
    status: "pending",
    requestedBy: alice._id,
    origin: "conversation",
    conversationId: conversation._id,
    pendingExpiresAt: new Date(Date.now() - 60 * 1000),
  });

  const pair2 = [alice._id.toString(), carol._id.toString()].sort();
  const legacyThread = await Friendship.create({
    userA: pair2[0],
    userB: pair2[1],
    pairKey: pair2.join("_"),
    status: "pending",
    requestedBy: alice._id,
    origin: "thread",
    pendingExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });
  // Pretend the request was created two hours ago with the old 10-minute TTL.
  await Friendship.collection.updateOne(
    { _id: legacyThread._id },
    { $set: { createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } }
  );

  const result = await expirePendingFriendRequests();
  assert.equal(result.deletedCount, 1);
  assert.equal(await Friendship.findById(expired._id), null);

  const normalized = await Friendship.findById(legacyThread._id).lean();
  assert.ok(normalized, "legacy thread request is not deleted");
  const expected = new Date(normalized.createdAt).getTime() + 72 * 60 * 60 * 1000;
  assert.equal(new Date(normalized.pendingExpiresAt).getTime(), expected);
});

test("thread-banned users cannot join or post; muted users can read but not post", async () => {
  const banned = await createUser("banned-user", { threadBanned: true });
  const muted = await createUser("muted-user", {
    threadMutedUntil: new Date(Date.now() + 60 * 60 * 1000),
  });

  const bannedSocket = connect(banned);
  const bannedJoin = await emitWithAck(bannedSocket, "join-thread", {});
  assert.equal(bannedJoin.ok, false);
  assert.equal(bannedJoin.code, "THREAD_BANNED");

  const bannedSend = await emitWithAck(bannedSocket, "send-thread-message", {
    content: "should not pass",
  });
  assert.equal(bannedSend.ok, false);
  assert.equal(bannedSend.code, "THREAD_BANNED");
  assert.equal(await ThreadMessage.countDocuments({ sender: banned._id }), 0);

  const mutedSocket = connect(muted);
  const mutedJoin = await emitWithAck(mutedSocket, "join-thread", {});
  assert.equal(mutedJoin.ok, true);
  assert.equal(mutedJoin.canRead, true);
  assert.equal(mutedJoin.canPost, false);

  const mutedSend = await emitWithAck(mutedSocket, "send-thread-message", {
    content: "still no",
  });
  assert.equal(mutedSend.ok, false);
  assert.equal(mutedSend.code, "THREAD_MUTED");
  assert.equal(await ThreadMessage.countDocuments({ sender: muted._id }), 0);
});

test("friend request from a thread message snapshots nickname/avatar without a conversation", async () => {
  const sender = await createUser("req-sender");
  const requester = await createUser("req-requester");

  const message = await createThreadMessage(sender, "nice take");
  const socket = connect(requester, { thread: false, friends: true });

  const ack = await emitWithAck(socket, "send-friend-request-from-thread", {
    messageId: message._id.toString(),
  });

  assert.equal(ack.ok, true);

  const friendship = await Friendship.findOne({ requestedBy: requester._id }).lean();
  assert.ok(friendship);
  assert.equal(friendship.status, "pending");
  assert.equal(friendship.origin, "thread");
  assert.equal(friendship.conversationId, undefined);
  assert.equal(friendship.threadMessageId.toString(), message._id.toString());
  assert.equal(friendship.threadNickname, message.nickname);
  assert.equal(friendship.threadAvatarSeed, message.avatarSeed);
  assert.equal(friendship.threadHandle, null, "no new handle is written");
  assert.equal(friendship.threadPreview, "nice take");

  const ttl = friendship.pendingExpiresAt.getTime() - Date.now();
  assert.ok(
    ttl > 71 * 60 * 60 * 1000 && ttl <= 72 * 60 * 60 * 1000,
    "thread requests expire after 72 hours"
  );

  // Legacy read fallback still works for old documents that only have a handle.
  await Friendship.updateOne(
    { _id: friendship._id },
    {
      $set: { threadHandle: "Legacy Handle" },
      $unset: { threadNickname: "" },
    }
  );
  const legacy = await Friendship.findById(friendship._id).lean();
  assert.equal(legacy.threadNickname, undefined);
  assert.equal(legacy.threadHandle, "Legacy Handle");

  // Duplicate request is reported as "already sent" (the client treats it as success).
  const duplicate = await emitWithAck(socket, "send-friend-request-from-thread", {
    messageId: message._id.toString(),
  });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, "REQUEST_ALREADY_SENT");
  assert.equal(
    String(duplicate.friendshipId),
    String(friendship._id),
    "a duplicate request returns the existing id so the card can offer Cancel"
  );
});

test("thread friend requests respect opt-out, pending cap, and DB-backed daily cap", async () => {
  const requester = await createUser("cap-requester");
  const socket = connect(requester, { thread: false, friends: true });

  const optedOut = await createUser("cap-opted-out", {
    threadFriendRequestsOptOut: true,
  });
  const optedOutMessage = await createThreadMessage(optedOut, "nope");

  const optedOutAck = await emitWithAck(
    socket,
    "send-friend-request-from-thread",
    { messageId: optedOutMessage._id.toString() }
  );
  assert.equal(optedOutAck.ok, false);
  assert.equal(optedOutAck.code, "THREAD_REQUESTS_OPTED_OUT");

  // Five successful requests fill the pending cap.
  for (let i = 0; i < 5; i += 1) {
    const sender = await createUser(`cap-sender-${i}`);
    const message = await createThreadMessage(sender, `message ${i}`);
    const ack = await emitWithAck(socket, "send-friend-request-from-thread", {
      messageId: message._id.toString(),
    });
    assert.equal(ack.ok, true, `request ${i} succeeds`);
  }

  const extraSender = await createUser("cap-extra");
  const extraMessage = await createThreadMessage(extraSender, "extra");
  const pendingCap = await emitWithAck(socket, "send-friend-request-from-thread", {
    messageId: extraMessage._id.toString(),
  });
  assert.equal(pendingCap.ok, false);
  assert.equal(pendingCap.code, "THREAD_PENDING_LIMIT");

  // Clearing pending requests and leaving five older requests from today
  // exposes the daily outgoing cap. It is counted from Friendship rows, so it
  // also survives the in-memory reset below (which models a server restart).
  await Friendship.deleteMany({ requestedBy: requester._id });
  for (let i = 0; i < 5; i += 1) {
    const other = await createUser(`history-friend-${i}`);
    const pair = [requester._id.toString(), other._id.toString()].sort();
    await Friendship.create({
      userA: pair[0],
      userB: pair[1],
      pairKey: pair.join("_"),
      status: "accepted",
      requestedBy: requester._id,
      origin: "thread",
    });
  }

  const dailyCap = await emitWithAck(socket, "send-friend-request-from-thread", {
    messageId: extraMessage._id.toString(),
  });
  assert.equal(dailyCap.ok, false);
  assert.equal(dailyCap.code, "RATE_LIMITED");

  resetThreadRateLimits();
  const afterRestart = await emitWithAck(
    socket,
    "send-friend-request-from-thread",
    { messageId: extraMessage._id.toString() }
  );
  assert.equal(afterRestart.ok, false);
  assert.equal(afterRestart.code, "RATE_LIMITED");
});

test("a mutual thread friend request auto-accepts, and an expired message still works", async () => {
  const alice = await createUser("mutual-alice");
  const bob = await createUser("mutual-bob");

  // Alice already has a pending thread-origin request to Bob.
  await Friendship.create({
    userA: [alice._id.toString(), bob._id.toString()].sort()[0],
    userB: [alice._id.toString(), bob._id.toString()].sort()[1],
    pairKey: [alice._id.toString(), bob._id.toString()].sort().join("_"),
    status: "pending",
    requestedBy: alice._id,
    origin: "thread",
    threadHandle: "Alice Handle",
    threadPreview: "earlier message",
    pendingExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });

  const aliceMessage = await createThreadMessage(alice, "mutual?", {
    createdAt: new Date(Date.now() - 96 * 60 * 60 * 1000),
  });

  const bobSocket = connect(bob, { thread: false, friends: true });
  const ack = await emitWithAck(bobSocket, "send-friend-request-from-thread", {
    messageId: aliceMessage._id.toString(),
  });

  assert.equal(ack.ok, true);
  assert.equal(ack.accepted, true);

  const friendship = await Friendship.findOne({
    pairKey: [alice._id.toString(), bob._id.toString()].sort().join("_"),
  }).lean();
  assert.equal(friendship.status, "accepted");
});

test("slow mode rejects a second message inside the 10 second interval", async () => {
  const alice = await createUser("slow-alice");
  await setThreadSettings({ slowMode: true });

  const socket = connect(alice);
  const join = await emitWithAck(socket, "join-thread", {});
  assert.equal(join.ok, true);
  assert.equal(join.slowMode, true);

  const first = await emitWithAck(socket, "send-thread-message", {
    content: "first",
  });
  assert.equal(first.ok, true);

  const second = await emitWithAck(socket, "send-thread-message", {
    content: "too soon",
  });
  assert.equal(second.ok, false);
  assert.equal(second.code, "THREAD_RATE_LIMITED");

  assert.equal(await ThreadMessage.countDocuments({ sender: alice._id }), 1);
});

test("admin-only setting defaults off, persists, and audits changes", async () => {
  const admin = await createUser("mode-admin", { isAdmin: true });

  const initial = await getThreadSettings();
  assert.equal(initial.adminOnly, false);

  const saved = await setThreadSettings({
    adminOnly: true,
    updatedBy: admin._id,
    updatedByName: admin.nickname,
  });
  assert.equal(saved.adminOnly, true);
  assert.equal(saved.slowMode, false);
  assert.equal(saved.updatedByName, admin.nickname);
  assert.ok(saved.updatedAt);

  const stored = await ThreadSettings.findOne({ key: "global" }).lean();
  assert.equal(stored.adminOnly, true);
  assert.equal(stored.updatedByName, admin.nickname);

  // A legacy singleton document without the new field still reads as off.
  await ThreadSettings.collection.updateOne(
    { key: "global" },
    { $unset: { adminOnly: "" } }
  );
  const legacy = await getThreadSettings();
  assert.equal(legacy.adminOnly, false);
});

test("admin settings endpoint validates, audits, and broadcasts admin-only state", async () => {
  const admin = await createUser("settings-admin", { isAdmin: true });
  const viewer = await createUser("settings-viewer");
  const viewerSocket = connect(viewer);
  await joinThread(viewerSocket);

  const response = createMockResponse();
  await handleUpdateThreadSettings(
    {
      body: { adminOnly: true },
      user: { userId: admin._id.toString() },
    },
    response.res,
    (err) => {
      throw err;
    }
  );

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.adminOnly, true);
  assert.equal(response.body.slowMode, false);
  assert.equal(response.body.updatedByName, admin.nickname);
  assert.ok(response.body.updatedAt);

  const broadcast = eventsNamed(viewerSocket, "thread-settings-updated").at(-1);
  assert.ok(broadcast, "the live switch is broadcast to the thread room");
  assert.equal(broadcast.payload.adminOnly, true);
  assert.equal(broadcast.payload.slowMode, false);

  const getResponse = createMockResponse();
  await handleGetThreadSettings({}, getResponse.res, (err) => {
    throw err;
  });
  assert.equal(getResponse.body.adminOnly, true);
  assert.equal(getResponse.body.updatedByName, admin.nickname);

  const invalid = createMockResponse();
  await handleUpdateThreadSettings(
    {
      body: { adminOnly: "yes" },
      user: { userId: admin._id.toString() },
    },
    invalid.res,
    (err) => {
      throw err;
    }
  );
  assert.equal(invalid.statusCode, 400);

  // A slow-mode-only update keeps the admin-only flag and still audits.
  const slowOnly = createMockResponse();
  await handleUpdateThreadSettings(
    {
      body: { slowMode: true },
      user: { userId: admin._id.toString() },
    },
    slowOnly.res,
    (err) => {
      throw err;
    }
  );
  assert.equal(slowOnly.body.slowMode, true);
  assert.equal(slowOnly.body.adminOnly, true);
  assert.equal(slowOnly.body.updatedByName, admin.nickname);
});

test("thread settings broadcast reaches admins outside the thread room once and skips non-admins", async () => {
  const admin = await createUser("dash-admin", { isAdmin: true });
  const roomAdmin = await createUser("room-admin", { isAdmin: true });
  const member = await createUser("dash-member");
  const roomMember = await createUser("room-member");

  const adminSocket = connect(admin);
  const roomAdminSocket = connect(roomAdmin);
  const memberSocket = connect(member);
  const roomMemberSocket = connect(roomMember);
  await joinThread(roomAdminSocket);
  await joinThread(roomMemberSocket);

  const response = createMockResponse();
  await handleUpdateThreadSettings(
    {
      body: { adminOnly: true },
      user: { userId: admin._id.toString() },
    },
    response.res,
    (err) => {
      throw err;
    }
  );
  assert.equal(response.statusCode, 200);

  const expectedPayload = {
    slowMode: false,
    adminOnly: true,
    autoHideEnabled: true,
    slowModeSeconds: 10,
  };

  const adminEvents = eventsNamed(adminSocket, "thread-settings-updated");
  assert.equal(adminEvents.length, 1, "admin outside the room gets one event");
  assert.deepEqual(adminEvents[0].payload, expectedPayload);
  assert.ok(
    !JSON.stringify(adminEvents[0].payload).includes(admin._id.toString()),
    "no user id is included in the settings payload"
  );

  assert.equal(
    eventsNamed(memberSocket, "thread-settings-updated").length,
    0,
    "non-admin outside the room is not notified"
  );

  assert.equal(
    eventsNamed(roomMemberSocket, "thread-settings-updated").length,
    1,
    "thread-room member still gets the event"
  );
  assert.equal(
    eventsNamed(roomAdminSocket, "thread-settings-updated").length,
    1,
    "admin in the thread room is not notified twice"
  );
});

test("admin-only mode blocks non-admin text, GIF and replies but keeps read actions", async () => {
  const admin = await createUser("lock-admin", { isAdmin: true });
  const member = await createUser("lock-member");

  const oldMemberMessage = await createThreadMessage(member, "before the lock");
  const adminMessage = await createThreadMessage(admin, "admin original");
  await setThreadSettings({ adminOnly: true });

  const memberSocket = connect(member);
  const adminSocket = connect(admin);

  const join = await joinThread(memberSocket);
  assert.equal(join.ok, true);
  assert.equal(join.adminOnly, true);
  assert.equal(join.canPost, true, "mute/ban access is unchanged");

  const history = await emitWithAck(memberSocket, "get-thread-history", {});
  assert.equal(history.ok, true);
  assert.equal(history.adminOnly, true);
  assert.equal(
    history.messages.some(
      (message) => String(message._id) === String(adminMessage._id)
    ),
    true,
    "reading stays allowed while admin-only mode is on"
  );

  const text = await emitWithAck(memberSocket, "send-thread-message", {
    content: "let me in",
  });
  assert.equal(text.ok, false);
  assert.equal(text.code, "THREAD_ADMIN_ONLY");

  const gif = await emitWithAck(memberSocket, "send-thread-message", {
    type: "gif",
    gif: {
      url: "https://static.klipy.com/path/locked.gif",
      previewUrl: "https://static.klipy.com/path/locked-preview.jpg",
      width: 320,
      height: 200,
    },
  });
  assert.equal(gif.ok, false);
  assert.equal(gif.code, "THREAD_ADMIN_ONLY");

  const reply = await emitWithAck(memberSocket, "send-thread-message", {
    content: "replying while locked",
    replyTo: { messageId: adminMessage._id.toString() },
  });
  assert.equal(reply.ok, false);
  assert.equal(reply.code, "THREAD_ADMIN_ONLY");

  assert.equal(
    await ThreadMessage.countDocuments({ sender: member._id }),
    1,
    "no blocked text, GIF or reply is stored"
  );

  // Reactions and unsending an earlier own message stay available.
  const reaction = await emitWithAck(memberSocket, "react-thread-message", {
    messageId: adminMessage._id.toString(),
    emoji: "👍",
  });
  assert.equal(reaction.ok, true);

  const unsend = await emitWithAck(memberSocket, "unsend-thread-message", {
    messageId: oldMemberMessage._id.toString(),
  });
  assert.equal(unsend.ok, true);

  // Admins keep posting normally and the row is flagged for the badge.
  const posted = await emitWithAck(adminSocket, "send-thread-message", {
    content: "lockdown notice",
  });
  assert.equal(posted.ok, true);

  const stored = await ThreadMessage.findById(posted.messageId).lean();
  assert.equal(stored.postedInAdminOnly, true);

  const memberView = eventsNamed(memberSocket, "thread-message")
    .map((entry) => entry.payload)
    .find((message) => String(message._id) === String(posted.messageId));
  assert.ok(memberView);
  assert.equal(memberView.postedInAdminOnly, true);

  // Admins are exempt from slow mode only while admin-only posting is on.
  await setThreadSettings({ slowMode: true, adminOnly: true });
  const secondAdminPost = await emitWithAck(adminSocket, "send-thread-message", {
    content: "second notice",
  });
  assert.equal(secondAdminPost.ok, true);
});

test("1v1 cleanup never touches thread messages", async () => {
  const alice = await createUser("isolation-alice");
  const bob = await createUser("isolation-bob");

  const threadMessage = await createThreadMessage(alice, "thread stays");
  const conversation = await Conversation.create({
    participants: [alice._id, bob._id],
    isActive: false,
  });
  await Message.create({
    sender: alice._id,
    conversation: conversation._id,
    content: encryptMessage("direct message"),
  });

  const result = await deleteConversationMessages(conversation._id);
  assert.equal(result.deletedCount, 1, "only the 1v1 message is deleted");
  assert.equal(await Message.countDocuments({ conversation: conversation._id }), 0);
  assert.ok(
    await ThreadMessage.findById(threadMessage._id),
    "the thread message survives 1v1 cleanup"
  );

  const page = await getThreadHistory({ viewerId: bob._id });
  assert.equal(
    page.messages.some((m) => String(m._id) === String(threadMessage._id)),
    true,
    "the thread message is still visible in thread history"
  );
});

test("three distinct reports auto-hide a message and strip it for regular users", async () => {
  const admin = await createUser("auto-admin", { isAdmin: true });
  const author = await createUser("auto-author");
  const reporterOne = await createUser("auto-r1");
  const reporterTwo = await createUser("auto-r2");
  const reporterThree = await createUser("auto-r3");
  const viewer = await createUser("auto-viewer");

  const gif = {
    url: "https://static.klipy.com/ii/auto-secret/14/af/auto-secret.gif",
    previewUrl:
      "https://static.klipy.com/ii/auto-secret/14/af/auto-secret-preview.jpg",
    animatedUrl:
      "https://static.klipy.com/ii/auto-secret/14/af/auto-secret.mp4",
    animatedPreviewUrl:
      "https://static.klipy.com/ii/auto-secret/14/af/auto-secret-preview.webp",
    width: 320,
    height: 200,
    provider: "klipy",
  };
  const message = await createThreadMessage(author, "auto hidden secret", {
    type: "gif",
    gif,
  });
  const reply = await createThreadMessage(viewer, "quoting the auto secret", {
    replyTo: {
      messageId: message._id,
      sender: author._id,
      content: message.content,
      type: "gif",
      nickname: author.nickname,
    },
  });
  await ThreadMessage.updateOne(
    { _id: message._id },
    { $set: { reactions: [{ user: viewer._id, emoji: "👍" }] } }
  );

  const adminSocket = connect(admin);
  const viewerSocket = connect(viewer);
  await joinThread(adminSocket);
  await joinThread(viewerSocket);

  // Two distinct accounts are below the threshold.
  assert.equal((await postThreadReport(reporterOne, message)).status, 201);
  assert.equal((await postThreadReport(reporterTwo, message)).status, 201);
  let stored = await ThreadMessage.findById(message._id).lean();
  assert.equal(stored.autoHidden, false);
  assert.equal(stored.autoHiddenAt, null);

  // A repeat report from the same account is an idempotent success and never
  // counts twice toward the distinct-reporter threshold.
  const duplicate = await postThreadReport(reporterOne, message);
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.reportedByMe, true);
  assert.equal(duplicate.body.alreadyReported, true);
  assert.equal(
    await Report.countDocuments({ threadMessageId: message._id }),
    2,
    "the duplicate created no extra report row"
  );
  stored = await ThreadMessage.findById(message._id).lean();
  assert.equal(stored.autoHidden, false);

  // The third distinct account crosses the threshold.
  assert.equal((await postThreadReport(reporterThree, message)).status, 201);
  stored = await ThreadMessage.findById(message._id).lean();
  assert.equal(stored.autoHidden, true);
  assert.ok(stored.autoHiddenAt, "the hold timestamp is recorded");
  assert.equal(stored.deletedByAdmin, false);

  // The report itself keeps the exact renditions users saw, including the
  // animated and poster URLs, not just the original GIF.
  const gifReport = await Report.findOne({
    threadMessageId: message._id,
  }).lean();
  assert.deepEqual(gifReport.gifUrls, [
    gif.url,
    gif.previewUrl,
    gif.animatedUrl,
    gif.animatedPreviewUrl,
  ]);
  assert.equal(gifReport.gifSnapshots.length, 1);
  assert.equal(gifReport.gifSnapshots[0].url, gif.url);
  assert.equal(gifReport.gifSnapshots[0].previewUrl, gif.previewUrl);
  assert.equal(gifReport.gifSnapshots[0].animatedUrl, gif.animatedUrl);
  assert.equal(
    gifReport.gifSnapshots[0].animatedPreviewUrl,
    gif.animatedPreviewUrl
  );
  assert.equal(gifReport.gifSnapshots[0].width, gif.width);
  assert.equal(gifReport.gifSnapshots[0].height, gif.height);

  // Regular viewers receive a content-free placeholder live.
  const viewerAuto = eventsNamed(viewerSocket, "thread-message-moderated").at(-1)
    ?.payload;
  assert.ok(viewerAuto, "the automatic hold is broadcast to the room");
  assert.equal(String(viewerAuto._id), String(message._id));
  assert.equal(viewerAuto.moderated, true);
  assert.equal(viewerAuto.autoHidden, true);
  assert.equal(viewerAuto.adminView, false);
  assert.equal(viewerAuto.content, null);
  assert.equal(viewerAuto.gif, null);
  assert.equal(viewerAuto.type, "text");
  assert.equal(viewerAuto.replyTo, null);
  assert.deepEqual(viewerAuto.reactions, []);
  assert.equal(
    Object.prototype.hasOwnProperty.call(viewerAuto, "autoHiddenReportCount"),
    false,
    "regular users never receive the reporter count"
  );
  assert.ok(!JSON.stringify(viewerAuto).includes("auto hidden secret"));
  assert.ok(!JSON.stringify(viewerAuto).includes(gif.url));
  assert.ok(!JSON.stringify(viewerAuto).includes(gif.animatedUrl));
  assert.ok(
    !JSON.stringify(viewerAuto).includes(gif.animatedPreviewUrl)
  );

  // Admins keep the evidence plus the distinct reporter count.
  const adminAuto = eventsNamed(adminSocket, "thread-message-moderated").at(-1)
    ?.payload;
  assert.ok(adminAuto);
  assert.equal(adminAuto.adminView, true);
  assert.equal(adminAuto.autoHidden, true);
  assert.equal(adminAuto.content, "auto hidden secret");
  assert.equal(adminAuto.gif.url, gif.url);
  assert.equal(adminAuto.gif.animatedUrl, gif.animatedUrl);
  assert.equal(adminAuto.autoHiddenReportCount, 3);
  assert.ok(adminAuto.autoHiddenAt);

  // The reply snapshot that quoted the hidden message no longer stores the text.
  const storedReply = await ThreadMessage.findById(reply._id).lean();
  assert.equal(storedReply.replyTo.content, null);
  assert.equal(storedReply.replyTo.type, "text");

  // History applies the same rule per viewer, including quoted replies.
  const viewerPage = await getThreadHistory({ viewerId: viewer._id });
  const viewerShaped = viewerPage.messages.find(
    (m) => String(m._id) === String(message._id)
  );
  assert.equal(viewerShaped.content, null);
  assert.equal(viewerShaped.gif, null);
  assert.equal(viewerShaped.moderated, true);
  assert.equal(viewerShaped.autoHidden, true);
  assert.deepEqual(viewerShaped.reactions, []);
  const viewerReply = viewerPage.messages.find(
    (m) => String(m._id) === String(reply._id)
  );
  assert.equal(viewerReply.replyTo.content, null);
  assert.equal(viewerReply.replyTo.removed, true);
  assert.ok(!JSON.stringify(viewerPage).includes("auto hidden secret"));
  assert.ok(!JSON.stringify(viewerPage).includes(gif.url));
  assert.ok(!JSON.stringify(viewerPage).includes(gif.animatedUrl));
  assert.ok(!JSON.stringify(viewerPage).includes(gif.animatedPreviewUrl));

  const adminPage = await getThreadHistory({
    viewerId: admin._id,
    viewerIsAdmin: true,
  });
  const adminShaped = adminPage.messages.find(
    (m) => String(m._id) === String(message._id)
  );
  assert.equal(adminShaped.content, "auto hidden secret");
  assert.equal(adminShaped.gif.url, gif.url);
  assert.equal(adminShaped.gif.animatedUrl, gif.animatedUrl);
  assert.equal(adminShaped.autoHidden, true);
  assert.equal(adminShaped.autoHiddenReportCount, 3);

  // Reactions and friend requests from a hidden message are refused.
  const reaction = await emitWithAck(viewerSocket, "react-thread-message", {
    messageId: message._id.toString(),
    emoji: "🔥",
  });
  assert.equal(reaction.ok, false);

  const reporterSocket = connect(reporterOne, { friends: true });
  const request = await emitWithAck(
    reporterSocket,
    "send-friend-request-from-thread",
    { messageId: message._id.toString() }
  );
  assert.equal(request.ok, false);
  assert.equal(request.code, "NOT_FOUND");

  // The moderation queue shows the hold and the distinct reporter count.
  const reportList = createMockResponse();
  await handleGetReports({ query: {} }, reportList.res, (err) => {
    throw err;
  });
  const threadCard = reportList.body.find(
    (r) => String(r.threadMessageId) === String(message._id)
  );
  assert.ok(threadCard);
  assert.equal(threadCard.threadAutoHidden, true);
  assert.equal(threadCard.threadReportCount, 3);
  assert.equal(threadCard.threadDeletedByAdmin, false);
});

test("thread history flags only the viewer's own report and keeps reporter data private", async () => {
  const author = await createUser("own-report-author");
  const viewer = await createUser("own-report-viewer");
  const other = await createUser("own-report-other");

  const base = Date.now() - 60 * 1000;
  const viewerReported = await createThreadMessage(author, "reported by viewer", {
    createdAt: new Date(base),
  });
  const otherReported = await createThreadMessage(author, "reported by other", {
    createdAt: new Date(base + 1000),
  });
  const unreported = await createThreadMessage(author, "not reported", {
    createdAt: new Date(base + 2000),
  });

  const viewerReport = await postThreadReport(viewer, viewerReported);
  assert.equal(viewerReport.status, 201);
  assert.equal(viewerReport.body.reportedByMe, true);
  assert.equal((await postThreadReport(other, otherReported)).status, 201);

  // One message per page proves the flag survives older-page loads.
  const newestPage = await getThreadHistory({
    viewerId: viewer._id,
    limit: 1,
  });
  assert.equal(newestPage.messages.length, 1);
  assert.equal(String(newestPage.messages[0]._id), String(unreported._id));
  assert.equal(newestPage.messages[0].reportedByMe, false);

  const middlePage = await getThreadHistory({
    viewerId: viewer._id,
    limit: 1,
    before: newestPage.nextBefore,
  });
  assert.equal(String(middlePage.messages[0]._id), String(otherReported._id));
  assert.equal(
    middlePage.messages[0].reportedByMe,
    false,
    "another account's report never marks the viewer"
  );

  const oldestPage = await getThreadHistory({
    viewerId: viewer._id,
    limit: 1,
    before: middlePage.nextBefore,
  });
  assert.equal(String(oldestPage.messages[0]._id), String(viewerReported._id));
  assert.equal(oldestPage.messages[0].reportedByMe, true);

  // A reconnect replays the same per-viewer state through the socket.
  const reconnectSocket = connect(viewer);
  const joined = await emitWithAck(reconnectSocket, "join-thread", {});
  assert.equal(joined.ok, true);
  const reconnected = await emitWithAck(
    reconnectSocket,
    "get-thread-history",
    {}
  );
  assert.equal(reconnected.ok, true);
  const again = (doc) =>
    reconnected.messages.find((m) => String(m._id) === String(doc._id));
  assert.equal(again(viewerReported).reportedByMe, true);
  assert.equal(again(otherReported).reportedByMe, false);
  assert.equal(again(unreported).reportedByMe, false);

  // Non-admins never receive reporter identities or report counts.
  const shaped = again(viewerReported);
  assert.equal(
    Object.prototype.hasOwnProperty.call(shaped, "autoHiddenReportCount"),
    false
  );
  assert.equal(Object.prototype.hasOwnProperty.call(shaped, "reporter"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(shaped, "reportCount"), false);
  const serialized = JSON.stringify(reconnected);
  for (const user of [viewer, other, author]) {
    assert.ok(
      !serialized.includes(user._id.toString()),
      "thread history exposes no account id"
    );
  }
});

test("thread history uses one batched report lookup per page", async () => {
  const author = await createUser("batch-author");
  const viewer = await createUser("batch-viewer");

  const messages = [];
  for (let index = 0; index < 4; index += 1) {
    messages.push(
      await createThreadMessage(author, `batch report ${index}`, {
        createdAt: new Date(Date.now() - 10 * 60 * 1000 + index * 1000),
      })
    );
  }

  assert.equal((await postThreadReport(viewer, messages[0])).status, 201);
  assert.equal((await postThreadReport(viewer, messages[2])).status, 201);

  const originalFind = Report.find;
  let findCalls = 0;
  Report.find = function countedFind(...args) {
    findCalls += 1;
    return originalFind.apply(this, args);
  };

  try {
    const page = await getThreadHistory({ viewerId: viewer._id });
    const byId = (doc) =>
      page.messages.find((m) => String(m._id) === String(doc._id));
    assert.equal(byId(messages[0]).reportedByMe, true);
    assert.equal(byId(messages[1]).reportedByMe, false);
    assert.equal(byId(messages[2]).reportedByMe, true);
    assert.equal(byId(messages[3]).reportedByMe, false);
  } finally {
    Report.find = originalFind;
  }

  assert.equal(findCalls, 1, "one batch lookup for the whole history page");
});

test("auto-hide respects settings, admin authors, moderator removals and dismissals", async () => {
  const admin = await createUser("guard-admin", { isAdmin: true });
  const author = await createUser("guard-author");
  const reporterOne = await createUser("guard-r1");
  const reporterTwo = await createUser("guard-r2");
  const reporterThree = await createUser("guard-r3");

  // Disabled: reports still reach moderators but the message stays visible.
  await setThreadSettings({ autoHideEnabled: false });
  const disabledMessage = await createThreadMessage(author, "reports only");
  for (const reporter of [reporterOne, reporterTwo, reporterThree]) {
    assert.equal((await postThreadReport(reporter, disabledMessage)).status, 201);
  }
  assert.equal(
    (await ThreadMessage.findById(disabledMessage._id).lean()).autoHidden,
    false
  );

  await setThreadSettings({ autoHideEnabled: true });

  // Admin-authored messages are never hidden automatically.
  const adminMessage = await createThreadMessage(admin, "admin notice");
  for (const reporter of [reporterOne, reporterTwo, reporterThree]) {
    assert.equal((await postThreadReport(reporter, adminMessage)).status, 201);
  }
  assert.equal(
    (await ThreadMessage.findById(adminMessage._id).lean()).autoHidden,
    false
  );

  // A moderator removal keeps its explicit removal state.
  const removedMessage = await createThreadMessage(author, "already removed");
  await ThreadMessage.updateOne(
    { _id: removedMessage._id },
    {
      $set: {
        deletedByAdmin: true,
        deletedByAdminAt: new Date(),
        deletedByAdminId: admin._id,
        deletedByAdminReason: "manual",
      },
    }
  );
  for (const reporter of [reporterOne, reporterTwo, reporterThree]) {
    assert.equal((await postThreadReport(reporter, removedMessage)).status, 201);
  }
  const stillRemoved = await ThreadMessage.findById(removedMessage._id).lean();
  assert.equal(stillRemoved.deletedByAdmin, true);
  assert.equal(stillRemoved.autoHidden, false);

  // A message a moderator restored is dismissed and never auto-hides again.
  const dismissedMessage = await createThreadMessage(author, "restored earlier");
  await ThreadMessage.updateOne(
    { _id: dismissedMessage._id },
    { $set: { autoHideDismissed: true } }
  );
  for (const reporter of [reporterOne, reporterTwo, reporterThree]) {
    assert.equal((await postThreadReport(reporter, dismissedMessage)).status, 201);
  }
  const dismissed = await ThreadMessage.findById(dismissedMessage._id).lean();
  assert.equal(dismissed.autoHidden, false);
  assert.equal(dismissed.autoHideDismissed, true);
});

test("restoring an auto-hidden message is idempotent and records the report action", async () => {
  const admin = await createUser("restore-admin", { isAdmin: true });
  const author = await createUser("restore-author");
  const reporterOne = await createUser("restore-r1");
  const reporterTwo = await createUser("restore-r2");
  const reporterThree = await createUser("restore-r3");
  const viewer = await createUser("restore-viewer");

  const message = await createThreadMessage(author, "restore me please");
  for (const reporter of [reporterOne, reporterTwo, reporterThree]) {
    assert.equal((await postThreadReport(reporter, message)).status, 201);
  }
  assert.equal(
    (await ThreadMessage.findById(message._id).lean()).autoHidden,
    true
  );

  const viewerSocket = connect(viewer);
  await joinThread(viewerSocket);

  // Regular users cannot restore a hold.
  const forbidden = await requestJson(
    ctx.baseUrl,
    `/admin/thread/messages/${message._id}/restore`,
    { method: "PATCH", headers: authHeaders(viewer), body: {} }
  );
  assert.equal(forbidden.status, 403);

  const restored = await requestJson(
    ctx.baseUrl,
    `/admin/thread/messages/${message._id}/restore`,
    {
      method: "PATCH",
      headers: authHeaders(admin),
      body: { reason: "no violation" },
    }
  );
  assert.equal(restored.status, 200);
  assert.equal(restored.body.restored, true);

  const stored = await ThreadMessage.findById(message._id).lean();
  assert.equal(stored.autoHidden, false);
  assert.equal(stored.autoHideDismissed, true);

  // The restored original is broadcast to the room.
  const restoredBroadcast = eventsNamed(
    viewerSocket,
    "thread-message-restored"
  ).at(-1)?.payload;
  assert.ok(restoredBroadcast);
  assert.equal(restoredBroadcast.content, "restore me please");
  assert.equal(restoredBroadcast.moderated, false);
  assert.equal(restoredBroadcast.adminView, false);

  // Each pending report records the dismissal without marking the message
  // removed, and the moderator/reason are preserved.
  const reports = await Report.find({ threadMessageId: message._id }).lean();
  assert.equal(reports.length, 3);
  for (const report of reports) {
    assert.equal(report.actionTaken, "thread_auto_hide_dismissed");
    assert.equal(report.actionTakenBy.toString(), admin._id.toString());
    assert.equal(report.actionTakenReason, "no violation");
    assert.ok(report.actionTakenAt);
  }

  // Restoring again is a no-op success and does not rebroadcast.
  const restoredEventsBefore = eventsNamed(
    viewerSocket,
    "thread-message-restored"
  ).length;
  const again = await requestJson(
    ctx.baseUrl,
    `/admin/thread/messages/${message._id}/restore`,
    { method: "PATCH", headers: authHeaders(admin), body: {} }
  );
  assert.equal(again.status, 200);
  assert.equal(again.body.alreadyRestored, true);
  assert.equal(
    eventsNamed(viewerSocket, "thread-message-restored").length,
    restoredEventsBefore
  );

  // New reports after a dismissal cannot hide the message again.
  const freshReporterOne = await createUser("restore-f1");
  const freshReporterTwo = await createUser("restore-f2");
  const freshReporterThree = await createUser("restore-f3");
  for (const reporter of [
    freshReporterOne,
    freshReporterTwo,
    freshReporterThree,
  ]) {
    assert.equal((await postThreadReport(reporter, message)).status, 201);
  }
  assert.equal(
    (await ThreadMessage.findById(message._id).lean()).autoHidden,
    false
  );

  // A moderator-removed message cannot be restored through this endpoint.
  const removed = await requestJson(
    ctx.baseUrl,
    `/admin/thread/messages/${message._id}/delete`,
    {
      method: "PATCH",
      headers: authHeaders(admin),
      body: { reason: "final removal" },
    }
  );
  assert.equal(removed.status, 200);
  const cannotRestore = await requestJson(
    ctx.baseUrl,
    `/admin/thread/messages/${message._id}/restore`,
    { method: "PATCH", headers: authHeaders(admin), body: {} }
  );
  assert.equal(cannotRestore.status, 400);
});

test("bulk removal skips removed/unsent rows, scrubs quotes and broadcasts once", async () => {
  const admin = await createUser("bulk-admin", { isAdmin: true });
  const target = await createUser("bulk-target");
  const other = await createUser("bulk-other");
  const hour = 60 * 60 * 1000;
  const now = Date.now();

  const bulkGif = {
    url: "https://static.klipy.com/ii/bulk/14/af/bulk.gif",
    previewUrl: "https://static.klipy.com/ii/bulk/14/af/bulk-preview.jpg",
    animatedUrl: "https://static.klipy.com/ii/bulk/14/af/bulk.mp4",
    animatedPreviewUrl:
      "https://static.klipy.com/ii/bulk/14/af/bulk-preview.webp",
    width: 320,
    height: 200,
    provider: "klipy",
  };
  const recentOne = await createThreadMessage(target, "recent one", {
    type: "gif",
    gif: bulkGif,
  });
  const recentTwo = await createThreadMessage(target, "recent two", {
    createdAt: new Date(now - 2 * hour),
  });
  const older = await createThreadMessage(target, "outside window", {
    createdAt: new Date(now - 30 * hour),
  });
  const alreadyRemoved = await createThreadMessage(target, "already removed");
  await ThreadMessage.updateOne(
    { _id: alreadyRemoved._id },
    {
      $set: {
        deletedByAdmin: true,
        deletedByAdminAt: new Date(now - hour),
        deletedByAdminId: admin._id,
        deletedByAdminReason: "earlier removal",
      },
    }
  );
  const unsent = await createThreadMessage(target, "user unsent");
  await ThreadMessage.updateOne(
    { _id: unsent._id },
    { $set: { deletedByUser: true } }
  );
  const untouched = await createThreadMessage(other, "other user message");

  const reply = await createThreadMessage(other, "quoting target", {
    replyTo: {
      messageId: recentTwo._id,
      sender: target._id,
      content: recentTwo.content,
      type: "text",
      nickname: target.nickname,
    },
  });

  const report = await Report.create({
    reporter: other._id,
    reported: target._id,
    threadMessageId: recentTwo._id,
    reason: "spam",
  });

  const adminSocket = connect(admin);
  const viewerSocket = connect(other);
  await joinThread(adminSocket);
  await joinThread(viewerSocket);

  // Only admins can invoke bulk removal.
  const forbidden = await requestJson(
    ctx.baseUrl,
    `/admin/users/${target._id}/thread-messages/remove`,
    {
      method: "POST",
      headers: authHeaders(other),
      body: { window: "24h", dryRun: true },
    }
  );
  assert.equal(forbidden.status, 403);

  const invalid = await requestJson(
    ctx.baseUrl,
    `/admin/users/${target._id}/thread-messages/remove`,
    {
      method: "POST",
      headers: authHeaders(admin),
      body: { window: "yesterday", dryRun: true },
    }
  );
  assert.equal(invalid.status, 400);

  // Dry run counts the two recent messages and removes nothing.
  const dry = await requestJson(
    ctx.baseUrl,
    `/admin/users/${target._id}/thread-messages/remove`,
    {
      method: "POST",
      headers: authHeaders(admin),
      body: { window: "24h", dryRun: true },
    }
  );
  assert.equal(dry.status, 200);
  assert.equal(dry.body.matchedCount, 2);
  assert.equal(dry.body.removeCount, 2);
  assert.equal(dry.body.removedCount, 0);
  assert.equal(
    (await ThreadMessage.findById(recentOne._id).lean()).deletedByAdmin,
    false
  );

  const removal = await requestJson(
    ctx.baseUrl,
    `/admin/users/${target._id}/thread-messages/remove`,
    {
      method: "POST",
      headers: authHeaders(admin),
      body: { window: "24h", reason: "abuse cleanup" },
    }
  );
  assert.equal(removal.status, 200);
  assert.equal(removal.body.matchedCount, 2);
  assert.equal(removal.body.removedCount, 2);

  for (const id of [recentOne._id, recentTwo._id]) {
    const stored = await ThreadMessage.findById(id).lean();
    assert.equal(stored.deletedByAdmin, true);
    assert.equal(stored.deletedByAdminReason, "abuse cleanup");
    assert.equal(stored.deletedByAdminId.toString(), admin._id.toString());
  }
  assert.equal(
    (await ThreadMessage.findById(older._id).lean()).deletedByAdmin,
    false,
    "messages outside the window stay visible"
  );
  assert.equal(
    (await ThreadMessage.findById(untouched._id).lean()).deletedByAdmin,
    false,
    "another user's messages are untouched"
  );
  const removedRow = await ThreadMessage.findById(alreadyRemoved._id).lean();
  assert.equal(removedRow.deletedByAdminReason, "earlier removal");
  const unsentRow = await ThreadMessage.findById(unsent._id).lean();
  assert.equal(unsentRow.deletedByUser, true);
  assert.equal(unsentRow.deletedByAdmin, false);

  // Quoted copies of the removed messages are scrubbed in bulk.
  const replyRow = await ThreadMessage.findById(reply._id).lean();
  assert.equal(replyRow.replyTo.content, null);
  assert.equal(replyRow.replyTo.type, "text");
  assert.equal(replyRow.deletedByAdmin, false);

  // The pending report records the batch action.
  const updatedReport = await Report.findById(report._id).lean();
  assert.equal(updatedReport.actionTaken, "thread_message_removed");
  assert.equal(updatedReport.actionTakenReason, "abuse cleanup");

  // ONE batched event carries both removed messages, shaped per recipient.
  const viewerBatch = eventsNamed(viewerSocket, "thread-messages-moderated");
  assert.equal(viewerBatch.length, 1);
  assert.equal(viewerBatch[0].payload.messages.length, 2);
  for (const shaped of viewerBatch[0].payload.messages) {
    assert.equal(shaped.moderated, true);
    assert.equal(shaped.adminView, false);
    assert.equal(shaped.content, null);
    assert.equal(shaped.gif, null);
  }
  assert.ok(!JSON.stringify(viewerBatch[0].payload).includes("recent one"));
  assert.ok(!JSON.stringify(viewerBatch[0].payload).includes("recent two"));
  assert.ok(!JSON.stringify(viewerBatch[0].payload).includes(bulkGif.url));
  assert.ok(
    !JSON.stringify(viewerBatch[0].payload).includes(bulkGif.animatedUrl)
  );
  assert.ok(
    !JSON.stringify(viewerBatch[0].payload).includes(bulkGif.animatedPreviewUrl)
  );

  const adminBatch = eventsNamed(adminSocket, "thread-messages-moderated");
  assert.equal(adminBatch.length, 1);
  const adminBodies = adminBatch[0].payload.messages
    .map((shaped) => shaped.content)
    .sort();
  assert.deepEqual(adminBodies, ["recent one", "recent two"]);
  const adminGifMessage = adminBatch[0].payload.messages.find(
    (shaped) => shaped.type === "gif"
  );
  assert.ok(adminGifMessage, "admins keep the removed GIF evidence");
  assert.equal(adminGifMessage.gif.url, bulkGif.url);
  assert.equal(adminGifMessage.gif.animatedUrl, bulkGif.animatedUrl);
  assert.equal(
    adminGifMessage.gif.animatedPreviewUrl,
    bulkGif.animatedPreviewUrl
  );

  // Admins' own messages are never bulk-removed.
  const adminProtected = await requestJson(
    ctx.baseUrl,
    `/admin/users/${admin._id}/thread-messages/remove`,
    {
      method: "POST",
      headers: authHeaders(admin),
      body: { window: "all" },
    }
  );
  assert.equal(adminProtected.status, 403);
});

test("bulk removal caps a very large batch at the documented limit", async () => {
  const admin = await createUser("cap-admin", { isAdmin: true });
  const target = await createUser("cap-target");

  const rows = Array.from({ length: THREAD_BULK_REMOVE_CAP + 2 }, () => ({
    sender: target._id,
    nickname: target.nickname,
    avatarSeed: target.avatarSeed,
    avatarOptions: {},
    content: encryptMessage("bulk row"),
    type: "text",
  }));
  await ThreadMessage.insertMany(rows, { ordered: false });

  const dry = await requestJson(
    ctx.baseUrl,
    `/admin/users/${target._id}/thread-messages/remove`,
    {
      method: "POST",
      headers: authHeaders(admin),
      body: { window: "all", dryRun: true },
    }
  );
  assert.equal(dry.status, 200);
  assert.equal(dry.body.matchedCount, THREAD_BULK_REMOVE_CAP + 2);
  assert.equal(dry.body.removeCount, THREAD_BULK_REMOVE_CAP);
  assert.equal(dry.body.cap, THREAD_BULK_REMOVE_CAP);
  assert.equal(dry.body.capped, true);
});

test("a ban is preserved even when the optional bulk removal fails", async () => {
  const admin = await createUser("banfail-admin", { isAdmin: true });
  const target = await createUser("banfail-target");
  const message = await createThreadMessage(target, "still here");

  const response = await requestJson(
    ctx.baseUrl,
    `/admin/users/${target._id}/ban`,
    {
      method: "PATCH",
      headers: authHeaders(admin),
      body: {
        duration: "1d",
        reason: "abuse",
        removeRecentMessages: true,
        removalWindow: "not-a-window",
      },
    }
  );
  assert.equal(response.status, 200);
  assert.equal(response.body.isBanned, true);
  assert.ok(response.body.removal);
  assert.equal(response.body.removal.ok, false);
  assert.equal(response.body.removal.error.includes("window"), true);

  const bannedUser = await User.findById(target._id).lean();
  assert.equal(bannedUser.isBanned, true);
  assert.equal(
    (await ThreadMessage.findById(message._id).lean()).deletedByAdmin,
    false,
    "a failed cleanup never removes or resurrects messages"
  );
});

test("thread reports are rate limited per account", async () => {
  const author = await createUser("rl-author");
  const reporter = await createUser("rl-reporter");

  const messages = [];
  for (let i = 0; i < 21; i += 1) {
    messages.push(await createThreadMessage(author, `report target ${i}`));
  }

  for (let i = 0; i < 20; i += 1) {
    const response = await postThreadReport(reporter, messages[i]);
    assert.equal(response.status, 201, `report ${i + 1} is accepted`);
  }

  const limited = await postThreadReport(reporter, messages[20]);
  assert.equal(limited.status, 429);
  assert.equal(
    await Report.countDocuments({ reporter: reporter._id }),
    20,
    "the limited request is never stored"
  );
});
