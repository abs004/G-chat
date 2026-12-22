import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { startTestServer } from "./helpers/harness.js";

let ctx;
let ThreadMessage;
let ThreadSettings;
let User;
let registerThreadHandlers;
let resetThreadRateLimits;
let handleThreadSocketDisconnect;
let registerIo;
let unreadService;
let encryptMessage;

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
  User = ctx.User;
  ({
    default: registerThreadHandlers,
    resetThreadRateLimits,
    handleThreadSocketDisconnect,
  } = await import("../src/sockets/threadHandler.js"));
  ({ registerIo } = await import("../src/sockets/socketRegistry.js"));
  unreadService = await import("../src/services/threadUnreadService.js");
  ({ encryptMessage } = await import("../src/utils/crypto.js"));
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
    User.deleteMany({}),
  ]);
  resetThreadRateLimits();
  unreadService.resetThreadUnreadLiveState();
});

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

const createUser = async (label, overrides = {}) => {
  seq += 1;
  const nickname = `${label}${seq}`.slice(0, 20);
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

const createMessage = async (
  sender,
  {
    content = "thread unread secret",
    createdAt = null,
    deletedByUser = false,
    deletedByAdmin = false,
    autoHidden = false,
  } = {}
) => {
  const doc = await ThreadMessage.create({
    sender: sender._id,
    nickname: sender.nickname,
    avatarSeed: sender.avatarSeed || "test-seed",
    avatarOptions: {},
    content: encryptMessage(content),
    type: "text",
    ...(deletedByUser ? { deletedByUser: true } : {}),
    ...(deletedByAdmin ? { deletedByAdmin: true } : {}),
    ...(autoHidden ? { autoHidden: true } : {}),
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

const connect = (user) => {
  socketSeq += 1;
  const socket = {
    id: `unread-socket-${socketSeq}`,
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
  registerThreadHandlers(socket, io);
  return socket;
};

const emitWithAck = (socket, event, payload) =>
  new Promise((resolve) => socket.trigger(event, payload, resolve));

const eventsNamed = (socket, event) =>
  socket.emitted.filter((entry) => entry.event === event);

const reloadUser = (user) => User.findById(user._id).select("threadLastReadAt threadBanned").lean();

test("new and legacy users are caught up on first unread check and marker is initialized", async () => {
  const sender = await createUser("new-sender");
  const viewer = await createUser("new-viewer");
  await createMessage(sender, { content: "before first check" });

  const legacy = await createUser("legacy-viewer");
  await User.collection.updateOne(
    { _id: legacy._id },
    { $unset: { threadLastReadAt: "" } }
  );

  const checkedAt = new Date();
  assert.equal(await unreadService.getThreadUnread(viewer._id, { now: checkedAt }), false);
  const storedViewer = await reloadUser(viewer);
  assert.equal(storedViewer.threadLastReadAt.getTime(), checkedAt.getTime());

  assert.equal(await unreadService.getThreadUnread(legacy._id, { now: checkedAt }), false);
  const storedLegacy = await reloadUser(legacy);
  assert.equal(storedLegacy.threadLastReadAt.getTime(), checkedAt.getTime());
});

test("unread only counts another user's visible message inside the 72-hour window", async () => {
  const sender = await createUser("unread-sender");
  const viewer = await createUser("unread-viewer");
  const marker = new Date(Date.now() - 60 * 1000);
  await User.updateOne({ _id: viewer._id }, { $set: { threadLastReadAt: marker } });

  const visible = await createMessage(sender, { content: "fresh message" });
  assert.ok(visible.createdAt.getTime() > marker.getTime());
  assert.equal(await unreadService.getThreadUnread(viewer._id), true);

  // Own messages never make the author unread.
  await ThreadMessage.deleteMany({});
  await createMessage(viewer, { content: "my own message" });
  assert.equal(await unreadService.getThreadUnread(viewer._id), false);

  // Deleted, moderator-removed and auto-hidden rows are ignored.
  await ThreadMessage.deleteMany({});
  await Promise.all([
    createMessage(sender, { content: "unsent", deletedByUser: true }),
    createMessage(sender, { content: "removed", deletedByAdmin: true }),
    createMessage(sender, { content: "held", autoHidden: true }),
  ]);
  assert.equal(await unreadService.getThreadUnread(viewer._id), false);

  // An old message after the marker but outside the 72-hour window is ignored.
  await ThreadMessage.deleteMany({});
  const now = new Date();
  await User.updateOne(
    { _id: viewer._id },
    { $set: { threadLastReadAt: new Date(now.getTime() - 100 * 60 * 60 * 1000) } }
  );
  await createMessage(sender, {
    content: "expired",
    createdAt: new Date(now.getTime() - 73 * 60 * 60 * 1000),
  });
  assert.equal(await unreadService.getThreadUnread(viewer._id, { now }), false);
});

test("join, leave and room disconnect advance the durable read marker", async () => {
  const sender = await createUser("mark-sender");
  const viewer = await createUser("mark-viewer");
  const oldMarker = new Date(Date.now() - 60 * 60 * 1000);
  await User.updateOne({ _id: viewer._id }, { $set: { threadLastReadAt: oldMarker } });
  await createMessage(sender);

  const socket = connect(viewer);

  // A leave from a socket that never joined must not mark the thread read.
  await emitWithAck(socket, "leave-thread", {});
  assert.equal((await reloadUser(viewer)).threadLastReadAt.getTime(), oldMarker.getTime());
  assert.equal(await unreadService.getThreadUnread(viewer._id), true);

  const joinedAt = await emitWithAck(socket, "join-thread", {});
  assert.equal(joinedAt.ok, true);
  assert.ok((await reloadUser(viewer)).threadLastReadAt.getTime() > oldMarker.getTime());
  assert.equal(await unreadService.getThreadUnread(viewer._id), false);

  await tick();
  await createMessage(sender, { content: "after join" });
  assert.equal(await unreadService.getThreadUnread(viewer._id), true);

  const markerBeforeLeave = (await reloadUser(viewer)).threadLastReadAt.getTime();
  await tick();
  await emitWithAck(socket, "leave-thread", {});
  assert.ok((await reloadUser(viewer)).threadLastReadAt.getTime() > markerBeforeLeave);
  assert.equal(await unreadService.getThreadUnread(viewer._id), false);

  const secondJoin = await emitWithAck(socket, "join-thread", {});
  assert.equal(secondJoin.ok, true);
  await tick();
  await createMessage(sender, { content: "after rejoin" });
  assert.equal(await unreadService.getThreadUnread(viewer._id), true);

  const markerBeforeDisconnect = (await reloadUser(viewer)).threadLastReadAt.getTime();
  await tick();
  await handleThreadSocketDisconnect(socket);
  assert.ok(
    (await reloadUser(viewer)).threadLastReadAt.getTime() > markerBeforeDisconnect
  );
  assert.equal(await unreadService.getThreadUnread(viewer._id), false);
});

test("live thread-unread reaches only eligible non-room users and fires only on transition", async () => {
  const sender = await createUser("live-sender");
  const eligible = await createUser("live-eligible");
  const inRoomUser = await createUser("live-room");
  const banned = await createUser("live-banned", { threadBanned: true });
  const fresh = await createUser("live-fresh");
  const oldMarker = new Date(Date.now() - 60 * 1000);
  await User.updateMany(
    { _id: { $in: [eligible._id, inRoomUser._id, banned._id, sender._id] } },
    { $set: { threadLastReadAt: oldMarker } }
  );

  const senderSocket = connect(sender);
  const eligibleSocket = connect(eligible);
  const roomSocket = connect(inRoomUser);
  const bannedSocket = connect(banned);
  const freshSocket = connect(fresh);

  const roomJoin = await emitWithAck(roomSocket, "join-thread", {});
  assert.equal(roomJoin.ok, true);

  const first = await createMessage(sender, { content: "first live secret" });
  const firstResult = await unreadService.notifyThreadUnread(first._id, { io });
  assert.equal(firstResult.notified, 1);

  const eligibleEvents = eventsNamed(eligibleSocket, "thread-unread");
  assert.equal(eligibleEvents.length, 1);
  assert.deepEqual(eligibleEvents[0].payload, { unread: true });
  assert.deepEqual(Object.keys(eligibleEvents[0].payload), ["unread"]);
  assert.equal(eventsNamed(senderSocket, "thread-unread").length, 0);
  assert.equal(eventsNamed(roomSocket, "thread-unread").length, 0);
  assert.equal(eventsNamed(bannedSocket, "thread-unread").length, 0);
  assert.equal(eventsNamed(freshSocket, "thread-unread").length, 0);

  // A second message while the user was already unread does not re-emit.
  await tick();
  const second = await createMessage(sender, { content: "second live secret" });
  const secondResult = await unreadService.notifyThreadUnread(second._id, { io });
  assert.equal(secondResult.notified, 0);
  assert.equal(eventsNamed(eligibleSocket, "thread-unread").length, 1);

  // Joining marks read and clears live dedupe; after leaving, a new message is
  // once again a no-unread -> unread transition.
  assert.equal((await emitWithAck(eligibleSocket, "join-thread", {})).ok, true);
  await tick();
  await emitWithAck(eligibleSocket, "leave-thread", {});
  await tick();
  const third = await createMessage(sender, { content: "third live secret" });
  const thirdResult = await unreadService.notifyThreadUnread(third._id, { io });
  assert.equal(thirdResult.notified, 1);
  assert.equal(eventsNamed(eligibleSocket, "thread-unread").length, 2);

  // Disconnect clears the live marker; DB still says unread, so another
  // message does not look like a fresh transition after reconnecting.
  await handleThreadSocketDisconnect(eligibleSocket);
  const reconnected = connect(eligible);
  await tick();
  const fourth = await createMessage(sender, { content: "fourth live secret" });
  const fourthResult = await unreadService.notifyThreadUnread(fourth._id, { io });
  assert.equal(fourthResult.notified, 0);
  assert.equal(eventsNamed(reconnected, "thread-unread").length, 0);
  assert.equal(await unreadService.getThreadUnread(eligible._id), true);
});

test("hidden or expired messages never trigger a live event", async () => {
  const sender = await createUser("live-hidden-sender");
  const viewer = await createUser("live-hidden-viewer");
  await User.updateOne(
    { _id: viewer._id },
    { $set: { threadLastReadAt: new Date(Date.now() - 60 * 1000) } }
  );
  const socket = connect(viewer);

  const hidden = await createMessage(sender, { autoHidden: true });
  assert.equal((await unreadService.notifyThreadUnread(hidden._id, { io })).notified, 0);

  const old = await createMessage(sender, {
    createdAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
  });
  assert.equal((await unreadService.notifyThreadUnread(old._id, { io })).notified, 0);
  assert.equal(eventsNamed(socket, "thread-unread").length, 0);
});

test("get-thread-unread ack exposes only the boolean and posting queues the live hint", async () => {
  const sender = await createUser("ack-sender");
  const viewer = await createUser("ack-viewer");
  const oldMarker = new Date(Date.now() - 60 * 1000);
  await User.updateOne({ _id: viewer._id }, { $set: { threadLastReadAt: oldMarker } });

  const viewerSocket = connect(viewer);
  const senderSocket = connect(sender);

  const sent = await emitWithAck(senderSocket, "send-thread-message", {
    content: "private body for ack test",
  });
  assert.equal(sent.ok, true);

  const ack = await emitWithAck(viewerSocket, "get-thread-unread", {});
  assert.deepEqual(Object.keys(ack).sort(), ["ok", "unread"]);
  assert.equal(ack.ok, true);
  assert.equal(ack.unread, true);
  const serialized = JSON.stringify(ack);
  assert.equal(serialized.includes(sender._id.toString()), false);
  assert.equal(serialized.includes(sent.messageId), false);
  assert.equal(serialized.includes("private body for ack test"), false);

  const deadline = Date.now() + 2000;
  while (
    eventsNamed(viewerSocket, "thread-unread").length === 0 &&
    Date.now() < deadline
  ) {
    await tick(10);
  }
  const events = eventsNamed(viewerSocket, "thread-unread");
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].payload, { unread: true });
  assert.equal(JSON.stringify(events[0].payload).includes(sender._id.toString()), false);
});
