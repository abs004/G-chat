import { randomUUID } from "crypto";
import { readFileSync } from "fs";
import { createRequire } from "module";

import botConfig, {
  getKolkataDateKey,
} from "../config/bot.js";
import { emitToUser } from "../sockets/presence.js";
import { MAX_CONTENT_LENGTH } from "../utils/messageValidation.js";
import { containsProfanity } from "../utils/profanity.js";
import { createProvider, PROVIDER_ATTEMPT_TIMEOUT_MS } from "./providers/index.js";
import { BotProviderError } from "./providers/gemini.js";
import {
  containsCrisisLanguage,
  prepareBotReply,
} from "./safety.js";

const require = createRequire(import.meta.url);
export const FALLBACK_REPLIES = require("../data/botFallbackReplies.json");
export const CLOSING_REPLIES = require("../data/botClosingReplies.json");

export const BOT_NAME = "Umesh";
export const BOT_INTRO =
  "njan Umesh 🤖 bot aanu tto, human alla. matching nadakkunnund, athuvare company tharam.";
export const BOT_DISCLOSURE_GOOGLE =
  "Umesh is an AI bot. G-Chat does not save your messages with it, but they are sent to third-party AI services (Google Gemini), which may process them under their own terms. Please do not share personal details.";
export const BOT_DISCLOSURE_WITH_GROQ =
  "Umesh is an AI bot. G-Chat does not save your messages with it, but they are sent to third-party AI services (Google Gemini, or Groq if Gemini is unavailable), which may process them under their own terms. Please do not share personal details.";
export const BOT_DISCLOSURE = BOT_DISCLOSURE_GOOGLE;

/**
 * Picks the disclosure shown when a session starts. Groq is named whenever its
 * credentials are configured; otherwise the disclosure mentions Google only.
 *
 * @param {object} config
 */
export function buildDisclosure(config) {
  return config?.groqConfigured
    ? BOT_DISCLOSURE_WITH_GROQ
    : BOT_DISCLOSURE_GOOGLE;
}

export const CRISIS_REPLY =
  "That sounds really heavy. I'm only a bot, so please talk to someone you trust or your campus counselor. In India you can call Tele-MANAS at 14416 (free, 24/7).";
// NOTE: the Tele-MANAS number must be verified before launch.
export const PROFANITY_REPLY = "ok ok, chill 😌 vere kaaryam para";
export const NAP_REPLY =
  "Umesh is taking a nap 😴 you're still in the queue";

// The typing indicator starts this long after the user's latest message.
export const TYPING_START_DELAY_MS = 1000;
// After the closing reply is delivered, the session ends this much later.
export const CLOSING_END_DELAY_MS = 1500;

export const WIND_DOWN_INSTRUCTION =
  "This chat will end in two replies. Do not start new topics or ask new questions. Keep your replies short and warm, and let the conversation settle.";

export const CLOSING_INSTRUCTION =
  "This is your final message in this chat. In one or two short lines: react to what the user just said, then say goodbye in your own relaxed style, say you are going for a break, and say that matching is still running and they will be connected to a real student automatically as soon as one joins. Do not ask any question. Do not say or hint that nobody is online or that nobody will come.";

// Circuit breaker: after this many consecutive failures of one provider it is
// skipped for a cooldown period, then tried again.
export const CIRCUIT_FAILURE_THRESHOLD = 3;
export const CIRCUIT_OPEN_MS = 60_000;

// A session naps only after this many consecutive failed turns. Earlier
// failures get a neutral fallback line and the session stays open.
export const NAP_FAILURE_THRESHOLD = 5;

export const SYSTEM_PROMPT = readFileSync(
  new URL("./umeshSystemPrompt.txt", import.meta.url),
  "utf8"
).trim();

export const HISTORY_MESSAGE_MAX_CHARS = 500;

const keyFor = (userId) => (userId == null ? null : userId.toString());

/**
 * 500–1500 ms, scaled by reply length. Long replies get a slightly longer
 * "typing" pause so the bot does not feel instant.
 */
export const defaultTypingDelay = (text) => {
  const length = typeof text === "string" ? text.length : 0;
  return 500 + Math.round(Math.min(1, length / 240) * 1000);
};

export const pickFallbackReply = (lastIndex = -1, random = Math.random) => {
  if (!FALLBACK_REPLIES.length) return "sheri sheri, continue";
  if (FALLBACK_REPLIES.length === 1) return FALLBACK_REPLIES[0];

  let index = Math.floor(random() * FALLBACK_REPLIES.length);
  if (index === lastIndex) {
    index = (index + 1) % FALLBACK_REPLIES.length;
  }
  return FALLBACK_REPLIES[index];
};

export const pickClosingReply = (lastIndex = -1, random = Math.random) => {
  if (!CLOSING_REPLIES.length) {
    return "sheri, njan oru break edukkunnu 😌 matching nadakkunnund, vannaal connect aavum";
  }
  if (CLOSING_REPLIES.length === 1) return CLOSING_REPLIES[0];

  let index = Math.floor(random() * CLOSING_REPLIES.length);
  if (index === lastIndex) {
    index = (index + 1) % CLOSING_REPLIES.length;
  }
  return CLOSING_REPLIES[index];
};

const classifyProviderError = (err) => {
  if (!err) return "unknown";
  if (err.status) return `http-${err.status}`;
  if (err.name === "AbortError" || err.category === "timeout") return "timeout";
  return err.category || "provider";
};

export class BotService {
  constructor({
    config = botConfig,
    provider = null,
    emit = emitToUser,
    now = () => Date.now(),
    random = Math.random,
    typingDelay = defaultTypingDelay,
    typingStartDelayMs = TYPING_START_DELAY_MS,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    isUserWaiting = () => true,
    logger = console,
  } = {}) {
    this.config = config;
    this.provider = provider;
    this.emitToUser = emit;
    this.now = now;
    this.random = random;
    this.typingDelay = typingDelay;
    this.typingStartDelayMs = Math.max(0, typingStartDelayMs);
    this.sleep = sleep;
    this.isUserWaiting = isUserWaiting;
    this.logger = logger;

    /** @type {Map<string, object>} userId -> active session */
    this.sessions = new Map();
    /** @type {Map<string, NodeJS.Timeout>} userId -> pending offer timer */
    this.offerTimers = new Map();
    /** Users already offered a bot during the current queue wait. */
    this.offered = new Set();

    /** userId -> sessions started today. Cleared when the IST date changes. */
    this.dailySessions = new Map();
    this.dailyDate = null;
    this.globalModelCalls = 0;

    // Per-provider circuit breaker state. Each entry holds a consecutive
    // failure count and an `openUntil` timestamp (0 means closed).
    this.providerHealth = new Map();

    this.stats = {
      sessionsStarted: 0,
      repliesSent: 0,
      fallbacksUsed: 0,
      providerErrors: 0,
      circuitOpens: 0,
      totalProviderLatencyMs: 0,
      providerLatencySamples: 0,
    };
  }

  /** The bot only runs when enabled and a provider was constructed. */
  isEnabled() {
    return !!this.config?.enabled && !!this.provider;
  }

  setEnabled(enabled) {
    this.config = { ...this.config, enabled: !!enabled };
    if (!enabled) this.endAll("disabled");
  }

  setQueueChecker(fn) {
    if (typeof fn === "function") this.isUserWaiting = fn;
  }

  getStats() {
    return {
      ...this.stats,
      activeSessions: this.sessions.size,
      globalModelCalls: this.globalModelCalls,
      averageProviderLatencyMs: this.stats.providerLatencySamples
        ? Math.round(
            this.stats.totalProviderLatencyMs /
              this.stats.providerLatencySamples
          )
        : 0,
    };
  }

  /** Logs counters only. Never pass message text or identifying data here. */
  logCounters() {
    try {
      this.logger?.info?.("[Bot] counters", this.getStats());
    } catch {
      // Logging must never break a chat.
    }
  }

  ensureDay(now = this.now()) {
    const date = getKolkataDateKey(new Date(now));
    if (this.dailyDate !== date) {
      this.dailyDate = date;
      this.dailySessions.clear();
      this.globalModelCalls = 0;
    }
    return date;
  }

  dailySessionKey(userId, now = this.now()) {
    return `${this.ensureDay(now)}:${userId}`;
  }

  getDailySessionCount(userId, now = this.now()) {
    return this.dailySessions.get(this.dailySessionKey(userId, now)) || 0;
  }

  /** Increments the per-user daily session counter, or returns false at cap. */
  consumeDailySession(userId, now = this.now()) {
    const key = this.dailySessionKey(userId, now);
    const count = this.dailySessions.get(key) || 0;
    if (count >= this.config.maxSessionsPerUserPerDay) return false;
    this.dailySessions.set(key, count + 1);
    return true;
  }

  /** Reserves one global model call for today, or returns false at cap. */
  consumeModelCall(now = this.now()) {
    this.ensureDay(now);
    if (this.globalModelCalls >= this.config.globalDailyModelCalls) {
      return false;
    }
    this.globalModelCalls += 1;
    return true;
  }

  // ── Provider health / circuit breaker ─────────────────────────────────────

  /** The providers this service can call, in failover order. */
  getProviders() {
    if (Array.isArray(this.provider)) {
      return this.provider.filter(
        (provider) => provider && typeof provider.generateReply === "function"
      );
    }
    if (
      Array.isArray(this.provider?.providers) &&
      this.provider.providers.length > 0
    ) {
      return this.provider.providers;
    }
    if (this.provider && typeof this.provider.generateReply === "function") {
      return [this.provider];
    }
    return [];
  }

  providerName(provider, index = 0) {
    return provider?.name || (index === 0 ? "primary" : `provider-${index}`);
  }

  getProviderNames() {
    return this.getProviders().map((provider, index) =>
      this.providerName(provider, index)
    );
  }

  getProviderHealth(name) {
    let health = this.providerHealth.get(name);
    if (!health) {
      health = { failures: 0, openUntil: 0 };
      this.providerHealth.set(name, health);
    }
    return health;
  }

  /** True while this provider's circuit is open; lazily closes after cooldown. */
  isProviderOpen(name, now = this.now()) {
    const health = this.getProviderHealth(name);
    if (!health.openUntil) return false;
    if (now < health.openUntil) return true;

    health.openUntil = 0;
    health.failures = 0;
    this.logger?.info?.("[Bot] provider circuit closed", { provider: name });
    return false;
  }

  /** Offers are suppressed only when every configured provider is open. */
  areAllProvidersOpen(now = this.now()) {
    const names = this.getProviderNames();
    if (names.length === 0) return false;
    return names.every((name) => this.isProviderOpen(name, now));
  }

  /** Backwards-compatible alias: true only when every provider is open. */
  isCircuitOpen(now = this.now()) {
    return this.areAllProvidersOpen(now);
  }

  /** Provider failures that indicate overload/outage, not bad output. */
  countsTowardCircuit(err) {
    if (!err) return false;
    if (typeof err.status === "number") {
      return err.status === 429 || (err.status >= 500 && err.status <= 599);
    }
    // Only availability failures count: timeouts and network errors. Truncated,
    // empty/blocked output and output-check rejections must never open the
    // circuit; they still produce a fallback line through the normal path.
    return err.category === "timeout" || err.category === "network";
  }

  recordProviderSuccess(name = null) {
    const target = name || this.getProviderNames()[0] || "primary";
    const health = this.getProviderHealth(target);
    health.failures = 0;
    if (health.openUntil) {
      health.openUntil = 0;
      this.logger?.info?.("[Bot] provider circuit closed", { provider: target });
    }
  }

  /**
   * Records one provider failure. Accepts `(name, err)`; the legacy `(err)`
   * form targets the first configured provider.
   */
  recordProviderFailure(nameOrErr, maybeErr) {
    let name;
    let err;
    if (typeof nameOrErr === "string") {
      name = nameOrErr;
      err = maybeErr;
    } else {
      err = nameOrErr;
      name = this.getProviderNames()[0] || "primary";
    }

    if (!this.countsTowardCircuit(err)) return false;

    const health = this.getProviderHealth(name);
    health.failures += 1;
    if (
      health.failures >= CIRCUIT_FAILURE_THRESHOLD &&
      !health.openUntil
    ) {
      health.openUntil = this.now() + CIRCUIT_OPEN_MS;
      this.stats.circuitOpens += 1;
      this.logger?.warn?.("[Bot] provider circuit open", {
        provider: name,
        failures: health.failures,
        openForMs: CIRCUIT_OPEN_MS,
      });
      return true;
    }
    return false;
  }

  // ── Offer lifecycle ───────────────────────────────────────────────────────

  /**
   * Starts the "bot available" timer for a user who just joined the
   * matchmaking queue.
   *
   * Idempotent: while a session is active, an offer timer is pending, or an
   * offer has already been sent for this queue wait, a repeated enqueue is a
   * no-op. It never ends the session, restarts the timer, or re-offers.
   *
   * @returns {boolean} true only when a new offer timer was actually started
   */
  handleEnqueued(userId) {
    const id = keyFor(userId);
    if (!id || !this.isEnabled()) return false;

    if (
      this.sessions.has(id) ||
      this.offerTimers.has(id) ||
      this.offered.has(id)
    ) {
      return false;
    }

    const delayMs = Math.max(0, this.config.offerDelaySeconds * 1000);
    const timer = setTimeout(() => this.offerIfEligible(id), delayMs);
    timer.unref?.();
    this.offerTimers.set(id, timer);
    return true;
  }

  offerIfEligible(userId) {
    const id = keyFor(userId);
    if (!id) return;
    this.offerTimers.delete(id);

    if (!this.isEnabled()) return;
    if (this.areAllProvidersOpen()) {
      // Every provider is cooling down. Keep the offer pending until the first
      // one reopens instead of dropping it; skip the failing providers at call
      // time without any extra delay.
      const reopenTimes = this.getProviderNames()
        .map((name) => this.getProviderHealth(name).openUntil)
        .filter((value) => value > 0);
      const reopenAt = reopenTimes.length ? Math.min(...reopenTimes) : this.now();
      const retryIn = Math.max(0, reopenAt - this.now());
      const timer = setTimeout(() => this.offerIfEligible(id), retryIn);
      timer.unref?.();
      this.offerTimers.set(id, timer);
      return;
    }
    if (this.offered.has(id)) return;
    if (this.sessions.has(id)) return;
    if (!this.isUserWaiting(id)) return;
    if (
      this.getDailySessionCount(id) >=
      this.config.maxSessionsPerUserPerDay
    ) {
      return;
    }

    this.offered.add(id);
    this.safeEmit(id, "bot:available", { name: BOT_NAME });
    this.logCounters();
  }

  clearOfferTimer(userId) {
    const timer = this.offerTimers.get(userId);
    if (timer) {
      clearTimeout(timer);
      this.offerTimers.delete(userId);
    }
  }

  /**
   * Queue change (match-me self-removal). Clears a pending offer but does not
   * end an active session: match-me immediately re-enqueues, and dequeue +
   * enqueue must not kill a bot chat the user is still in.
   */
  handleDequeued(userId) {
    const id = keyFor(userId);
    if (!id) return;
    this.clearOfferTimer(id);
    this.offered.delete(id);
  }

  /**
   * A genuine queue cancellation (leave-queue, leave-chat, invite accept).
   * Clears the offer and ends any active bot session with reason "cancelled".
   */
  handleQueueCancelled(userId) {
    const id = keyFor(userId);
    if (!id) return;
    this.handleDequeued(id);
    this.endSession(id, "cancelled");
  }

  /** A real match arrived: end the bot immediately so the real flow wins. */
  handleMatched(userId) {
    const id = keyFor(userId);
    if (!id) return;
    this.clearOfferTimer(id);
    this.offered.delete(id);
    this.endSession(id, "match");
  }

  /** All of the user's sockets disconnected. */
  handleAllSocketsDisconnected(userId) {
    const id = keyFor(userId);
    if (!id) return;
    this.clearOfferTimer(id);
    this.offered.delete(id);
    this.endSession(id, "left");
  }

  handleLeave(userId) {
    const id = keyFor(userId);
    if (!id) return;
    this.endSession(id, "left");
  }

  endAll(reason = "disabled") {
    for (const [userId, session] of [...this.sessions]) {
      this.endSession(userId, reason, session);
    }
    for (const userId of [...this.offerTimers.keys()]) {
      this.clearOfferTimer(userId);
    }
    this.offered.clear();
  }

  // ── Session lifecycle ─────────────────────────────────────────────────────

  /**
   * Starts a bot session. The socket handler checks that the user is still in
   * the queue before calling this.
   *
   * @returns {{ok: true, session: object, started: object} | {ok: false, reason: string}}
   */
  startSession(userId) {
    const id = keyFor(userId);
    if (!id) return { ok: false, reason: "disabled" };
    if (!this.isEnabled()) return { ok: false, reason: "disabled" };
    if (this.sessions.has(id)) return { ok: false, reason: "already-started" };

    // Accepting an offer makes the pending offer timer irrelevant.
    this.clearOfferTimer(id);

    if (!this.consumeDailySession(id)) {
      return { ok: false, reason: "limit" };
    }

    const now = this.now();
    const session = {
      userId: id,
      startedAt: now,
      lastActivity: now,
      lastUserMessageAt: null,
      replies: 0,
      // The intro is the first real model turn. Gemini drops leading model
      // turns, so the provider also receives it as a system-instruction note.
      history: [{ role: "model", text: BOT_INTRO }],
      ended: false,
      typing: false,
      // Pending "typing on" timer, its target time, and the time typing
      // actually started for the current turn.
      typingTimer: null,
      typingTimerAt: 0,
      typingStartedAt: 0,
      typingWaiters: [],
      lastFallbackIndex: -1,
      lastClosingIndex: -1,
      failedModelCalls: 0,
      ttlTimer: null,
      processing: false,
      pendingMessages: [],
    };

    this.sessions.set(id, session);
    this.stats.sessionsStarted += 1;
    this.offered.delete(id);
    this.touchSession(session, now);
    this.logCounters();

    return {
      ok: true,
      session,
      started: {
        name: BOT_NAME,
        intro: BOT_INTRO,
        disclosure: buildDisclosure(this.config),
        maxReplies: this.config.maxRepliesPerSession,
      },
    };
  }

  touchSession(session, now = this.now()) {
    session.lastActivity = now;
    if (session.ttlTimer) clearTimeout(session.ttlTimer);

    const ttlMs = this.config.sessionTtlMinutes * 60 * 1000;
    const timer = setTimeout(() => {
      if (!this.isCurrent(session)) return;
      this.endSession(session.userId, "expired", session);
    }, ttlMs);
    timer.unref?.();
    session.ttlTimer = timer;
  }

  isCurrent(session) {
    return (
      !!session &&
      !session.ended &&
      this.sessions.get(session.userId) === session
    );
  }

  endSession(userId, reason, session = this.sessions.get(keyFor(userId))) {
    const id = keyFor(userId);
    if (!session || session.ended) return false;

    session.ended = true;
    if (session.ttlTimer) {
      clearTimeout(session.ttlTimer);
      session.ttlTimer = null;
    }
    if (this.sessions.get(id) === session) this.sessions.delete(id);

    // A session that has ended never processes another turn: release any
    // callers waiting in the queue so nothing resolves after the end event.
    const queued = session.pendingMessages?.splice(0) || [];
    for (const entry of queued) entry.resolve({ status: "discarded" });

    // Stop a pending typing-on timer and release any turn waiting for it.
    this.clearTypingTimer(session);

    if (session.typing) {
      session.typing = false;
      this.safeEmit(id, "bot:typing", { on: false });
    }
    this.safeEmit(id, "bot:ended", { reason });
    return true;
  }

  // ── Chat ──────────────────────────────────────────────────────────────────

  addHistory(session, role, text) {
    session.history.push({ role, text });
    const limit = this.config.historyLimit;
    if (session.history.length > limit) {
      session.history.splice(0, session.history.length - limit);
    }
  }

  /**
   * Removes the user turn just added for a failed model call when no real
   * model reply followed it, so history only holds real exchanges.
   */
  removePendingUserHistory(session, text) {
    const last = session.history[session.history.length - 1];
    if (last && last.role === "user" && last.text === text) {
      session.history.pop();
    }
  }

  nextFallback(session) {
    const text = pickFallbackReply(session.lastFallbackIndex, this.random);
    session.lastFallbackIndex = FALLBACK_REPLIES.indexOf(text);
    return text;
  }

  nextClosing(session) {
    const text = pickClosingReply(session.lastClosingIndex, this.random);
    session.lastClosingIndex = CLOSING_REPLIES.indexOf(text);
    return text;
  }

  // ── Typing indicator ──────────────────────────────────────────────────────

  /** Turns typing on once for the current continuous typing period. */
  startTyping(session) {
    if (!this.isCurrent(session) || session.typing) return;
    session.typing = true;
    session.typingStartedAt = this.now();
    this.safeEmit(session.userId, "bot:typing", { on: true });
    this.resolveTypingWaiters(session);
  }

  resolveTypingWaiters(session) {
    const waiters = session.typingWaiters?.splice(0) || [];
    for (const resolve of waiters) resolve();
  }

  clearTypingTimer(session) {
    if (session.typingTimer) {
      clearTimeout(session.typingTimer);
      session.typingTimer = null;
    }
    session.typingTimerAt = 0;
    this.resolveTypingWaiters(session);
  }

  /**
   * Schedules typing-on for a target time. A later pending target is kept; an
   * earlier one is pushed out to the new target. Never emits a duplicate
   * typing-on.
   */
  scheduleTypingAt(session, target, now = this.now()) {
    if (!this.isCurrent(session) || session.typing) return;

    if (session.typingTimer) {
      if (session.typingTimerAt >= target) return;
      clearTimeout(session.typingTimer);
      session.typingTimer = null;
    }

    const delay = Math.max(0, target - now);
    session.typingTimerAt = target;

    if (delay === 0) {
      session.typingTimerAt = 0;
      this.startTyping(session);
      return;
    }

    const timer = setTimeout(() => {
      session.typingTimer = null;
      session.typingTimerAt = 0;
      this.startTyping(session);
      // startTyping is a no-op when the session ended; still release waiters.
      this.resolveTypingWaiters(session);
    }, delay);
    timer.unref?.();
    session.typingTimer = timer;
  }

  /** Schedules typing one second after the user's latest message. */
  scheduleTypingStart(session, now = this.now()) {
    const target = Math.max(
      (session.lastUserMessageAt ?? now) + this.typingStartDelayMs,
      now
    );
    this.scheduleTypingAt(session, target, now);
  }

  /**
   * Prepares typing for a turn. When typing is already on from the previous
   * turn it stays continuous, but the next reply still respects its own
   * one-second floor.
   */
  beginTurnTyping(session, userMessageAt, turnStartedAt) {
    if (!this.isCurrent(session)) return;
    const target = Math.max(
      (userMessageAt ?? turnStartedAt) + this.typingStartDelayMs,
      turnStartedAt
    );

    if (session.typing) {
      session.typingStartedAt = target;
      return;
    }
    this.scheduleTypingAt(session, target, turnStartedAt);
  }

  /** Resolves once typing is on, or immediately when the session ended. */
  waitForTyping(session) {
    if (!this.isCurrent(session) || session.typing) return Promise.resolve();
    if (!session.typingTimer) this.scheduleTypingStart(session);
    if (session.typing) return Promise.resolve();
    return new Promise((resolve) => {
      session.typingWaiters.push(resolve);
    });
  }

  safeEmit(userId, event, payload) {
    try {
      this.emitToUser(userId, event, payload);
    } catch (err) {
      // Never log message text; a delivery failure is just a counter.
      this.logger?.warn?.("[Bot] emit failed", {
        event,
        category: classifyProviderError(err),
      });
    }
  }

  /**
   * Waits for the typing indicator (one second after the user's message),
   * then the length-based typing delay, then emits bot:message and turns
   * typing off unless the next queued turn starts immediately.
   *
   * `record: false` keeps scripted safety/limit replies out of the model
   * history, so the model never sees the text that triggered them.
   * `count: false` keeps scripted safety replies out of the reply cap.
   * `final: true` always turns typing off after the message.
   *
   * @returns {Promise<boolean>} true when the message was delivered
   */
  async deliver(
    session,
    text,
    { record = true, count = true, final = false } = {}
  ) {
    if (!this.isCurrent(session)) return false;

    await this.waitForTyping(session);
    if (!this.isCurrent(session)) return false;

    const typingStartedAt = session.typingStartedAt ?? this.now();
    const target = typingStartedAt + Math.max(0, this.typingDelay(text));
    const wait = target - this.now();
    if (wait > 0) await this.sleep(wait);

    // The match/leave may have happened while "typing". Discard the reply.
    if (!this.isCurrent(session)) return false;

    this.safeEmit(session.userId, "bot:message", {
      id: randomUUID(),
      text,
    });

    // Keep typing on across an immediately queued turn. A final reply always
    // turns it off.
    const hasQueuedTurn = (session.pendingMessages?.length || 0) > 0;
    if (final || !hasQueuedTurn) {
      if (session.typing) {
        session.typing = false;
        this.safeEmit(session.userId, "bot:typing", { on: false });
      }
    }

    if (count) session.replies += 1;
    this.stats.repliesSent += 1;
    if (record) this.addHistory(session, "model", text);
    this.touchSession(session);
    this.logCounters();
    return true;
  }

  /** Local-only output-check diagnostics. Never runs when BOT_DEBUG is off. */
  logOutputCheck(checked) {
    if (!this.config?.debug) return;
    try {
      this.logger?.info?.("[Bot] output check", {
        model: this.config.model,
        accepted: checked.ok,
        rejected: checked.ok ? null : checked.reason,
      });
    } catch {
      // Debug logging must never affect a reply.
    }
  }

  /**
   * Handles one accepted user message. Returns a small status object so tests
   * and callers can observe whether the model or a fallback was used.
   *
   * Processing is serialized per session. The queue is drained on a microtask,
   * so messages that arrive in the same tick are coalesced before the first
   * model call starts; later arrivals wait for the current reply and then
   * become a single joined user turn.
   */
  async handleUserMessage(userId, rawText) {
    const id = keyFor(userId);
    const session = this.sessions.get(id);

    if (!this.isEnabled() || !session || session.ended) {
      return { status: "no-session" };
    }

    const now = this.now();
    if (
      session.lastUserMessageAt != null &&
      now - session.lastUserMessageAt < this.config.minMessageIntervalMs
    ) {
      return { status: "rate-limited" };
    }

    const text =
      typeof rawText === "string"
        ? rawText.trim().slice(0, MAX_CONTENT_LENGTH)
        : "";
    if (!text) return { status: "empty" };

    session.lastUserMessageAt = now;
    this.touchSession(session, now);

    // Start the one-second typing timer as soon as the message is accepted.
    // A message that arrives during an in-flight turn is queued; its own turn
    // starts typing after the current reply.
    if (!session.processing) {
      this.scheduleTypingStart(session, now);
    }

    return this.enqueueMessage(session, text, now);
  }

  /** Adds one accepted message to the session queue and starts draining it. */
  enqueueMessage(session, text, at = this.now()) {
    return new Promise((resolve) => {
      session.pendingMessages.push({ text, at, resolve });

      if (session.processing) return;

      session.processing = true;
      Promise.resolve()
        .then(() => this.drainSession(session))
        .catch(() => {
          // drainSession resolves its own waiters; this is only a safety net.
        });
    });
  }

  /**
   * Processes queued messages one turn at a time. Every message that has
   * accumulated since the previous reply is joined into one user turn, so it
   * costs one model call and one reply.
   */
  async drainSession(session) {
    try {
      while (this.isCurrent(session) && session.pendingMessages.length > 0) {
        const batch = session.pendingMessages.splice(0);
        const text = batch.map((entry) => entry.text).join("\n");
        const userMessageAt = batch.reduce(
          (latest, entry) => Math.max(latest, entry.at ?? latest),
          0
        );
        const turnStartedAt = this.now();

        let result;
        try {
          result = await this.processTurn(session, text, {
            userMessageAt,
            turnStartedAt,
          });
        } catch {
          result = { status: "error" };
        }

        for (const entry of batch) entry.resolve(result);
      }
    } finally {
      session.processing = false;

      // The session may have ended with messages still queued.
      const remaining = session.pendingMessages.splice(0);
      for (const entry of remaining) entry.resolve({ status: "discarded" });

      // A turn abandoned by an unexpected error must not leave typing stuck on.
      if (this.isCurrent(session) && session.typing) {
        this.clearTypingTimer(session);
        session.typing = false;
        this.safeEmit(session.userId, "bot:typing", { on: false });
      }
    }
  }

  /** Runs one coalesced user turn through safety checks and the provider. */
  async processTurn(
    session,
    text,
    { userMessageAt = this.now(), turnStartedAt = this.now() } = {}
  ) {
    const id = session.userId;

    // Typing starts one second after the latest user message. The model call
    // below runs concurrently with this timer.
    this.beginTurnTyping(session, userMessageAt, turnStartedAt);

    // Crisis: fixed message, no model call, session stays open. The text must
    // never reach the model through later history. It does not count toward
    // the reply cap and never triggers a closure.
    if (containsCrisisLanguage(text)) {
      await this.deliver(session, CRISIS_REPLY, {
        record: false,
        count: false,
      });
      return { status: "crisis" };
    }

    // Profanity: fixed line, no model call. Local filter only. It does not
    // count toward the reply cap and never triggers a closure.
    if (containsProfanity(text)) {
      await this.deliver(session, PROFANITY_REPLY, {
        record: false,
        count: false,
      });
      return { status: "profanity" };
    }

    this.addHistory(session, "user", text);

    const maxReplies = this.config.maxRepliesPerSession;
    const remaining = maxReplies - session.replies;
    // The next reply is the last allowed one; two replies remain before that.
    const isClosing = remaining <= 1;
    const isWindDown = remaining === 2;

    let replyText = null;
    let usedFallback = false;
    let failedModelCall = false;
    let closingFallback = false;

    // Every provider open, or the global cap reached: skip the model and use a
    // neutral line. An all-open circuit still counts as a failed turn for the
    // session; a global daily cap is an intentional limit and does not.
    const providersOpen = this.areAllProvidersOpen();
    if (!providersOpen && this.consumeModelCall(this.now())) {
      const startedAt = Date.now();
      try {
        const history = session.history
          .slice(-this.config.historyLimit)
          .map((entry) => ({
            role: entry.role,
            text: entry.text.slice(0, HISTORY_MESSAGE_MAX_CHARS),
          }));

        // Wind-down and closing instructions apply to this call only.
        let systemPrompt = SYSTEM_PROMPT;
        if (isClosing) {
          systemPrompt = `${systemPrompt}\n\n${CLOSING_INSTRUCTION}`;
        } else if (isWindDown) {
          systemPrompt = `${systemPrompt}\n\n${WIND_DOWN_INSTRUCTION}`;
        }

        replyText = await this.generateWithFailover({
          systemPrompt,
          history,
          historyLimit: this.config.historyLimit,
          intro: BOT_INTRO,
        });
      } catch (err) {
        failedModelCall = true;
        this.stats.providerErrors += 1;
        this.logger?.warn?.("[Bot] provider error", {
          category: classifyProviderError(err),
        });
      } finally {
        this.stats.totalProviderLatencyMs += Date.now() - startedAt;
        this.stats.providerLatencySamples += 1;
      }
    } else {
      usedFallback = true;
      if (providersOpen) failedModelCall = true;
    }

    // A match/leave/TTL may have ended the session while the provider worked.
    if (!this.isCurrent(session)) return { status: "discarded" };

    if (typeof replyText === "string") {
      const checked = prepareBotReply(replyText);
      this.logOutputCheck(checked);

      // A closing reply must not ask a question, even when it passes the
      // normal output checks.
      if (checked.ok && !(isClosing && checked.text.includes("?"))) {
        replyText = checked.text;
      } else {
        // Never send a reply that failed the safety/output checks.
        replyText = null;
        usedFallback = true;
        if (isClosing) {
          closingFallback = true;
        } else {
          failedModelCall = true;
        }
      }
    } else {
      if (!usedFallback) failedModelCall = true;
      replyText = null;
      usedFallback = true;
      if (isClosing) closingFallback = true;
    }

    // Closing turn: deliver a closing line, then end the session. A failed or
    // rejected model reply is replaced by a canned closure.
    if (isClosing) {
      if (!replyText) {
        replyText = this.nextClosing(session);
        closingFallback = true;
        usedFallback = true;
      }

      // Canned closures and the triggering text are never stored.
      if (closingFallback) this.removePendingUserHistory(session, text);

      const delivered = await this.deliver(session, replyText, {
        record: !closingFallback,
        count: true,
        final: true,
      });
      if (!delivered) return { status: "discarded" };

      // Let the closing message sit for a moment before the session ends. A
      // match or leave during this wait wins and the end becomes a no-op.
      await this.sleep(CLOSING_END_DELAY_MS);
      if (!this.isCurrent(session)) return { status: "discarded" };
      this.endSession(id, "limit", session);

      return { status: closingFallback ? "fallback" : "reply" };
    }

    // A fallback turn has no real model reply, so drop the pending user turn.
    // Canned fallback lines are never added to history either.
    if (usedFallback) this.removePendingUserHistory(session, text);

    if (failedModelCall) {
      session.failedModelCalls += 1;

      // Only five consecutive failed turns end the chat. Earlier failures get
      // one neutral line and the session stays open. The nap line is not model
      // history, and it is not followed by a random fallback.
      if (session.failedModelCalls >= NAP_FAILURE_THRESHOLD) {
        const delivered = await this.deliver(session, NAP_REPLY, {
          record: false,
          count: false,
          final: true,
        });
        if (delivered) this.endSession(id, "limit", session);
        return { status: "nap" };
      }
    } else if (replyText) {
      // A successful model call clears the consecutive-failure streak.
      session.failedModelCalls = 0;
    }

    if (!replyText) {
      replyText = this.nextFallback(session);
      usedFallback = true;
    }

    if (usedFallback) this.stats.fallbacksUsed += 1;

    const delivered = await this.deliver(session, replyText, {
      record: !usedFallback,
      count: true,
    });
    if (!delivered) return { status: "discarded" };

    return { status: usedFallback ? "fallback" : "reply" };
  }

  /**
   * Calls providers in failover order, skipping open ones. Each attempt gets at
   * most PROVIDER_ATTEMPT_TIMEOUT_MS, while the whole chain stays inside
   * BOT_TIMEOUT_MS.
   *
   * @param {{ systemPrompt: string, history: Array<{ role: string, text: string }> }} input
   * @returns {Promise<string>}
   */
  async generateWithFailover(input) {
    const providers = this.getProviders();
    if (providers.length === 0) {
      throw new BotProviderError("No bot provider is configured", {
        category: "unavailable",
      });
    }

    const deadline = this.now() + this.config.timeoutMs;
    let lastError = null;

    for (let index = 0; index < providers.length; index += 1) {
      const provider = providers[index];
      const name = this.providerName(provider, index);

      if (this.isProviderOpen(name)) continue;

      const remaining = deadline - this.now();
      if (remaining <= 0) break;

      try {
        const reply = await provider.generateReply(input, {
          timeoutMs: remaining,
          attemptTimeoutMs: Math.min(
            this.config.attemptTimeoutMs ?? PROVIDER_ATTEMPT_TIMEOUT_MS,
            remaining
          ),
        });
        this.recordProviderSuccess(name);
        return reply;
      } catch (err) {
        lastError = err;
        this.recordProviderFailure(name, err);
      }
    }

    if (lastError) throw lastError;
    throw new BotProviderError("All bot providers are unavailable", {
      category: "unavailable",
    });
  }
}

let defaultProvider = null;
if (botConfig.enabled) {
  try {
    defaultProvider = createProvider(botConfig);
  } catch {
    console.error(
      "[Bot] Provider initialization failed; the bot is disabled."
    );
  }
}

const defaultBotService = new BotService({
  config: botConfig,
  provider: defaultProvider,
});

export default defaultBotService;
