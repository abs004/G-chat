import { emitToUser, getUserSockets } from "../sockets/presence.js";
import { getTopics, isValidTopic, pickQuestion } from "./questionBank.js";

/**
 * Question Game
 * -------------
 * Server-authoritative, in-memory-only game state keyed by conversation
 * (room) ID. Questions alternate between the two players and answers are
 * normal chat messages, so nothing here stores, validates, or reveals them.
 *
 * A game module exposes a tiny interface consumed by sockets/gameHandler.js:
 *   { prefix, handlers, onDisconnect, closeRoom }
 * Adding another game only requires another module in games/index.js.
 */

const PREFIX = "qgame";
const INVITE_TTL_MS = 30 * 1000;
const INVITE_COOLDOWN_MS = 20 * 1000;
const NEXT_DEBOUNCE_MS = 2 * 1000;
const MIN_ROUNDS_FOR_DEEP = 3;
const SURPRISE_LABEL = "Surprise me";

const TOPIC_LABELS = new Map(getTopics().map((topic) => [topic.id, topic.label]));

/** Map<roomId, gameState> */
const games = new Map();
/** Map<userId, lastInviteTimestamp> — best-effort spam guard. */
const lastInviteAt = new Map();

const fail = (socket, message, code = "GENERIC", extra = {}) => {
  socket.emit(`${PREFIX}:error`, { message, code, ...extra });
};

const eventName = (action) => `${PREFIX}:${action}`;

const topicLabel = (topicId) => TOPIC_LABELS.get(topicId) || SURPRISE_LABEL;

/** Validates that a client-supplied room is one this socket has actually joined. */
const getRoomId = (socket, payload) => {
  const roomId = payload?.conversationId;
  if (typeof roomId !== "string" || !roomId) return null;
  return socket.rooms.has(roomId) ? roomId : null;
};

const getGame = (socket, roomId, allowedPhases) => {
  const state = games.get(roomId);
  if (!state || !state.players.includes(socket.userId)) {
    fail(socket, "Game not found", "NO_GAME");
    return null;
  }
  if (allowedPhases && !allowedPhases.includes(state.phase)) {
    fail(socket, "That action isn't available right now", "WRONG_PHASE");
    return null;
  }
  return state;
};

const snapshotFor = (state, userId) => {
  const snapshot = {
    active: true,
    roomId: state.roomId,
    phase: state.phase,
    topic: state.topic,
    topicLabel: topicLabel(state.topic),
    includeDeep: state.includeDeep,
    roundsPlayed: state.roundsPlayed,
    serverTime: Date.now(),
  };

  if (state.phase === "invited" && state.invite) {
    snapshot.invite = {
      isInviter: state.invite.fromId === userId,
      fromId: state.invite.fromId,
      fromName: state.invite.fromName,
      expiresAt: state.invite.expiresAt,
    };
    return snapshot;
  }

  if (state.current) snapshot.question = { ...state.current };
  return snapshot;
};

const emitState = (state) => {
  for (const playerId of state.players) {
    emitToUser(playerId, eventName("state"), snapshotFor(state, playerId));
  }
};

const emitQuestion = (state) => {
  if (!state.current) return;

  const payload = {
    roomId: state.roomId,
    round: state.current.round,
    questionId: state.current.questionId,
    text: state.current.text,
    topicLabel: state.current.topicLabel,
    askedToUserId: state.current.askedToUserId,
    includeDeep: state.includeDeep,
    serverTime: Date.now(),
  };

  // Only the round that transitioned out of the chosen topic carries this,
  // so clients show the notice once instead of on every following question.
  if (state.current.topicExhausted) {
    payload.topicExhausted = true;
    payload.exhaustedTopicLabel = state.current.exhaustedTopicLabel;
  }

  for (const playerId of state.players) {
    emitToUser(playerId, eventName("question"), payload);
  }
};

/**
 * Closes a room's game and clears its invite timer. Exported through the game
 * registry so matchHandler can clean up when a chat ends or a user leaves.
 */
const closeGameForRoom = (
  roomId,
  { reason = "closed", message = "", excludeUserId = null } = {}
) => {
  const key = roomId?.toString();
  if (!key) return false;

  const state = games.get(key);
  if (!state) return false;

  if (state.timers.invite) clearTimeout(state.timers.invite);
  games.delete(key);

  for (const playerId of state.players) {
    const silent = excludeUserId != null && playerId === excludeUserId.toString();
    emitToUser(playerId, eventName("closed"), {
      roomId: key,
      reason,
      message: silent ? "" : message,
      silent,
    });
  }

  return true;
};

const noQuestionsLeft = (state) => {
  closeGameForRoom(state.roomId, {
    reason: "no-questions",
    message: "You've gone through every question for now.",
  });
};

/**
 * Deep questions stay locked until roughly three rounds have been played.
 * Without the deep opt-in the game only serves light and medium questions.
 */
const allowedTiersFor = (state) => {
  if (!state.includeDeep) return ["light", "medium"];
  if (state.roundsPlayed === 0) return ["light"];
  if (state.roundsPlayed < MIN_ROUNDS_FOR_DEEP) return ["light", "medium"];
  return ["light", "medium", "deep"];
};

/**
 * Picks a fresh question, alternates the turn, and emits it to both players.
 * The inviter (players[0]) always receives the first question.
 */
const startRound = (state) => {
  const askedToUserId = state.players[state.roundsPlayed % 2];

  const { question, fellBack, fromTopicLabel } = pickQuestion({
    topic: state.topic,
    allowedTiers: allowedTiersFor(state),
    excludeIds: state.askedIds,
  });

  if (!question) {
    noQuestionsLeft(state);
    return false;
  }

  // Once the chosen topic runs dry the rest of the game stays on random
  // topics (state.topic === null), so later rounds cannot silently switch back.
  const topicExhausted = fellBack && state.topic !== null;
  if (topicExhausted) state.topic = null;

  state.askedIds.add(question.id);
  state.roundsPlayed += 1;
  state.current = {
    round: state.roundsPlayed,
    questionId: question.id,
    text: question.text,
    topicLabel: topicLabel(question.topic),
    askedToUserId,
    ...(topicExhausted
      ? { topicExhausted: true, exhaustedTopicLabel: fromTopicLabel }
      : {}),
  };

  emitState(state);
  emitQuestion(state);
  return true;
};

// ── Event handlers ────────────────────────────────────────────────────────

const handleInvite = async (socket, io, payload = {}) => {
  const roomId = getRoomId(socket, payload);
  if (!roomId) return fail(socket, "Invalid conversation", "INVALID_ROOM");

  if (games.has(roomId)) {
    return fail(socket, "A game is already in progress", "ALREADY_PLAYING");
  }

  const rawTopic = payload.topic;
  const topic =
    rawTopic == null || rawTopic === "" || rawTopic === "surprise"
      ? null
      : rawTopic;
  if (topic !== null && !isValidTopic(topic)) {
    return fail(socket, "Unknown topic", "INVALID_TOPIC");
  }
  const includeDeep = payload.includeDeep === true;

  const now = Date.now();
  for (const [userId, timestamp] of lastInviteAt) {
    if (now - timestamp > INVITE_COOLDOWN_MS) lastInviteAt.delete(userId);
  }

  const lastInvite = lastInviteAt.get(socket.userId);
  if (lastInvite && now - lastInvite < INVITE_COOLDOWN_MS) {
    return fail(socket, "Please wait a moment before inviting again", "COOLDOWN", {
      retryAfterMs: INVITE_COOLDOWN_MS - (now - lastInvite),
    });
  }

  const roomSockets = await io.in(roomId).fetchSockets();

  // Re-check after the await: both users may have tapped Play concurrently.
  if (games.has(roomId)) {
    return fail(socket, "A game is already in progress", "ALREADY_PLAYING");
  }

  const partner = roomSockets.find((roomSocket) => roomSocket.userId !== socket.userId);
  if (!partner) {
    return fail(socket, "Your partner is not available", "PARTNER_UNAVAILABLE");
  }

  lastInviteAt.set(socket.userId, now);

  const state = {
    roomId,
    players: [socket.userId, partner.userId],
    phase: "invited",
    invite: {
      fromId: socket.userId,
      toId: partner.userId,
      fromName: socket.nickname || "Your partner",
      expiresAt: now + INVITE_TTL_MS,
    },
    topic,
    includeDeep,
    askedIds: new Set(),
    roundsPlayed: 0,
    current: null,
    lastNextAt: 0,
    timers: { invite: null },
  };

  state.timers.invite = setTimeout(() => {
    if (games.get(roomId) !== state) return;
    closeGameForRoom(roomId, {
      reason: "invite-expired",
      message: "The game invite expired.",
    });
  }, INVITE_TTL_MS);

  games.set(roomId, state);

  emitToUser(partner.userId, eventName("invite"), {
    roomId,
    fromName: state.invite.fromName,
    topicLabel: topicLabel(topic),
    includeDeep,
    expiresAt: state.invite.expiresAt,
  });
  emitToUser(socket.userId, eventName("state"), snapshotFor(state, socket.userId));
};

const handleAccept = (socket, io, payload = {}) => {
  const roomId = getRoomId(socket, payload);
  if (!roomId) return fail(socket, "Invalid conversation", "INVALID_ROOM");

  const state = getGame(socket, roomId, ["invited"]);
  if (!state) return;
  if (state.invite.toId !== socket.userId) {
    return fail(socket, "This invite isn't yours to accept", "NOT_INVITED");
  }

  if (state.timers.invite) clearTimeout(state.timers.invite);
  state.timers.invite = null;
  state.invite = null;
  state.phase = "active";

  startRound(state);
};

const handleDecline = (socket, io, payload = {}) => {
  const roomId = getRoomId(socket, payload);
  if (!roomId) return fail(socket, "Invalid conversation", "INVALID_ROOM");

  const state = getGame(socket, roomId, ["invited"]);
  if (!state) return;
  if (state.invite.toId !== socket.userId) {
    return fail(socket, "This invite isn't yours to decline", "NOT_INVITED");
  }

  const inviterId = state.invite.fromId;
  if (state.timers.invite) clearTimeout(state.timers.invite);
  games.delete(state.roomId);

  emitToUser(socket.userId, eventName("closed"), {
    roomId,
    reason: "declined",
    message: "",
    silent: true,
  });
  emitToUser(inviterId, eventName("invite-declined"), {
    roomId,
    message: "Your partner declined the invite.",
  });
};

const handleNext = (socket, io, payload = {}) => {
  const roomId = getRoomId(socket, payload);
  if (!roomId) return fail(socket, "Invalid conversation", "INVALID_ROOM");

  const state = getGame(socket, roomId, ["active"]);
  if (!state) return;

  // Two simultaneous taps (from either user) advance only one question.
  const now = Date.now();
  if (now - state.lastNextAt < NEXT_DEBOUNCE_MS) return;
  state.lastNextAt = now;

  startRound(state);
};

const handleEnd = (socket, io, payload = {}) => {
  const roomId = getRoomId(socket, payload);
  if (!roomId) return;

  const state = games.get(roomId);
  if (!state || !state.players.includes(socket.userId)) return;

  closeGameForRoom(roomId, {
    reason: "ended",
    message: state.phase === "invited" ? "Invite cancelled." : "Game ended.",
  });
};

const handleState = (socket, io, payload = {}) => {
  const roomId = getRoomId(socket, payload);
  if (!roomId) return;

  const state = games.get(roomId);
  if (!state || !state.players.includes(socket.userId)) {
    socket.emit(eventName("state"), { active: false, roomId });
    return;
  }

  socket.emit(eventName("state"), snapshotFor(state, socket.userId));
};

const handleTopics = (socket) => {
  socket.emit(eventName("topics"), { topics: getTopics() });
};

/**
 * When a user's last socket drops, close their game immediately and tell the
 * remaining player. Chat itself keeps its existing 6-second disconnect grace.
 */
const onDisconnect = (socket) => {
  const userId = socket.userId;
  if (!userId) return;

  const hasAnotherSocket = getUserSockets(userId).some(
    (other) => other.id !== socket.id && other.connected
  );
  if (hasAnotherSocket) return;

  for (const state of [...games.values()]) {
    if (!state.players.includes(userId)) continue;
    closeGameForRoom(state.roomId, {
      reason: "partner-left",
      message: "Your partner left",
      excludeUserId: userId,
    });
  }
};

const questionGame = {
  prefix: PREFIX,
  handlers: {
    invite: handleInvite,
    accept: handleAccept,
    decline: handleDecline,
    next: handleNext,
    end: handleEnd,
    state: handleState,
    topics: handleTopics,
  },
  onDisconnect,
  closeRoom: closeGameForRoom,
};

export default questionGame;
