import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import { startTestServer, requestJson } from "./helpers/harness.js";

const JWT_SECRET = "test-jwt-secret";

let ctx;
let Friendship;
let Conversation;
let presence;

let seq = 0;
const trackedSockets = [];

before(async () => {
  ctx = await startTestServer();

  ({ default: Friendship } = await import("../src/models/Friendship.js"));
  ({ default: Conversation } = await import("../src/models/Conversation.js"));
  presence = await import("../src/sockets/presence.js");
});

after(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await Promise.all([
    Friendship.deleteMany({}),
    Conversation.deleteMany({}),
    ctx.User.deleteMany({}),
  ]);

  for (const { userId, socketId } of trackedSockets) {
    presence.removeUserSocket(userId, socketId);
  }
  trackedSockets.length = 0;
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

const connect = (user) => {
  const socketId = `presence-socket-${user._id}`;
  presence.addUserSocket(user._id.toString(), socketId);
  trackedSockets.push({ userId: user._id.toString(), socketId });
};

const getFriends = (user) =>
  requestJson(ctx.baseUrl, "/friends", {
    headers: {
      Authorization: `Bearer ${jwt.sign(
        { userId: user._id.toString(), email: user.email },
        JWT_SECRET,
        { expiresIn: "15m" }
      )}`,
    },
  });

test("GET /friends hides inChat as well as online for an appear-offline friend", async () => {
  const requester = await createUser("presence-requester");
  const friend = await createUser("presence-friend");
  const chatPartner = await createUser("presence-partner");

  await makeFriendship(requester, friend);

  // The friend is actually connected and chatting with a third user.
  connect(friend);
  await Conversation.create({
    participants: [friend._id, chatPartner._id],
    isActive: true,
  });

  await ctx.User.updateOne(
    { _id: friend._id },
    { $set: { appearOffline: true } }
  );

  const hidden = await getFriends(requester);

  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.data.friends.length, 1);

  const listed = hidden.body.data.friends[0];

  // Same field set as any other friend — no extra presence field sneaks in.
  assert.deepEqual(Object.keys(listed).sort(), [
    "avatarSeed",
    "friendshipId",
    "inChat",
    "nickname",
    "notifyOnline",
    "online",
  ]);

  // Indistinguishable from a genuinely offline friend.
  assert.equal(listed.online, false);
  assert.equal(listed.inChat, false);

  // Control: turning "appear offline" off reveals both real states, proving
  // this test would catch the leak.
  await ctx.User.updateOne(
    { _id: friend._id },
    { $set: { appearOffline: false } }
  );

  const visible = await getFriends(requester);
  const visibleFriend = visible.body.data.friends[0];

  assert.equal(visibleFriend.online, true);
  assert.equal(visibleFriend.inChat, true);
});
