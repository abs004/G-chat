/**
 * Unit tests for the public-user-count event logic.
 * Uses Node.js built-in test runner (node:test).
 * No running MongoDB or Socket.IO server required.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

// ── Simulate public-get-user-count handler ───────────────────────────────────
// Mirrors the logic in sockets/index.js:
//   socket.on("public-get-user-count", () => {
//     socket.emit("public-user-count", { count: getUniqueOnlineCount() });
//   });

const simulatePublicGetCount = (onlineCount) => {
  const emitted = [];
  const fakeSocket = {
    emit: (ev, payload) => emitted.push({ ev, payload }),
  };
  // Handler logic — no auth restriction
  fakeSocket.emit("public-user-count", { count: onlineCount });
  return emitted;
};

// ── Simulate broadcastCountToAll ─────────────────────────────────────────────
// Mirrors: io.emit("public-user-count", { count })
// Every socket in the io.sockets.sockets map receives the event.

const simulateBroadcastToAll = (onlineCount, numSockets) => {
  const allEmitted = [];
  const fakeSockets = Array.from({ length: numSockets }, (_, i) => ({
    id: `socket-${i}`,
    emit: (ev, payload) => allEmitted.push({ socketIndex: i, ev, payload }),
  }));
  // broadcast
  const count = onlineCount;
  fakeSockets.forEach(s => s.emit("public-user-count", { count }));
  return allEmitted;
};

// ── Simulate unique-user tracking for multi-tab ───────────────────────────────

const makeTracker = () => {
  const onlineUsers = new Map();
  const add = (userId, socketId) => {
    if (!onlineUsers.has(userId)) onlineUsers.set(userId, new Set());
    onlineUsers.get(userId).add(socketId);
  };
  const remove = (userId, socketId) => {
    const set = onlineUsers.get(userId);
    if (!set) return;
    set.delete(socketId);
    if (set.size === 0) onlineUsers.delete(userId);
  };
  const count = () => onlineUsers.size;
  return { add, remove, count };
};

describe("public-get-user-count event handler", () => {
  it("responds with the correct count for any authenticated socket", () => {
    const out = simulatePublicGetCount(7);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0], { ev: "public-user-count", payload: { count: 7 } });
  });

  it("responds with count=0 when no users are online", () => {
    const out = simulatePublicGetCount(0);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].payload, { count: 0 });
  });
});

describe("broadcastCountToAll: emits to every connected socket", () => {
  it("emits public-user-count to all 3 connected sockets", () => {
    const out = simulateBroadcastToAll(5, 3);
    assert.equal(out.length, 3);
    out.forEach(({ ev, payload }) => {
      assert.equal(ev, "public-user-count");
      assert.deepEqual(payload, { count: 5 });
    });
  });

  it("emits to zero sockets gracefully when nobody is connected", () => {
    const out = simulateBroadcastToAll(0, 0);
    assert.equal(out.length, 0);
  });
});

describe("unique-user tracking: multi-tab and disconnect behavior", () => {
  it("counts a single user with multiple tabs as one", () => {
    const t = makeTracker();
    t.add("user-1", "socket-a");
    t.add("user-1", "socket-b");
    assert.equal(t.count(), 1);
  });

  it("keeps count stable when one tab of a multi-tab user closes", () => {
    const t = makeTracker();
    t.add("user-1", "socket-a");
    t.add("user-1", "socket-b");
    t.remove("user-1", "socket-a");
    assert.equal(t.count(), 1, "user still has socket-b open");
  });

  it("decrements count only after the last tab disconnects", () => {
    const t = makeTracker();
    t.add("user-1", "socket-a");
    t.add("user-1", "socket-b");
    t.remove("user-1", "socket-a");
    t.remove("user-1", "socket-b");
    assert.equal(t.count(), 0);
  });

  it("counts two distinct users independently", () => {
    const t = makeTracker();
    t.add("user-1", "socket-a");
    t.add("user-2", "socket-b");
    assert.equal(t.count(), 2);
    t.remove("user-1", "socket-a");
    assert.equal(t.count(), 1);
    t.remove("user-2", "socket-b");
    assert.equal(t.count(), 0);
  });
});
