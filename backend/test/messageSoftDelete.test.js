import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { startTestServer } from "./helpers/harness.js";

let ctx;
let Message;
let Conversation;
let Report;
let registerMessageHandlers;
let getConversationMessages;
let deleteConversationMessages;
let purgeExpiredSoftDeletedMessages;
let purgeReportedConversation;
let SOFT_DELETE_RETENTION_MS;
let encryptMessage;

let seq = 0;
let socketSeq = 0;
let broadcasts = [];

const io = {
  to: (room) => ({
    emit: (event, payload) => broadcasts.push({ room, event, payload }),
  }),
};

before(async () => {
  ctx = await startTestServer();

  ({ default: Message } = await import("../src/models/Message.js"));
  ({ default: Conversation } = await import("../src/models/Conversation.js"));
  ({ default: Report } = await import("../src/models/Report.js"));
  ({ default: registerMessageHandlers } = await import(
    "../src/sockets/messageHandler.js"
  ));
  ({ getConversationMessages } = await import(
    "../src/services/messageService.js"
  ));
  ({
    deleteConversationMessages,
    purgeExpiredSoftDeletedMessages,
    purgeReportedConversation,
    SOFT_DELETE_RETENTION_MS,
  } = await import("../src/utils/messageCleanup.js"));
  ({ encryptMessage } = await import("../src/utils/crypto.js"));
});

after(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([
    Message.deleteMany({}),
    Conversation.deleteMany({}),
    Report.deleteMany({}),
    ctx.User.deleteMany({}),
  ]);
  broadcasts = [];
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

const createConversation = async (one, two, { isActive = true } = {}) =>
  Conversation.create({ participants: [one._id, two._id], isActive });

const createMessage = async ({
  sender,
  conversation,
  content = "hello",
  type = "text",
  gif = null,
  deletedByUser = false,
  deletedAt = null,
  deletedBy = null,
}) =>
  Message.create({
    sender: sender._id,
    conversation: conversation._id,
    content: encryptMessage(content),
    type,
    ...(gif ? { gif } : {}),
    deletedByUser,
    deletedAt,
    deletedBy,
  });

const connect = (user) => {
  socketSeq += 1;
  const socket = {
    id: `soft-delete-socket-${socketSeq}`,
    userId: user._id.toString(),
    rooms: new Set(),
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

  registerMessageHandlers(socket, io);
  return socket;
};

test("unsend-message soft-deletes the row and still broadcasts message-unsent", async () => {
  const alice = await createUser("soft-alice");
  const bob = await createUser("soft-bob");
  const conversation = await createConversation(alice, bob);
  const message = await createMessage({ sender: alice, conversation });
  const socket = connect(alice);

  await socket.trigger("unsend-message", {
    messageId: message._id.toString(),
    conversationId: conversation._id.toString(),
  });

  const stored = await Message.findById(message._id).lean();
  assert.ok(stored, "the message row must remain");
  assert.equal(stored.deletedByUser, true);
  assert.ok(stored.deletedAt instanceof Date);
  assert.equal(stored.deletedBy.toString(), alice._id.toString());

  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].event, "message-unsent");
  assert.equal(broadcasts[0].payload.messageId, message._id.toString());
});

test("history excludes soft-deleted messages", async () => {
  const alice = await createUser("history-alice");
  const bob = await createUser("history-bob");
  const conversation = await createConversation(alice, bob);
  const visible = await createMessage({
    sender: alice,
    conversation,
    content: "visible",
  });
  await createMessage({
    sender: alice,
    conversation,
    content: "deleted",
    deletedByUser: true,
    deletedAt: new Date(),
    deletedBy: alice._id,
  });

  const { messages } = await getConversationMessages(
    conversation._id.toString(),
    bob._id.toString()
  );

  assert.deepEqual(
    messages.map((message) => message._id.toString()),
    [visible._id.toString()]
  );
  assert.equal(messages[0].content, "visible");
});

test("admin report view includes soft-deleted messages and their metadata", async () => {
  const alice = await createUser("admin-alice");
  const bob = await createUser("admin-bob");
  const conversation = await createConversation(alice, bob);
  conversation.reported = true;
  conversation.reportedAt = new Date();
  await conversation.save();

  const deletedAt = new Date();
  await createMessage({
    sender: alice,
    conversation,
    content: "deleted evidence",
    deletedByUser: true,
    deletedAt,
    deletedBy: alice._id,
  });

  const { handleGetReportMessages } = await import(
    "../src/controllers/adminController.js"
  );

  let statusCode = 200;
  let body;
  let nextError;
  const req = { params: { conversationId: conversation._id.toString() } };
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
  };

  await handleGetReportMessages(req, res, (err) => {
    nextError = err;
  });

  assert.equal(nextError, undefined);
  assert.equal(statusCode, 200);
  assert.equal(body.length, 1);
  assert.equal(body[0].content, "deleted evidence");
  assert.equal(body[0].deletedByUser, true);
  assert.equal(body[0].deletedAt.toISOString(), deletedAt.toISOString());
  assert.equal(body[0].deletedBy.toString(), alice._id.toString());
});

test("cleanup preserves reported evidence and the 30-day purge skips pending reports", async () => {
  const alice = await createUser("evidence-alice");
  const bob = await createUser("evidence-bob");
  const conversation = await createConversation(alice, bob);
  conversation.reported = true;
  conversation.reportedAt = new Date();
  await conversation.save();

  await Report.create({
    reporter: bob._id,
    reported: alice._id,
    conversationId: conversation._id,
    reason: "spam",
    status: "pending",
  });

  const normal = await createMessage({ sender: alice, conversation });
  const oldDeleted = await createMessage({
    sender: alice,
    conversation,
    deletedByUser: true,
    deletedAt: new Date(Date.now() - SOFT_DELETE_RETENTION_MS - 1000),
    deletedBy: alice._id,
  });

  const cleanup = await deleteConversationMessages(conversation._id);
  assert.equal(cleanup.skipped, true);
  assert.equal(
    await Message.countDocuments({ conversation: conversation._id }),
    2
  );

  const purge = await purgeExpiredSoftDeletedMessages();
  assert.equal(purge.deletedCount, 0);
  assert.ok(await Message.findById(normal._id));
  assert.ok(await Message.findById(oldDeleted._id));

  const reportedPurge = await purgeReportedConversation(conversation._id);
  assert.equal(reportedPurge.purged, false);
  assert.ok(await Message.findById(oldDeleted._id));
});

test("30-day purge deletes only expired soft-deleted messages", async () => {
  const alice = await createUser("purge-alice");
  const bob = await createUser("purge-bob");
  const conversation = await createConversation(alice, bob);

  const normal = await createMessage({ sender: alice, conversation });
  const recentDeleted = await createMessage({
    sender: alice,
    conversation,
    deletedByUser: true,
    deletedAt: new Date(),
    deletedBy: alice._id,
  });
  const oldDeleted = await createMessage({
    sender: alice,
    conversation,
    deletedByUser: true,
    deletedAt: new Date(Date.now() - SOFT_DELETE_RETENTION_MS - 1000),
    deletedBy: alice._id,
  });

  const result = await purgeExpiredSoftDeletedMessages();

  assert.equal(result.deletedCount, 1);
  assert.equal(await Message.findById(oldDeleted._id), null);
  assert.ok(await Message.findById(normal._id));
  assert.ok(await Message.findById(recentDeleted._id));
  assert.ok(await Conversation.findById(conversation._id));
});

test("30-day purge removes the conversation shell once no messages remain", async () => {
  const alice = await createUser("shell-alice");
  const bob = await createUser("shell-bob");
  const conversation = await createConversation(alice, bob);

  await createMessage({
    sender: alice,
    conversation,
    deletedByUser: true,
    deletedAt: new Date(Date.now() - SOFT_DELETE_RETENTION_MS - 1000),
    deletedBy: alice._id,
  });

  const result = await purgeExpiredSoftDeletedMessages();

  assert.equal(result.deletedCount, 1);
  assert.equal(result.conversationsRemoved, 1);
  assert.equal(
    await Message.countDocuments({ conversation: conversation._id }),
    0
  );
  assert.equal(await Conversation.findById(conversation._id), null);
});

test("reviewed-report purge deletes all messages including soft-deleted ones, then the conversation", async () => {
  const alice = await createUser("reviewed-alice");
  const bob = await createUser("reviewed-bob");
  const conversation = await createConversation(alice, bob);
  conversation.reported = true;
  conversation.retainUntil = new Date(Date.now() + 1000);
  await conversation.save();

  await Report.create({
    reporter: bob._id,
    reported: alice._id,
    conversationId: conversation._id,
    reason: "harassment",
    status: "reviewed",
  });

  await createMessage({ sender: alice, conversation });
  await createMessage({
    sender: alice,
    conversation,
    deletedByUser: true,
    deletedAt: new Date(),
    deletedBy: alice._id,
  });

  const result = await purgeReportedConversation(conversation._id);

  assert.equal(result.purged, true);
  assert.equal(
    await Message.countDocuments({ conversation: conversation._id }),
    0
  );
  assert.equal(await Conversation.findById(conversation._id), null);
});

test("a 1v1 report snapshots every GIF rendition users saw", async () => {
  const alice = await createUser("report-gif-alice");
  const bob = await createUser("report-gif-bob");
  const conversation = await createConversation(alice, bob);
  const gif = {
    url: "https://static.klipy.com/ii/report/14/af/report.gif",
    previewUrl: "https://static.klipy.com/ii/report/14/af/report-preview.jpg",
    animatedUrl: "https://static.klipy.com/ii/report/14/af/report.mp4",
    animatedPreviewUrl:
      "https://static.klipy.com/ii/report/14/af/report-preview.webp",
    width: 498,
    height: 498,
    provider: "klipy",
  };

  await createMessage({
    sender: alice,
    conversation,
    type: "gif",
    gif,
  });

  const { handleReport } = await import("../src/controllers/authController.js");
  const result = { statusCode: 200, body: null };
  const res = {
    status(code) {
      result.statusCode = code;
      return this;
    },
    json(body) {
      result.body = body;
      return this;
    },
  };

  await handleReport(
    {
      body: {
        reportedUserId: alice._id.toString(),
        conversationId: conversation._id.toString(),
        reason: "harassment",
      },
      user: { userId: bob._id.toString() },
    },
    res,
    (err) => {
      throw err;
    }
  );

  assert.equal(result.statusCode, 201);
  const report = await Report.findOne({
    conversationId: conversation._id,
  }).lean();
  assert.ok(report);
  assert.deepEqual(report.gifUrls, [
    gif.url,
    gif.previewUrl,
    gif.animatedUrl,
    gif.animatedPreviewUrl,
  ]);
  assert.equal(report.gifSnapshots.length, 1);
  assert.equal(report.gifSnapshots[0].url, gif.url);
  assert.equal(report.gifSnapshots[0].previewUrl, gif.previewUrl);
  assert.equal(report.gifSnapshots[0].animatedUrl, gif.animatedUrl);
  assert.equal(
    report.gifSnapshots[0].animatedPreviewUrl,
    gif.animatedPreviewUrl
  );
  assert.equal(report.gifSnapshots[0].width, gif.width);
  assert.equal(report.gifSnapshots[0].height, gif.height);
});
