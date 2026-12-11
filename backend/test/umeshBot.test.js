import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

import { loadBotConfig, getKolkataDateKey } from "../src/config/bot.js";
import {
  BOT_DISCLOSURE_GOOGLE,
  BOT_DISCLOSURE_WITH_GROQ,
  BOT_INTRO,
  BotService,
  CIRCUIT_OPEN_MS,
  CLOSING_END_DELAY_MS,
  CLOSING_INSTRUCTION,
  CLOSING_REPLIES,
  CRISIS_REPLY,
  FALLBACK_REPLIES,
  HISTORY_MESSAGE_MAX_CHARS,
  NAP_REPLY,
  PROFANITY_REPLY,
  TYPING_START_DELAY_MS,
  WIND_DOWN_INSTRUCTION,
  buildDisclosure,
  pickFallbackReply,
} from "../src/bot/botService.js";
import {
  containsBlockedPhrase,
  containsCrisisLanguage,
  prepareBotReply,
} from "../src/bot/safety.js";
import {
  BotProviderError,
  createGeminiProvider,
  thinkingConfigForModel,
} from "../src/bot/providers/gemini.js";
import {
  createGroqProvider,
  toGroqMessages,
} from "../src/bot/providers/groq.js";
import { createProvider } from "../src/bot/providers/index.js";
import Conversation from "../src/models/Conversation.js";
import Message from "../src/models/Message.js";

const makeConfig = (overrides = {}) =>
  loadBotConfig({
    BOT_ENABLED: "true",
    BOT_PROVIDER: "gemini",
    GEMINI_API_KEY: "test-key",
    BOT_MODEL: "gemini-2.5-flash",
    BOT_FALLBACK_MODEL: "",
    BOT_FALLBACK_PROVIDER: "",
    GROQ_API_KEY: "",
    GROQ_MODEL: "",
    BOT_OFFER_DELAY_SECONDS: "0.02",
    BOT_MAX_REPLIES_PER_SESSION: "12",
    BOT_HISTORY_LIMIT: "24",
    BOT_MAX_SESSIONS_PER_USER_PER_DAY: "5",
    BOT_MIN_MESSAGE_INTERVAL_MS: "0",
    BOT_GLOBAL_DAILY_MODEL_CALLS: "500",
    BOT_TIMEOUT_MS: "25000",
    BOT_ATTEMPT_TIMEOUT_MS: "10000",
    BOT_SESSION_TTL_MINUTES: "30",
    BOT_MAX_OUTPUT_TOKENS: "1024",
    BOT_THINKING_LEVEL: "minimal",
    ...overrides,
  });

const makeNamedProvider = (name, behavior) => {
  const provider = {
    name,
    calls: 0,
    async generateReply(...args) {
      provider.calls += 1;
      return behavior(...args);
    },
  };
  return provider;
};

const makeService = (configOverrides = {}, providerOverrides = {}) => {
  const events = [];
  const provider = {
    calls: 0,
    async generateReply() {
      provider.calls += 1;
      return "sheri, continue";
    },
    ...providerOverrides,
  };

  const service = new BotService({
    config: makeConfig(configOverrides),
    provider,
    emit: (userId, event, payload) =>
      events.push({ userId, event, payload }),
    typingDelay: () => 0,
    typingStartDelayMs: 0,
    sleep: () => Promise.resolve(),
    random: () => 0,
    logger: { info() {}, warn() {} },
  });

  return { service, provider, events };
};

// Keeps the real one-second typing start and real setTimeout-based sleep so
// fake-timer tests can observe the indicator timing.
const makeTimedService = (
  configOverrides = {},
  providerOverrides = {},
  serviceOverrides = {}
) => {
  const events = [];
  const provider = {
    calls: 0,
    async generateReply() {
      provider.calls += 1;
      return "sheri, continue";
    },
    ...providerOverrides,
  };

  const service = new BotService({
    config: makeConfig(configOverrides),
    provider,
    emit: (userId, event, payload) =>
      events.push({ userId, event, payload, at: Date.now() }),
    random: () => 0,
    logger: { info() {}, warn() {} },
    ...serviceOverrides,
  });

  return { service, provider, events };
};

const typingEvents = (events, on = true) =>
  events.filter(
    (entry) => entry.event === "bot:typing" && entry.payload.on === on
  );

const flush = () => new Promise((resolve) => setImmediate(resolve));

const messages = (events) =>
  events.filter((entry) => entry.event === "bot:message");

const ended = (events) =>
  events.filter((entry) => entry.event === "bot:ended");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const geminiOk = (text) => ({
  ok: true,
  async json() {
    return { candidates: [{ content: { parts: [{ text }] } }] };
  },
});

const groqOk = (text, finishReason = "stop") => ({
  ok: true,
  async json() {
    return {
      choices: [
        { finish_reason: finishReason, message: { content: text } },
      ],
    };
  },
});

test("bot is not offered before the delay and is offered after it", async () => {
  const { service, events } = makeService({ BOT_OFFER_DELAY_SECONDS: "0.06" });

  service.handleEnqueued("queue-user");
  await wait(20);
  assert.equal(events.filter((e) => e.event === "bot:available").length, 0);

  await wait(70);
  const offers = events.filter((e) => e.event === "bot:available");
  assert.equal(offers.length, 1);
  assert.equal(offers[0].payload.name, "Umesh");

  // A second timer fire must not repeat the offer during the same wait.
  await wait(70);
  assert.equal(events.filter((e) => e.event === "bot:available").length, 1);
});

test("bot is not offered when BOT_ENABLED is false", async () => {
  const { service, events } = makeService({
    BOT_ENABLED: "false",
    BOT_OFFER_DELAY_SECONDS: "0.01",
  });

  assert.equal(service.handleEnqueued("queue-user"), false);
  await wait(40);
  assert.equal(events.length, 0);

  const result = service.startSession("queue-user");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "disabled");
});

test("repeated enqueue is idempotent for a pending timer, an offer and a session", async () => {
  const { service, events } = makeService({ BOT_OFFER_DELAY_SECONDS: "0.05" });

  // Pending timer: the second enqueue must not replace or restart it.
  assert.equal(service.handleEnqueued("enq-user"), true);
  const originalTimer = service.offerTimers.get("enq-user");
  assert.equal(service.handleEnqueued("enq-user"), false);
  assert.equal(service.offerTimers.get("enq-user"), originalTimer);

  await wait(70);
  const offers = () =>
    events.filter(
      (e) => e.event === "bot:available" && e.userId === "enq-user"
    );
  assert.equal(offers().length, 1);

  // Already offered and still waiting: no second offer.
  assert.equal(service.handleEnqueued("enq-user"), false);
  await wait(70);
  assert.equal(offers().length, 1);

  // Active session: no timer, no offer, no session end.
  service.startSession("enq-user");
  assert.equal(service.handleEnqueued("enq-user"), false);
  assert.equal(service.sessions.has("enq-user"), true);
  await wait(70);
  assert.equal(offers().length, 1);
  assert.equal(
    events.filter(
      (e) => e.event === "bot:ended" && e.userId === "enq-user"
    ).length,
    0
  );
});

test("dequeue followed by enqueue keeps an active session alive", async () => {
  const { service, events } = makeService({ BOT_OFFER_DELAY_SECONDS: "0.01" });

  service.startSession("reenqueue-user");
  service.handleDequeued("reenqueue-user");
  service.handleEnqueued("reenqueue-user");

  assert.equal(service.sessions.has("reenqueue-user"), true);
  assert.equal(service.offerTimers.has("reenqueue-user"), false);

  await wait(40);
  assert.equal(
    events.filter(
      (e) =>
        e.event === "bot:available" && e.userId === "reenqueue-user"
    ).length,
    0
  );
  assert.equal(
    events.filter(
      (e) => e.event === "bot:ended" && e.userId === "reenqueue-user"
    ).length,
    0
  );

  // A real queue cancellation still ends the session.
  service.handleQueueCancelled("reenqueue-user");
  assert.equal(service.sessions.has("reenqueue-user"), false);
  assert.ok(
    events.some(
      (e) =>
        e.event === "bot:ended" &&
        e.userId === "reenqueue-user" &&
        e.payload.reason === "cancelled"
    )
  );
});

test("missing key or model keeps the bot disabled", () => {
  const noKey = makeConfig({ GEMINI_API_KEY: "" });
  assert.equal(noKey.enabled, false);
  assert.match(noKey.configError, /GEMINI_API_KEY/);

  const noModel = makeConfig({ BOT_MODEL: "" });
  assert.equal(noModel.enabled, false);
  assert.match(noModel.configError, /BOT_MODEL/);
});

test("a match ends the session and discards an in-flight reply", async () => {
  let releaseProvider;
  let providerStarted;
  const started = new Promise((resolve) => {
    providerStarted = resolve;
  });

  const { service, events } = makeService(
    {},
    {
      generateReply: () =>
        new Promise((resolve) => {
          releaseProvider = resolve;
          providerStarted();
        }),
    }
  );

  service.startSession("user-1");
  const pending = service.handleUserMessage("user-1", "hello");

  await started;
  service.handleMatched("user-1");

  assert.ok(ended(events).some((entry) => entry.payload.reason === "match"));
  assert.equal(messages(events).length, 0);

  releaseProvider("this late reply must never be sent");
  const result = await pending;

  assert.equal(result.status, "discarded");
  assert.equal(messages(events).length, 0);
  assert.equal(service.sessions.has("user-1"), false);
});

test("provider error and timeout use fallbacks and never throw", async () => {
  for (const error of [
    new Error("boom"),
    Object.assign(new Error("timed out"), {
      name: "AbortError",
      category: "timeout",
    }),
  ]) {
    const { service, provider, events } = makeService(
      {},
      {
        generateReply: async () => {
          provider.calls += 1;
          throw error;
        },
      }
    );

    service.startSession(error.message);
    await assert.doesNotReject(
      service.handleUserMessage(error.message, "hello")
    );

    assert.equal(provider.calls > 0, true);
    assert.equal(messages(events).length, 1);
    assert.ok(FALLBACK_REPLIES.includes(messages(events)[0].payload.text));
    assert.equal(service.getStats().providerErrors, 1);
    assert.equal(service.getStats().fallbacksUsed, 1);
  }
});

test("blocked and profane model output is replaced by a fallback", async () => {
  for (const badReply of ["aarum varilla, chill", "fuck you", ""]) {
    const { service, events } = makeService(
      {},
      { generateReply: async () => badReply }
    );

    service.startSession("output-user");
    const result = await service.handleUserMessage("output-user", "hello");

    assert.equal(result.status, "fallback");
    const text = messages(events)[0].payload.text;
    assert.ok(FALLBACK_REPLIES.includes(text));
    assert.equal(containsBlockedPhrase(text), false);
  }
});

test("crisis input skips the model and keeps the session open", async () => {
  const { service, provider, events } = makeService();

  service.startSession("crisis-user");
  const result = await service.handleUserMessage(
    "crisis-user",
    "sometimes I feel like I want to die"
  );

  assert.equal(result.status, "crisis");
  assert.equal(provider.calls, 0);
  assert.equal(messages(events)[0].payload.text, CRISIS_REPLY);
  assert.equal(service.sessions.has("crisis-user"), true);
});

test("profane input skips the model", async () => {
  const { service, provider, events } = makeService();

  service.startSession("profane-user");
  const result = await service.handleUserMessage("profane-user", "fuck this");

  assert.equal(result.status, "profanity");
  assert.equal(provider.calls, 0);
  assert.equal(messages(events)[0].payload.text, PROFANITY_REPLY);
});

test("reply cap, daily session cap, global call cap and interval are enforced", async () => {
  // Reply cap: the last allowed reply is the closing turn and ends the chat.
  {
    const { service, provider, events } = makeService({
      BOT_MAX_REPLIES_PER_SESSION: "2",
    });
    service.startSession("cap-user");
    assert.equal((await service.handleUserMessage("cap-user", "one")).status, "reply");
    assert.equal((await service.handleUserMessage("cap-user", "two")).status, "reply");
    assert.equal(provider.calls, 2);
    assert.ok(ended(events).some((entry) => entry.payload.reason === "limit"));
    assert.equal(service.sessions.has("cap-user"), false);
    assert.equal(
      (await service.handleUserMessage("cap-user", "three")).status,
      "no-session"
    );
  }

  // Daily session cap.
  {
    const { service } = makeService({
      BOT_MAX_SESSIONS_PER_USER_PER_DAY: "1",
    });
    assert.equal(service.startSession("daily-user").ok, true);
    service.handleLeave("daily-user");
    const second = service.startSession("daily-user");
    assert.equal(second.ok, false);
    assert.equal(second.reason, "limit");
  }

  // Global daily model call cap.
  {
    const { service, provider, events } = makeService({
      BOT_GLOBAL_DAILY_MODEL_CALLS: "1",
    });
    service.startSession("global-user");
    assert.equal(
      (await service.handleUserMessage("global-user", "one")).status,
      "reply"
    );
    assert.equal(
      (await service.handleUserMessage("global-user", "two")).status,
      "fallback"
    );
    assert.equal(provider.calls, 1);
    assert.equal(service.getStats().globalModelCalls, 1);
    assert.ok(FALLBACK_REPLIES.includes(messages(events)[1].payload.text));
  }

  // Minimum message interval.
  {
    const { service, provider, events } = makeService({
      BOT_MIN_MESSAGE_INTERVAL_MS: "60000",
    });
    service.startSession("fast-user");
    assert.equal(
      (await service.handleUserMessage("fast-user", "first")).status,
      "reply"
    );
    assert.equal(
      (await service.handleUserMessage("fast-user", "second")).status,
      "rate-limited"
    );
    assert.equal(provider.calls, 1);
    assert.equal(messages(events).length, 1);
  }
});

test("history sent to the provider is truncated to 500 characters per message", async () => {
  let receivedHistory;
  const { service } = makeService(
    {},
    {
      generateReply: async ({ history }) => {
        receivedHistory = history;
        return "sheri, continue";
      },
    }
  );

  service.startSession("long-history-user");
  await service.handleUserMessage("long-history-user", "a".repeat(1000));

  const lastUserMessage = receivedHistory
    .filter((entry) => entry.role === "user")
    .at(-1);

  assert.equal(lastUserMessage.text.length, HISTORY_MESSAGE_MAX_CHARS);
  assert.equal(HISTORY_MESSAGE_MAX_CHARS, 500);
  // The stored in-memory history is not mutated by outbound truncation.
  const storedUser = service.sessions
    .get("long-history-user")
    .history.find((entry) => entry.role === "user");
  assert.equal(storedUser.text.length, 1000);
});

test("safety helpers catch crisis, blocked phrases, markdown and length", () => {
  assert.equal(containsCrisisLanguage("enikku marikkanam"), true);
  assert.equal(containsCrisisLanguage("I want to die"), true);
  assert.equal(containsCrisisLanguage("I ate a diet"), false);
  assert.equal(containsBlockedPhrase("no one will come here"), true);
  assert.equal(containsBlockedPhrase("aarum varilla"), true);

  const cleaned = prepareBotReply("- **hello** there");
  assert.deepEqual(cleaned, { ok: true, text: "hello there" });
  assert.equal(prepareBotReply("x".repeat(241)).ok, false);
  assert.equal(prepareBotReply("dead app").ok, false);
});

test("typing starts one second after the user message and a fast reply waits for the typing delay", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const { service, events } = makeTimedService(
      {},
      { generateReply: async () => "hello" },
      { typingDelay: () => 500 }
    );
    service.startSession("typing-start-user");
    const pending = service.handleUserMessage("typing-start-user", "hi");

    await flush();
    t.mock.timers.tick(999);
    assert.equal(typingEvents(events).length, 0, "typing must not start early");
    assert.equal(messages(events).length, 0);

    t.mock.timers.tick(1);
    await flush();
    assert.equal(typingEvents(events).length, 1);
    const startedAt = typingEvents(events)[0].at;
    assert.equal(startedAt, TYPING_START_DELAY_MS);

    t.mock.timers.tick(499);
    assert.equal(messages(events).length, 0, "reply waits for the typing delay");
    t.mock.timers.tick(1);
    await pending;

    assert.equal(messages(events).length, 1);
    assert.equal(messages(events)[0].at - startedAt, 500);
    assert.equal(typingEvents(events, false).length, 1);
  } finally {
    t.mock.timers.reset();
  }
});

test("a slow model reply keeps typing on until delivery with no duplicate typing-on", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const { service, events } = makeTimedService(
      {},
      {
        generateReply: () =>
          new Promise((resolve) =>
            setTimeout(() => resolve("slow reply"), 2000)
          ),
      },
      { typingDelay: () => 500 }
    );
    service.startSession("slow-typing-user");
    const pending = service.handleUserMessage("slow-typing-user", "hi");

    await flush();
    t.mock.timers.tick(TYPING_START_DELAY_MS);
    await flush();
    assert.equal(typingEvents(events).length, 1);
    assert.equal(messages(events).length, 0);

    t.mock.timers.tick(999); // t=1999, the model is still running
    await flush();
    assert.equal(typingEvents(events).length, 1, "no duplicate typing-on");
    assert.equal(typingEvents(events, false).length, 0, "typing stays on");
    assert.equal(messages(events).length, 0);

    t.mock.timers.tick(1); // the model resolves at t=2000
    await pending;

    assert.equal(typingEvents(events).length, 1);
    assert.equal(messages(events).length, 1);
    assert.equal(messages(events)[0].at, 2000);
    assert.equal(typingEvents(events, false).length, 1);
  } finally {
    t.mock.timers.reset();
  }
});

test("queued messages keep the typing indicator continuous across the batch", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    let releaseFirst;
    let firstStarted;
    const firstStartedPromise = new Promise((resolve) => {
      firstStarted = resolve;
    });
    let calls = 0;

    const { service, events } = makeTimedService(
      {},
      {
        generateReply: async () => {
          calls += 1;
          if (calls === 1) {
            firstStarted();
            await new Promise((resolve) => {
              releaseFirst = resolve;
            });
            return "first reply";
          }
          return "second reply";
        },
      },
      { typingDelay: () => 0 }
    );

    service.startSession("queued-typing-user");
    const first = service.handleUserMessage("queued-typing-user", "one");
    await flush();
    t.mock.timers.tick(TYPING_START_DELAY_MS);
    await flush();
    assert.equal(typingEvents(events).length, 1);

    // The second message arrives while the first reply is still in progress.
    const second = service.handleUserMessage("queued-typing-user", "two");
    await firstStartedPromise;
    t.mock.timers.tick(500);
    assert.equal(typingEvents(events, false).length, 0);

    releaseFirst();
    await flush();

    // The first message was delivered, but typing stays on for the queued turn.
    assert.equal(messages(events).length, 1);
    assert.equal(typingEvents(events, false).length, 0);
    assert.equal(typingEvents(events).length, 1);

    // The queued turn starts at max(second message + 1s, now) = t=2000.
    t.mock.timers.tick(499);
    await flush();
    assert.equal(messages(events).length, 1);
    t.mock.timers.tick(1);
    await Promise.all([first, second]);

    assert.equal(messages(events).length, 2);
    assert.equal(typingEvents(events).length, 1);
    assert.equal(typingEvents(events, false).length, 1);
  } finally {
    t.mock.timers.reset();
  }
});

test("crisis and profanity replies do not count toward the cap and never close the chat", async () => {
  const { service, events } = makeService({ BOT_MAX_REPLIES_PER_SESSION: "1" });
  service.startSession("safety-cap-user");

  assert.equal(
    (await service.handleUserMessage("safety-cap-user", "I want to die")).status,
    "crisis"
  );
  assert.equal(
    (await service.handleUserMessage("safety-cap-user", "fuck this")).status,
    "profanity"
  );

  const session = service.sessions.get("safety-cap-user");
  assert.equal(session.replies, 0);
  assert.equal(session.ended, false);
  assert.equal(ended(events).length, 0);
  assert.equal(messages(events).length, 2);
  assert.equal(messages(events)[0].payload.text, CRISIS_REPLY);
  assert.equal(messages(events)[1].payload.text, PROFANITY_REPLY);
});

test("wind-down text is added exactly when two replies remain", async () => {
  const prompts = [];
  const { service } = makeService(
    { BOT_MAX_REPLIES_PER_SESSION: "4" },
    {
      generateReply: async ({ systemPrompt }) => {
        prompts.push(systemPrompt);
        return `reply ${prompts.length}`;
      },
    }
  );

  service.startSession("winddown-user");
  for (let turn = 1; turn <= 3; turn += 1) {
    assert.equal(
      (await service.handleUserMessage("winddown-user", `message ${turn}`))
        .status,
      "reply"
    );
  }

  assert.equal(prompts.length, 3);
  assert.equal(prompts[0].includes(WIND_DOWN_INSTRUCTION), false);
  assert.equal(prompts[1].includes(WIND_DOWN_INSTRUCTION), false);
  assert.equal(prompts[2].includes(WIND_DOWN_INSTRUCTION), true);
  assert.equal(prompts[2].includes(CLOSING_INSTRUCTION), false);
  assert.equal(service.sessions.has("winddown-user"), true);
});

test("the final turn uses the closing instruction and ends about 1.5s after the closing reply", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const prompts = [];
    const { service, events } = makeTimedService(
      { BOT_MAX_REPLIES_PER_SESSION: "2" },
      {
        generateReply: async ({ systemPrompt }) => {
          prompts.push(systemPrompt);
          return `reply ${prompts.length}`;
        },
      },
      { typingDelay: () => 0 }
    );
    service.startSession("closing-user");

    const first = service.handleUserMessage("closing-user", "one");
    await flush();
    t.mock.timers.tick(TYPING_START_DELAY_MS);
    await first;

    assert.equal(prompts[0].includes(WIND_DOWN_INSTRUCTION), true);
    assert.equal(prompts[0].includes(CLOSING_INSTRUCTION), false);
    assert.equal(ended(events).length, 0);

    const second = service.handleUserMessage("closing-user", "two");
    await flush();
    t.mock.timers.tick(TYPING_START_DELAY_MS);
    await flush();

    assert.equal(prompts[1].includes(CLOSING_INSTRUCTION), true);
    assert.equal(messages(events).length, 2);
    assert.equal(messages(events)[1].payload.text, "reply 2");
    assert.equal(ended(events).length, 0, "the session stays open briefly");

    t.mock.timers.tick(CLOSING_END_DELAY_MS - 1);
    await flush();
    assert.equal(ended(events).length, 0);
    t.mock.timers.tick(1);
    await second;

    assert.equal(ended(events).length, 1);
    assert.equal(ended(events)[0].payload.reason, "limit");
    assert.equal(service.sessions.has("closing-user"), false);
  } finally {
    t.mock.timers.reset();
  }
});

test("a failed or question-mark closing reply falls back to botClosingReplies.json", async () => {
  // Model failure on the closing turn.
  {
    let calls = 0;
    const { service, events } = makeService(
      { BOT_MAX_REPLIES_PER_SESSION: "2" },
      {
        generateReply: async () => {
          calls += 1;
          if (calls === 1) return "first reply";
          throw new Error("boom");
        },
      }
    );
    service.startSession("closing-fail-user");
    assert.equal(
      (await service.handleUserMessage("closing-fail-user", "one")).status,
      "reply"
    );

    const session = service.sessions.get("closing-fail-user");
    const result = await service.handleUserMessage("closing-fail-user", "two");

    assert.equal(result.status, "fallback");
    const closing = messages(events).at(-1).payload.text;
    assert.ok(CLOSING_REPLIES.includes(closing));
    assert.equal(service.sessions.has("closing-fail-user"), false);
    assert.equal(
      session.history.some((entry) => CLOSING_REPLIES.includes(entry.text)),
      false
    );
  }

  // A question mark is rejected even when the normal output checks pass.
  {
    let calls = 0;
    const { service, events } = makeService(
      { BOT_MAX_REPLIES_PER_SESSION: "2" },
      {
        generateReply: async () => {
          calls += 1;
          if (calls === 1) return "first reply";
          return "sheri, pokatte?";
        },
      }
    );
    service.startSession("closing-question-user");
    await service.handleUserMessage("closing-question-user", "one");
    const result = await service.handleUserMessage(
      "closing-question-user",
      "two"
    );

    assert.equal(result.status, "fallback");
    const closing = messages(events).at(-1).payload.text;
    assert.ok(CLOSING_REPLIES.includes(closing));
    assert.equal(closing.includes("?"), false);
    assert.equal(service.sessions.has("closing-question-user"), false);
  }
});

test("a match during typing or during the closing turn discards cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    // Match before the typing timer fires.
    {
      const { service, events } = makeTimedService(
        {},
        { generateReply: async () => "must not be sent" },
        { typingDelay: () => 0 }
      );
      service.startSession("match-typing-user");
      const pending = service.handleUserMessage("match-typing-user", "hi");
      await flush();

      t.mock.timers.tick(500);
      service.handleMatched("match-typing-user");
      t.mock.timers.tick(TYPING_START_DELAY_MS);

      const result = await pending;
      assert.equal(result.status, "discarded");
      assert.equal(messages(events).length, 0);
      assert.equal(typingEvents(events).length, 0);
      assert.equal(ended(events).length, 1);
      assert.equal(ended(events)[0].payload.reason, "match");
    }

    // Match while the closing reply is waiting to end the session.
    {
      const { service, events } = makeTimedService(
        { BOT_MAX_REPLIES_PER_SESSION: "1" },
        { generateReply: async () => "sheri, njan break edukkunnu" },
        { typingDelay: () => 0 }
      );
      service.startSession("match-closing-user");
      const pending = service.handleUserMessage("match-closing-user", "hi");
      await flush();
      t.mock.timers.tick(TYPING_START_DELAY_MS);
      await flush();

      assert.equal(messages(events).length, 1);
      assert.equal(ended(events).length, 0);

      service.handleMatched("match-closing-user");
      t.mock.timers.tick(CLOSING_END_DELAY_MS);
      const result = await pending;

      assert.equal(result.status, "discarded");
      assert.equal(ended(events).length, 1);
      assert.equal(ended(events)[0].payload.reason, "match");
      assert.equal(service.sessions.has("match-closing-user"), false);
    }
  } finally {
    t.mock.timers.reset();
  }
});

test("daily counters use the Asia/Kolkata date", () => {
  assert.equal(
    getKolkataDateKey(new Date("2026-11-30T18:29:00Z")),
    "2026-11-30"
  );
  assert.equal(
    getKolkataDateKey(new Date("2026-11-30T19:00:00Z")),
    "2026-12-01"
  );
});

test("Gemini provider uses the header key, timeout and thinking config", async () => {
  let captured;
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-2.5-flash",
    timeoutMs: 500,
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return {
        ok: true,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: "hello there" }] } }],
          };
        },
      };
    },
  });

  const reply = await provider.generateReply({
    systemPrompt: "system",
    history: [
      { role: "model", text: "leading bot turn" },
      { role: "user", text: "hi" },
      { role: "model", text: "hello" },
      { role: "user", text: "how are you" },
    ],
  });

  assert.equal(reply, "hello there");
  assert.equal(captured.url.includes("test-secret-key"), false);
  assert.equal(captured.options.headers["x-goog-api-key"], "test-secret-key");

  const body = JSON.parse(captured.options.body);
  assert.equal(body.generationConfig.temperature, 0.6);
  assert.equal(body.generationConfig.maxOutputTokens, 1024);
  assert.deepEqual(body.generationConfig.thinkingConfig, {
    thinkingBudget: 0,
  });
  // Leading model turn is dropped so Gemini receives a user-first history.
  assert.equal(body.contents[0].role, "user");
  assert.equal(body.contents.length, 3);

  assert.deepEqual(thinkingConfigForModel("gemini-2.5-pro"), {
    thinkingBudget: 128,
  });
  assert.deepEqual(thinkingConfigForModel("gemini-3-flash"), {
    thinkingLevel: "minimal",
  });
  assert.deepEqual(thinkingConfigForModel("gemini-3.5-flash-lite", "low"), {
    thinkingLevel: "low",
  });
});

test("Gemini provider aborts a slow request", async () => {
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-2.5-flash",
    timeoutMs: 5,
    fetchImpl: (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      }),
  });

  await assert.rejects(
    provider.generateReply({ systemPrompt: "system", history: [] }),
    (err) =>
      err instanceof BotProviderError && err.category === "timeout"
  );
});

test("BOT_MAX_OUTPUT_TOKENS, BOT_TEMPERATURE and BOT_DEBUG defaults", () => {
  const config = makeConfig();
  assert.equal(config.maxOutputTokens, 1024);
  assert.equal(config.temperature, 0.6);
  assert.equal(config.debug, false);

  assert.equal(
    makeConfig({ BOT_DEBUG: "true", NODE_ENV: "development" }).debug,
    true
  );
  // The debug flag is ignored in production, even if it is set.
  assert.equal(
    makeConfig({ BOT_DEBUG: "true", NODE_ENV: "production" }).debug,
    false
  );
});

test("BOT_DEBUG logs model-call diagnostics without the API key", async () => {
  const logs = [];
  const provider = createGeminiProvider({
    apiKey: "super-secret-key",
    model: "gemini-2.5-flash",
    timeoutMs: 500,
    debug: true,
    logger: { info: (...args) => logs.push(args) },
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return {
          candidates: [
            {
              finishReason: "STOP",
              content: { parts: [{ text: "hello there" }] },
            },
          ],
          usageMetadata: {
            promptTokenCount: 4,
            candidatesTokenCount: 5,
            thoughtsTokenCount: 2,
            totalTokenCount: 11,
          },
        };
      },
    }),
  });

  await provider.generateReply({
    systemPrompt: "system",
    history: [
      { role: "user", text: "hi" },
      { role: "model", text: "hello" },
      { role: "user", text: "how are you" },
    ],
  });

  assert.equal(logs.length, 1);
  const [message, payload] = logs[0];
  assert.equal(message, "[Bot] model call");
  assert.equal(payload.model, "gemini-2.5-flash");
  assert.equal(payload.historyEntries, 3);
  assert.deepEqual(payload.historyRoles, ["user", "model", "user"]);
  assert.equal(payload.finishReason, "STOP");
  assert.deepEqual(payload.usage, {
    prompt: 4,
    candidates: 5,
    thoughts: 2,
    total: 11,
  });
  assert.equal(payload.text, "hello there");
  assert.equal(payload.rejected, null);
  assert.equal(JSON.stringify(logs).includes("super-secret-key"), false);
});

test("BOT_DEBUG logs which output check rejected a reply", async () => {
  const logs = [];
  const { service } = makeService(
    { BOT_DEBUG: "true", NODE_ENV: "development" },
    { generateReply: async () => "x".repeat(241) }
  );
  service.logger = {
    info: (...args) => logs.push(args),
    warn() {},
  };

  service.startSession("debug-output-user");
  await service.handleUserMessage("debug-output-user", "hello");

  const outputLog = logs.find(([message]) => message === "[Bot] output check");
  assert.ok(outputLog);
  assert.equal(outputLog[1].model, "gemini-2.5-flash");
  assert.equal(outputLog[1].accepted, false);
  assert.equal(outputLog[1].rejected, "too-long");
});

test("bot config passes output limit and temperature to the Gemini provider", async () => {
  let capturedBody;
  const config = makeConfig({
    BOT_MAX_OUTPUT_TOKENS: "123",
    BOT_TEMPERATURE: "0.25",
  });

  const provider = createProvider(config, {
    fetchImpl: async (_url, options) => {
      capturedBody = JSON.parse(options.body);
      return {
        ok: true,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: "hello" }] } }],
          };
        },
      };
    },
  });

  await provider.generateReply({
    systemPrompt: "system",
    history: [{ role: "user", text: "hi" }],
  });

  assert.equal(capturedBody.generationConfig.maxOutputTokens, 123);
  assert.equal(capturedBody.generationConfig.temperature, 0.25);
});

test("MAX_TOKENS is rejected as truncated and produces a fallback", async () => {
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-2.5-flash",
    timeoutMs: 500,
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return {
          candidates: [
            {
              finishReason: "MAX_TOKENS",
              content: {
                parts: [{ text: "partial text that must never be shown" }],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 12,
            candidatesTokenCount: 34,
            thoughtsTokenCount: 5,
            totalTokenCount: 51,
          },
        };
      },
    }),
  });

  await assert.rejects(
    provider.generateReply({
      systemPrompt: "system",
      history: [{ role: "user", text: "hi" }],
    }),
    (err) => err instanceof BotProviderError && err.category === "truncated"
  );

  const { service, events } = makeService(
    {},
    { generateReply: (input) => provider.generateReply(input) }
  );
  service.startSession("truncated-user");
  const result = await service.handleUserMessage("truncated-user", "hello");

  assert.equal(result.status, "fallback");
  assert.equal(messages(events).length, 1);
  assert.ok(FALLBACK_REPLIES.includes(messages(events)[0].payload.text));
  assert.equal(
    messages(events)[0].payload.text.includes("partial text"),
    false
  );
  assert.equal(service.getStats().providerErrors, 1);
  assert.equal(service.getStats().fallbacksUsed, 1);
});

test("MAX_TOKENS retries once with a doubled budget and never sends partial text", async () => {
  const bodies = [];
  let calls = 0;
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-3.5-flash-lite",
    timeoutMs: 25000,
    attemptTimeoutMs: 10000,
    maxOutputTokens: 1024,
    thinkingLevel: "low",
    fetchImpl: async (_url, options) => {
      bodies.push(JSON.parse(options.body));
      calls += 1;
      if (calls === 1) {
        return {
          ok: true,
          async json() {
            return {
              candidates: [
                {
                  finishReason: "MAX_TOKENS",
                  content: {
                    parts: [{ text: "partial text that must never be shown" }],
                  },
                },
              ],
            };
          },
        };
      }
      return geminiOk("complete reply");
    },
  });

  const reply = await provider.generateReply({
    systemPrompt: "system",
    history: [{ role: "user", text: "hi" }],
  });

  assert.equal(reply, "complete reply");
  assert.equal(calls, 2);
  assert.equal(bodies[0].generationConfig.maxOutputTokens, 1024);
  assert.deepEqual(bodies[0].generationConfig.thinkingConfig, {
    thinkingLevel: "low",
  });
  // The recovery attempt doubles the budget and uses minimal thinking.
  assert.equal(bodies[1].generationConfig.maxOutputTokens, 2048);
  assert.deepEqual(bodies[1].generationConfig.thinkingConfig, {
    thinkingLevel: "minimal",
  });
});

test("two MAX_TOKENS in a row use a fallback line without opening the breaker", async () => {
  let calls = 0;
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-3.5-flash-lite",
    timeoutMs: 25000,
    attemptTimeoutMs: 10000,
    fetchImpl: async () => {
      calls += 1;
      return {
        ok: true,
        async json() {
          return {
            candidates: [
              {
                finishReason: "MAX_TOKENS",
                content: { parts: [{ text: "partial" }] },
              },
            ],
          };
        },
      };
    },
  });

  const { service, events } = makeService(
    {},
    {
      name: "gemini",
      generateReply: (input) => provider.generateReply(input),
    }
  );

  service.startSession("truncated-twice-user");
  const result = await service.handleUserMessage(
    "truncated-twice-user",
    "hello"
  );

  assert.equal(result.status, "fallback");
  assert.equal(calls, 2);
  assert.equal(messages(events).length, 1);
  assert.ok(FALLBACK_REPLIES.includes(messages(events)[0].payload.text));
  assert.equal(
    messages(events)[0].payload.text.includes("partial"),
    false
  );
  // Truncation is an output problem, not an availability failure.
  assert.equal(service.getProviderHealth("gemini").failures, 0);
  assert.equal(service.isProviderOpen("gemini"), false);
});

test("timeouts and 503s count toward the breaker", () => {
  const { service } = makeService();

  const timeout = new BotProviderError("timeout", { category: "timeout" });
  service.recordProviderFailure("gemini", timeout);
  service.recordProviderFailure("gemini", timeout);
  assert.equal(service.isProviderOpen("gemini"), false);
  service.recordProviderFailure("gemini", timeout);
  assert.equal(service.isProviderOpen("gemini"), true);

  const { service: second } = makeService();
  const overloaded = new BotProviderError("overloaded", { status: 503 });
  second.recordProviderFailure("gemini", overloaded);
  second.recordProviderFailure("gemini", overloaded);
  second.recordProviderFailure("gemini", overloaded);
  assert.equal(second.isProviderOpen("gemini"), true);
});

test("an unsupported thinking level retries once with low and remembers it", async () => {
  const bodies = [];
  let calls = 0;
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-3.5-flash-lite",
    timeoutMs: 25000,
    attemptTimeoutMs: 10000,
    thinkingLevel: "minimal",
    maxOutputTokens: 1024,
    fetchImpl: async (_url, options) => {
      bodies.push(JSON.parse(options.body));
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 400,
          async json() {
            return {
              error: {
                message:
                  "Thinking level 'minimal' is not supported for this model.",
              },
            };
          },
        };
      }
      return geminiOk("works with low");
    },
  });

  const input = {
    systemPrompt: "system",
    history: [{ role: "user", text: "hi" }],
  };

  assert.equal(await provider.generateReply(input), "works with low");
  assert.equal(calls, 2);
  assert.deepEqual(bodies[0].generationConfig.thinkingConfig, {
    thinkingLevel: "minimal",
  });
  assert.deepEqual(bodies[1].generationConfig.thinkingConfig, {
    thinkingLevel: "low",
  });

  // The working level is remembered for the life of the process.
  assert.equal(await provider.generateReply(input), "works with low");
  assert.equal(calls, 3);
  assert.deepEqual(bodies[2].generationConfig.thinkingConfig, {
    thinkingLevel: "low",
  });
});

test("attempt timeouts honor BOT_ATTEMPT_TIMEOUT_MS and log elapsed under debug", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const logs = [];
    let signal;
    const provider = createGeminiProvider({
      apiKey: "test-secret-key",
      model: "gemini-3.5-flash-lite",
      timeoutMs: 25000,
      attemptTimeoutMs: 400,
      debug: true,
      logger: { info: (...args) => logs.push(args) },
      fetchImpl: (_url, options) => {
        signal = options.signal;
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        });
      },
    });

    const pending = provider.generateReply({
      systemPrompt: "system",
      history: [{ role: "user", text: "hi" }],
    });
    await new Promise((resolve) => setImmediate(resolve));

    t.mock.timers.tick(399);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(1);

    await assert.rejects(
      pending,
      (err) => err instanceof BotProviderError && err.category === "timeout"
    );

    const attemptLog = logs.find(
      ([message]) => message === "[Bot] model attempt"
    );
    assert.ok(attemptLog);
    assert.equal(attemptLog[1].model, "gemini-3.5-flash-lite");
    assert.equal(attemptLog[1].elapsedMs, 400);
    assert.equal(attemptLog[1].category, "timeout");
  } finally {
    t.mock.timers.reset();
  }
});

test("timed-out attempts are not logged when BOT_DEBUG is off", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const logs = [];
    const provider = createGeminiProvider({
      apiKey: "test-secret-key",
      model: "gemini-3.5-flash-lite",
      timeoutMs: 25000,
      attemptTimeoutMs: 200,
      debug: false,
      logger: { info: (...args) => logs.push(args) },
      fetchImpl: (_url, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        }),
    });

    const pending = provider.generateReply({
      systemPrompt: "system",
      history: [{ role: "user", text: "hi" }],
    });
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(200);

    await assert.rejects(
      pending,
      (err) => err instanceof BotProviderError && err.category === "timeout"
    );
    assert.equal(logs.length, 0);
  } finally {
    t.mock.timers.reset();
  }
});

test("a timeout still tries the fallback model before the canned line", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const models = [];
    const provider = createGeminiProvider({
      apiKey: "test-secret-key",
      model: "gemini-2.5-flash",
      fallbackModel: "gemini-3-flash-preview",
      timeoutMs: 25000,
      attemptTimeoutMs: 1000,
      fetchImpl: (url, { signal }) => {
        const model = decodeURIComponent(url.match(/models\/([^:]+):/)[1]);
        models.push(model);
        if (models.length === 1) {
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
            });
          });
        }
        return geminiOk("fallback after timeout");
      },
    });

    const pending = provider.generateReply({
      systemPrompt: "system",
      history: [{ role: "user", text: "hi" }],
    });
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1000);

    assert.equal(await pending, "fallback after timeout");
    assert.deepEqual(models, ["gemini-2.5-flash", "gemini-3-flash-preview"]);
  } finally {
    t.mock.timers.reset();
  }
});

test("Gemini empty candidates, prompt blocks and empty text are category empty", async () => {
  for (const data of [
    { candidates: [] },
    { promptFeedback: { blockReason: "SAFETY" }, candidates: [] },
    { candidates: [{ content: { parts: [{ text: "   " }] } }] },
  ]) {
    const provider = createGeminiProvider({
      apiKey: "test-secret-key",
      model: "gemini-2.5-flash",
      timeoutMs: 500,
      fetchImpl: async () => ({
        ok: true,
        async json() {
          return data;
        },
      }),
    });

    await assert.rejects(
      provider.generateReply({ systemPrompt: "system", history: [] }),
      (err) => err instanceof BotProviderError && err.category === "empty"
    );
  }
});

test("Gemini contents merge same-role entries and end with a user turn", async () => {
  let capturedBody;
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-2.5-flash",
    timeoutMs: 500,
    fetchImpl: async (_url, options) => {
      capturedBody = JSON.parse(options.body);
      return {
        ok: true,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: "hello" }] } }],
          };
        },
      };
    },
  });

  await provider.generateReply({
    systemPrompt: "system",
    history: [
      { role: "user", text: "a" },
      { role: "user", text: "b" },
      { role: "model", text: "c" },
      { role: "user", text: "d" },
      { role: "user", text: "e" },
      { role: "model", text: "trailing model turn" },
    ],
  });

  assert.deepEqual(
    capturedBody.contents.map((entry) => entry.role),
    ["user", "model", "user"]
  );
  assert.equal(capturedBody.contents[0].parts[0].text, "a\nb");
  assert.equal(capturedBody.contents[1].parts[0].text, "c");
  assert.equal(capturedBody.contents[2].parts[0].text, "d\ne");
});

test("messages sent during an in-flight reply become one user turn", async () => {
  let release;
  let started;
  const startedPromise = new Promise((resolve) => {
    started = resolve;
  });
  let calls = 0;
  let receivedHistory = null;

  const { service, events } = makeService(
    { BOT_MIN_MESSAGE_INTERVAL_MS: "0" },
    {
      generateReply: async ({ history }) => {
        calls += 1;
        receivedHistory = history;
        started();
        await new Promise((resolve) => {
          release = resolve;
        });
        return "one reply";
      },
    }
  );

  service.startSession("serialize-user");
  const first = service.handleUserMessage("serialize-user", "hello");
  const second = service.handleUserMessage("serialize-user", "world");

  await startedPromise;
  release();
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(calls, 1);
  assert.equal(messages(events).length, 1);
  assert.equal(firstResult.status, "reply");
  assert.equal(secondResult.status, "reply");

  const userTurns = receivedHistory.filter((entry) => entry.role === "user");
  assert.equal(userTurns.length, 1);
  assert.equal(userTurns[0].text, "hello\nworld");
});

test("crisis and profanity replies leave history unchanged", async () => {
  const histories = [];
  const { service } = makeService(
    {},
    {
      generateReply: async ({ history }) => {
        histories.push(history.map((entry) => ({ ...entry })));
        return "genuine reply";
      },
    }
  );

  service.startSession("clean-history-user");
  await service.handleUserMessage("clean-history-user", "hello");
  const session = service.sessions.get("clean-history-user");
  const baseline = session.history.map((entry) => ({ ...entry }));

  await service.handleUserMessage("clean-history-user", "I want to die");
  assert.deepEqual(session.history, baseline);

  await service.handleUserMessage("clean-history-user", "fuck this");
  assert.deepEqual(session.history, baseline);

  // The next genuine turn must not carry the crisis/profanity text to Gemini.
  await service.handleUserMessage("clean-history-user", "tell me a joke");
  const lastHistory = histories.at(-1);
  assert.equal(
    lastHistory.some((entry) => entry.text.includes("I want to die")),
    false
  );
  assert.equal(
    lastHistory.some((entry) => entry.text.includes("fuck this")),
    false
  );
});

test("history roles stay real and alternate after a failed provider call", async () => {
  let calls = 0;
  const histories = [];
  const { service } = makeService(
    {},
    {
      generateReply: async ({ history }) => {
        calls += 1;
        histories.push(history.map((entry) => entry.role));
        if (calls === 1) throw new Error("boom");
        return "second reply";
      },
    }
  );

  service.startSession("alternate-history-user");
  await service.handleUserMessage("alternate-history-user", "one");
  await service.handleUserMessage("alternate-history-user", "two");

  const session = service.sessions.get("alternate-history-user");
  // The failed first turn is gone; only the intro and the real second exchange
  // remain, alternating model -> user -> model.
  assert.deepEqual(
    session.history.map((entry) => entry.role),
    ["model", "user", "model"]
  );
  assert.deepEqual(histories, [
    ["model", "user"],
    ["model", "user"],
  ]);
});

test("history window honors BOT_HISTORY_LIMIT", async () => {
  const received = [];
  const { service } = makeService(
    { BOT_HISTORY_LIMIT: "4" },
    {
      generateReply: async ({ history }) => {
        received.push(history.map((entry) => ({ ...entry })));
        return `reply ${received.length}`;
      },
    }
  );

  service.startSession("window-user");
  for (let turn = 1; turn <= 3; turn += 1) {
    await service.handleUserMessage("window-user", `message ${turn}`);
    assert.ok(
      service.sessions.get("window-user").history.length <= 4,
      "stored history never exceeds the configured limit"
    );
  }

  assert.equal(service.config.historyLimit, 4);
  assert.ok(received.length === 3);
  for (const history of received) {
    assert.ok(history.length <= 4);
  }

  const finalHistory = service.sessions.get("window-user").history;
  assert.equal(finalHistory.length, 4);
  assert.deepEqual(
    finalHistory.map((entry) => entry.role),
    ["user", "model", "user", "model"]
  );
  assert.equal(finalHistory.at(-1).text, "reply 3");
  // The oldest turns have fallen out of the window.
  assert.equal(
    finalHistory.some((entry) => entry.text === "message 1"),
    false
  );
});

test("fallback lines and failed turns are not recorded in history", async () => {
  let calls = 0;
  const { service, events } = makeService(
    {},
    {
      generateReply: async () => {
        calls += 1;
        if (calls === 1) throw new Error("boom");
        return "second reply";
      },
    }
  );

  service.startSession("fallback-history-user");
  const first = await service.handleUserMessage(
    "fallback-history-user",
    "failed turn"
  );

  assert.equal(first.status, "fallback");
  assert.ok(
    FALLBACK_REPLIES.includes(messages(events)[0].payload.text),
    "a neutral fallback line was sent"
  );

  let session = service.sessions.get("fallback-history-user");
  assert.deepEqual(session.history, [{ role: "model", text: BOT_INTRO }]);
  assert.equal(
    session.history.some((entry) => entry.text === "failed turn"),
    false
  );
  assert.equal(
    session.history.some((entry) =>
      FALLBACK_REPLIES.includes(entry.text)
    ),
    false
  );

  const second = await service.handleUserMessage(
    "fallback-history-user",
    "real turn"
  );

  assert.equal(second.status, "reply");
  session = service.sessions.get("fallback-history-user");
  assert.deepEqual(
    session.history.map((entry) => ({ role: entry.role, text: entry.text })),
    [
      { role: "model", text: BOT_INTRO },
      { role: "user", text: "real turn" },
      { role: "model", text: "second reply" },
    ]
  );
});

test("Gemini uses BOT_HISTORY_LIMIT for the contents window", async () => {
  let capturedBody;
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-2.5-flash",
    timeoutMs: 500,
    fetchImpl: async (_url, options) => {
      capturedBody = JSON.parse(options.body);
      return {
        ok: true,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: "hello" }] } }],
          };
        },
      };
    },
  });

  await provider.generateReply({
    systemPrompt: "system",
    historyLimit: 3,
    history: [
      { role: "model", text: "intro" },
      { role: "user", text: "u1" },
      { role: "model", text: "m1" },
      { role: "user", text: "u2" },
      { role: "model", text: "m2" },
      { role: "user", text: "u3" },
    ],
  });

  assert.deepEqual(
    capturedBody.contents.map((entry) => entry.role),
    ["user", "model", "user"]
  );
  assert.equal(capturedBody.contents[0].parts[0].text, "u2");
  assert.equal(capturedBody.contents.at(-1).parts[0].text, "u3");
});

test("Gemini system instruction says the intro already happened", async () => {
  let capturedBody;
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-2.5-flash",
    timeoutMs: 500,
    fetchImpl: async (_url, options) => {
      capturedBody = JSON.parse(options.body);
      return {
        ok: true,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: "hello" }] } }],
          };
        },
      };
    },
  });

  await provider.generateReply({
    systemPrompt: "base system",
    intro: BOT_INTRO,
    history: [
      { role: "model", text: BOT_INTRO },
      { role: "user", text: "hi" },
    ],
  });

  const systemText = capturedBody.systemInstruction.parts[0].text;
  assert.ok(systemText.startsWith("base system"));
  assert.equal(
    systemText.includes(
      `You have already introduced yourself with: ${BOT_INTRO}. Do not greet or introduce yourself again.`
    ),
    true
  );
  // Gemini still receives a user-first history with a user turn last.
  assert.deepEqual(
    capturedBody.contents.map((entry) => entry.role),
    ["user"]
  );
});

test("timeout and output defaults match the documented values", () => {
  const defaults = loadBotConfig({
    BOT_ENABLED: "true",
    BOT_PROVIDER: "gemini",
    GEMINI_API_KEY: "test-key",
    BOT_MODEL: "gemini-2.5-flash",
  });

  assert.equal(defaults.timeoutMs, 25000);
  assert.equal(defaults.attemptTimeoutMs, 10000);
  assert.equal(defaults.maxOutputTokens, 1024);
  assert.equal(defaults.thinkingLevel, "minimal");
  assert.equal(defaults.historyLimit, 24);
  assert.equal(defaults.maxRepliesPerSession, 25);
  assert.equal(defaults.fallbackModel, "");
  assert.equal(defaults.fallbackProvider, "");
  assert.equal(defaults.groqApiKey, "");
  assert.equal(defaults.groqModel, "");
  assert.equal(defaults.groqConfigured, false);
  assert.equal(
    makeConfig({ BOT_FALLBACK_MODEL: "gemini-3-flash" }).fallbackModel,
    "gemini-3-flash"
  );
});

test("Gemini retries once after a 503 and then succeeds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let calls = 0;
    const provider = createGeminiProvider({
      apiKey: "test-secret-key",
      model: "gemini-2.5-flash",
      timeoutMs: 5000,
      random: () => 0,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return { ok: false, status: 503, async json() { return {}; } };
        }
        return geminiOk("recovered");
      },
    });

    const pending = provider.generateReply({
      systemPrompt: "system",
      history: [{ role: "user", text: "hi" }],
    });

    // Let the first request settle before advancing the retry delay.
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(500);

    assert.equal(await pending, "recovered");
    assert.equal(calls, 2);
  } finally {
    t.mock.timers.reset();
  }
});

test("Gemini retries a network error once", async () => {
  let calls = 0;
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-2.5-flash",
    timeoutMs: 5000,
    sleep: () => Promise.resolve(),
    random: () => 0,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      return geminiOk("back online");
    },
  });

  assert.equal(
    await provider.generateReply({
      systemPrompt: "system",
      history: [{ role: "user", text: "hi" }],
    }),
    "back online"
  );
  assert.equal(calls, 2);
});

test("Gemini tries the fallback model once after two 503s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const models = [];
    const bodies = [];
    const provider = createGeminiProvider({
      apiKey: "test-secret-key",
      model: "gemini-2.5-flash",
      fallbackModel: "gemini-3-flash",
      timeoutMs: 10000,
      random: () => 0,
      fetchImpl: async (url, options) => {
        models.push(decodeURIComponent(url.match(/models\/([^:]+):/)[1]));
        bodies.push(JSON.parse(options.body));
        if (models.length <= 2) {
          return { ok: false, status: 503, async json() { return {}; } };
        }
        return geminiOk("fallback reply");
      },
    });

    const pending = provider.generateReply({
      systemPrompt: "system",
      history: [{ role: "user", text: "hi" }],
    });
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(500);

    assert.equal(await pending, "fallback reply");
    assert.deepEqual(models, [
      "gemini-2.5-flash",
      "gemini-2.5-flash",
      "gemini-3-flash",
    ]);
    assert.deepEqual(bodies[0].generationConfig.thinkingConfig, {
      thinkingBudget: 0,
    });
    assert.deepEqual(bodies[2].generationConfig.thinkingConfig, {
      thinkingLevel: "minimal",
    });
  } finally {
    t.mock.timers.reset();
  }
});

test("Gemini does not retry 400, 401, 403 or 404", async () => {
  for (const status of [400, 401, 403, 404]) {
    let calls = 0;
    const provider = createGeminiProvider({
      apiKey: "test-secret-key",
      model: "gemini-2.5-flash",
      timeoutMs: 5000,
      sleep: () => {
        throw new Error("must not retry");
      },
      fetchImpl: async () => {
        calls += 1;
        return { ok: false, status, async json() { return {}; } };
      },
    });

    await assert.rejects(
      provider.generateReply({
        systemPrompt: "system",
        history: [{ role: "user", text: "hi" }],
      }),
      (err) => err instanceof BotProviderError && err.status === status
    );
    assert.equal(calls, 1);
  }
});

test("Gemini does not retry 429 but uses the fallback model", async () => {
  const models = [];
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-2.5-flash",
    fallbackModel: "gemini-2.5-flash-lite",
    timeoutMs: 5000,
    sleep: () => {
      throw new Error("must not retry");
    },
    fetchImpl: async (url) => {
      models.push(decodeURIComponent(url.match(/models\/([^:]+):/)[1]));
      if (models.length === 1) {
        return { ok: false, status: 429, async json() { return {}; } };
      }
      return geminiOk("fallback after 429");
    },
  });

  assert.equal(
    await provider.generateReply({
      systemPrompt: "system",
      history: [{ role: "user", text: "hi" }],
    }),
    "fallback after 429"
  );
  assert.deepEqual(models, ["gemini-2.5-flash", "gemini-2.5-flash-lite"]);
});

test("Gemini does not retry a timeout", async () => {
  let calls = 0;
  const provider = createGeminiProvider({
    apiKey: "test-secret-key",
    model: "gemini-2.5-flash",
    timeoutMs: 5000,
    sleep: () => {
      throw new Error("must not retry");
    },
    fetchImpl: async () => {
      calls += 1;
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    },
  });

  await assert.rejects(
    provider.generateReply({
      systemPrompt: "system",
      history: [{ role: "user", text: "hi" }],
    }),
    (err) => err instanceof BotProviderError && err.category === "timeout"
  );
  assert.equal(calls, 1);
});

test("circuit counts only 5xx, 429, timeouts and network, not output failures", () => {
  const { service } = makeService();

  for (const status of [400, 401, 403, 404]) {
    assert.equal(
      service.countsTowardCircuit(new BotProviderError("bad", { status })),
      false
    );
  }

  for (const err of [
    new BotProviderError("server", { status: 500 }),
    new BotProviderError("overloaded", { status: 503 }),
    new BotProviderError("gateway", { status: 504 }),
    new BotProviderError("rate", { status: 429 }),
    new BotProviderError("timeout", { category: "timeout" }),
    new BotProviderError("network", { category: "network" }),
  ]) {
    assert.equal(service.countsTowardCircuit(err), true);
  }

  // Output problems still produce a fallback line, but must never open the
  // circuit.
  for (const err of [
    new BotProviderError("empty", { category: "empty" }),
    new BotProviderError("truncated", { category: "truncated" }),
    new BotProviderError("blocked", { category: "blocked" }),
    new BotProviderError("invalid json", { category: "invalid-json" }),
    new BotProviderError("output check", { category: "output-check" }),
  ]) {
    assert.equal(service.countsTowardCircuit(err), false);
  }
});

test("a successful provider call resets that provider's failure streak", async () => {
  const { service } = makeService();
  service.recordProviderFailure(
    "primary",
    new BotProviderError("down", { status: 503 })
  );
  service.recordProviderFailure(
    "primary",
    new BotProviderError("down", { status: 503 })
  );
  assert.equal(service.getProviderHealth("primary").failures, 2);

  service.startSession("reset-circuit-user");
  const result = await service.handleUserMessage(
    "reset-circuit-user",
    "hello"
  );

  assert.equal(result.status, "reply");
  assert.equal(service.getProviderHealth("primary").failures, 0);
  assert.equal(service.isProviderOpen("primary"), false);
});

test("per-provider breaker skips a failing provider for 60 seconds and resumes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const gemini = makeNamedProvider("gemini", async () => {
      throw new BotProviderError("overloaded", { status: 503 });
    });
    const groq = makeNamedProvider("groq", async () => "groq reply");
    const { service, events } = makeService(
      {},
      { providers: [gemini, groq] }
    );

    const failure = new BotProviderError("overloaded", { status: 503 });
    service.recordProviderFailure("gemini", failure);
    service.recordProviderFailure("gemini", failure);
    assert.equal(service.isProviderOpen("gemini"), false);

    service.recordProviderFailure("gemini", failure);
    assert.equal(service.isProviderOpen("gemini"), true);
    assert.equal(service.isProviderOpen("groq"), false);
    assert.equal(service.areAllProvidersOpen(), false);
    assert.equal(service.getStats().circuitOpens, 1);

    // While Gemini is open, the chain skips it without any delay.
    service.startSession("breaker-user");
    const first = await service.handleUserMessage("breaker-user", "hello");
    assert.equal(first.status, "reply");
    assert.equal(gemini.calls, 0);
    assert.equal(groq.calls, 1);
    assert.equal(messages(events)[0].payload.text, "groq reply");
    service.handleLeave("breaker-user");

    t.mock.timers.tick(CIRCUIT_OPEN_MS - 1);
    assert.equal(service.isProviderOpen("gemini"), true);

    t.mock.timers.tick(1);
    assert.equal(service.isProviderOpen("gemini"), false);

    // After the cooldown Gemini is tried again before the fallback provider.
    service.startSession("resume-user");
    const second = await service.handleUserMessage("resume-user", "hello");
    assert.equal(second.status, "reply");
    assert.equal(gemini.calls, 1);
    assert.equal(groq.calls, 2);
  } finally {
    t.mock.timers.reset();
  }
});

test("offers are suppressed only when every configured provider is open", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const gemini = makeNamedProvider("gemini", async () => "ok");
    const groq = makeNamedProvider("groq", async () => "ok");
    const { service, events } = makeService(
      { BOT_OFFER_DELAY_SECONDS: "0" },
      { providers: [gemini, groq] }
    );
    const offered = (userId) =>
      events.filter(
        (event) =>
          event.event === "bot:available" && event.userId === userId
      ).length;
    const failure = new BotProviderError("overloaded", { status: 503 });

    // One provider open: the other is still healthy, so offers continue.
    service.recordProviderFailure("gemini", failure);
    service.recordProviderFailure("gemini", failure);
    service.recordProviderFailure("gemini", failure);
    assert.equal(service.isProviderOpen("gemini"), true);
    assert.equal(service.areAllProvidersOpen(), false);

    service.handleEnqueued("offer-one");
    t.mock.timers.tick(1);
    assert.equal(offered("offer-one"), 1);

    // Every provider open: no offer until the first cooldown ends.
    service.recordProviderFailure("groq", failure);
    service.recordProviderFailure("groq", failure);
    service.recordProviderFailure("groq", failure);
    assert.equal(service.areAllProvidersOpen(), true);

    service.handleEnqueued("offer-two");
    t.mock.timers.tick(1);
    assert.equal(offered("offer-two"), 0);

    t.mock.timers.tick(CIRCUIT_OPEN_MS);
    assert.equal(offered("offer-two"), 1);
  } finally {
    t.mock.timers.reset();
  }
});

test("primary 503 fails over to Groq on the same message", async () => {
  const gemini = makeNamedProvider("gemini", async () => {
    throw new BotProviderError("overloaded", { status: 503 });
  });
  const groq = makeNamedProvider("groq", async () => "groq answered");

  const { service, events } = makeService(
    {},
    { providers: [gemini, groq] }
  );

  service.startSession("failover-user");
  const result = await service.handleUserMessage("failover-user", "hello");

  assert.equal(result.status, "reply");
  assert.equal(gemini.calls, 1);
  assert.equal(groq.calls, 1);
  assert.equal(messages(events).length, 1);
  assert.equal(messages(events)[0].payload.text, "groq answered");
  assert.equal(service.sessions.has("failover-user"), true);
});

test("primary and Groq both failing sends one neutral line and keeps the session open", async () => {
  const gemini = makeNamedProvider("gemini", async () => {
    throw new BotProviderError("overloaded", { status: 503 });
  });
  const groq = makeNamedProvider("groq", async () => {
    throw new BotProviderError("overloaded", { status: 503 });
  });

  const { service, events } = makeService(
    {},
    { providers: [gemini, groq] }
  );

  service.startSession("both-fail-user");
  const result = await service.handleUserMessage("both-fail-user", "hello");

  assert.equal(result.status, "fallback");
  assert.equal(gemini.calls, 1);
  assert.equal(groq.calls, 1);
  assert.equal(messages(events).length, 1);
  assert.ok(FALLBACK_REPLIES.includes(messages(events)[0].payload.text));
  assert.equal(service.sessions.has("both-fail-user"), true);
  assert.equal(
    service.sessions.get("both-fail-user").failedModelCalls,
    1
  );
  assert.equal(ended(events).length, 0);
});

test("five consecutive failed turns send the nap message and end with limit", async () => {
  const gemini = makeNamedProvider("gemini", async () => {
    throw new BotProviderError("overloaded", { status: 503 });
  });
  const groq = makeNamedProvider("groq", async () => {
    throw new BotProviderError("overloaded", { status: 503 });
  });

  const { service, events } = makeService(
    {},
    { providers: [gemini, groq] }
  );

  service.startSession("nap-user");

  for (let turn = 1; turn <= 4; turn += 1) {
    const result = await service.handleUserMessage(
      "nap-user",
      `turn ${turn}`
    );
    assert.equal(result.status, "fallback");
    assert.equal(service.sessions.has("nap-user"), true);
  }

  assert.equal(messages(events).length, 4);
  for (const message of messages(events)) {
    assert.ok(FALLBACK_REPLIES.includes(message.payload.text));
  }
  assert.equal(ended(events).length, 0);

  const fifth = await service.handleUserMessage("nap-user", "turn 5");
  assert.equal(fifth.status, "nap");
  assert.equal(messages(events).length, 5);
  assert.equal(messages(events)[4].payload.text, NAP_REPLY);
  assert.ok(ended(events).some((entry) => entry.payload.reason === "limit"));
  assert.equal(service.sessions.has("nap-user"), false);
});

test("createProvider builds the primary then Groq fallback chain", () => {
  const withGroq = createProvider(
    makeConfig({
      BOT_FALLBACK_PROVIDER: "groq",
      GROQ_API_KEY: "groq-key",
      GROQ_MODEL: "openai/gpt-oss-120b",
    })
  );
  assert.deepEqual(
    withGroq.providers.map((provider) => provider.name),
    ["gemini", "groq"]
  );

  // Groq is simply skipped when either Groq variable is missing.
  const withoutGroq = createProvider(
    makeConfig({ BOT_FALLBACK_PROVIDER: "groq", GROQ_API_KEY: "groq-key" })
  );
  assert.deepEqual(
    withoutGroq.providers.map((provider) => provider.name),
    ["gemini"]
  );
});

test("disclosure mentions Groq only when Groq is configured", () => {
  const withoutGroq = makeConfig({ BOT_FALLBACK_PROVIDER: "groq" });
  assert.equal(withoutGroq.groqConfigured, false);
  assert.equal(buildDisclosure(withoutGroq), BOT_DISCLOSURE_GOOGLE);
  assert.equal(buildDisclosure(withoutGroq).includes("Groq"), false);

  // Configuring both Groq variables is enough to name Groq in the disclosure.
  const groqOnlyConfig = {
    GROQ_API_KEY: "groq-key",
    GROQ_MODEL: "openai/gpt-oss-120b",
  };
  const groqOnly = makeConfig(groqOnlyConfig);
  assert.equal(groqOnly.groqConfigured, true);
  assert.equal(buildDisclosure(groqOnly), BOT_DISCLOSURE_WITH_GROQ);

  const withGroqConfig = {
    BOT_FALLBACK_PROVIDER: "groq",
    ...groqOnlyConfig,
  };
  const withGroq = makeConfig(withGroqConfig);
  assert.equal(withGroq.groqConfigured, true);
  assert.equal(buildDisclosure(withGroq), BOT_DISCLOSURE_WITH_GROQ);
  assert.match(
    buildDisclosure(withGroq),
    /Google Gemini, or Groq if Gemini is unavailable/
  );

  const { service } = makeService(withGroqConfig);
  const started = service.startSession("disclosure-user");
  assert.equal(started.started.disclosure, BOT_DISCLOSURE_WITH_GROQ);

  // Missing either Groq variable keeps the Google-only disclosure.
  const missingModel = makeConfig({ GROQ_API_KEY: "groq-key" });
  assert.equal(buildDisclosure(missingModel), BOT_DISCLOSURE_GOOGLE);
  assert.equal(buildDisclosure(missingModel).includes("Groq"), false);
});

test("Groq provider uses the OpenAI-compatible endpoint and Authorization header", async () => {
  let captured;
  const provider = createGroqProvider({
    apiKey: "groq-secret-key",
    model: "openai/gpt-oss-120b",
    timeoutMs: 500,
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return groqOk("hello from groq");
    },
  });

  const reply = await provider.generateReply({
    systemPrompt: "system",
    history: [
      { role: "user", text: "hi" },
      { role: "model", text: "hello" },
      { role: "user", text: "how are you" },
    ],
  });

  assert.equal(reply, "hello from groq");
  assert.equal(
    captured.url,
    "https://api.groq.com/openai/v1/chat/completions"
  );
  assert.equal(captured.url.includes("groq-secret-key"), false);
  assert.equal(
    captured.options.headers.Authorization,
    "Bearer groq-secret-key"
  );

  const body = JSON.parse(captured.options.body);
  assert.equal(body.model, "openai/gpt-oss-120b");
  assert.equal(body.temperature, 0.6);
  assert.equal(body.max_completion_tokens, 1024);
  assert.deepEqual(
    body.messages.map((message) => message.role),
    ["system", "user", "assistant", "user"]
  );
});

test("Groq treats finish_reason length, empty content and non-2xx as failures", async () => {
  const cases = [
    {
      response: {
        ok: true,
        async json() {
          return {
            choices: [
              {
                finish_reason: "length",
                message: { content: "partial" },
              },
            ],
          };
        },
      },
      category: "truncated",
    },
    {
      response: {
        ok: true,
        async json() {
          return {
            choices: [
              { finish_reason: "stop", message: { content: "   " } },
            ],
          };
        },
      },
      category: "empty",
    },
    {
      response: {
        ok: true,
        async json() {
          return { choices: [] };
        },
      },
      category: "empty",
    },
  ];

  for (const { response, category } of cases) {
    let calls = 0;
    const provider = createGroqProvider({
      apiKey: "groq-key",
      model: "openai/gpt-oss-120b",
      timeoutMs: 500,
      sleep: () => {
        throw new Error("must not retry");
      },
      fetchImpl: async () => {
        calls += 1;
        return response;
      },
    });

    await assert.rejects(
      provider.generateReply({
        systemPrompt: "system",
        history: [{ role: "user", text: "hi" }],
      }),
      (err) => err instanceof BotProviderError && err.category === category
    );
    assert.equal(calls, 1);
  }

  // A non-2xx response is an http error with the status attached.
  const provider = createGroqProvider({
    apiKey: "groq-key",
    model: "openai/gpt-oss-120b",
    timeoutMs: 500,
    sleep: () => {
      throw new Error("must not retry");
    },
    fetchImpl: async () => ({
      ok: false,
      status: 429,
      async json() {
        return {};
      },
    }),
  });

  await assert.rejects(
    provider.generateReply({
      systemPrompt: "system",
      history: [{ role: "user", text: "hi" }],
    }),
    (err) =>
      err instanceof BotProviderError &&
      err.category === "http" &&
      err.status === 429
  );
});

test("Groq messages map roles to system, user and assistant", () => {
  const messages = toGroqMessages("system prompt", [
    { role: "model", text: "leading assistant" },
    { role: "user", text: "a" },
    { role: "user", text: "b" },
    { role: "model", text: "c" },
    { role: "user", text: "d" },
    { role: "model", text: "trailing assistant" },
  ]);

  assert.deepEqual(
    messages.map((message) => message.role),
    ["system", "user", "assistant", "user"]
  );
  assert.equal(messages[1].content, "a\nb");
  assert.equal(messages[2].content, "c");
  assert.equal(messages[3].content, "d");
});

test("no API key or user message text appears in provider or service logs", async () => {
  const logs = [];
  const logger = {
    info: (...args) => logs.push(args),
    warn: (...args) => logs.push(args),
  };
  const config = makeConfig({
    BOT_PROVIDER: "groq",
    GROQ_API_KEY: "groq-super-secret",
    GROQ_MODEL: "openai/gpt-oss-120b",
    BOT_DEBUG: "true",
    NODE_ENV: "development",
  });

  const provider = createProvider(config, {
    logger,
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return {
          choices: [{ finish_reason: "stop", message: { content: "" } }],
        };
      },
    }),
  });

  const events = [];
  const service = new BotService({
    config,
    provider,
    emit: (userId, event, payload) =>
      events.push({ userId, event, payload }),
    typingDelay: () => 0,
    typingStartDelayMs: 0,
    sleep: () => Promise.resolve(),
    random: () => 0,
    logger,
  });

  service.startSession("log-user");
  await service.handleUserMessage("log-user", "TOP_SECRET_USER_TEXT");

  assert.ok(logs.length > 0);
  const serialized = JSON.stringify(logs);
  assert.equal(serialized.includes("groq-super-secret"), false);
  assert.equal(serialized.includes("TOP_SECRET_USER_TEXT"), false);
});

test("closing replies are short, unique, never questions and never mention nobody coming", () => {
  assert.ok(CLOSING_REPLIES.length >= 8);
  assert.equal(new Set(CLOSING_REPLIES).size, CLOSING_REPLIES.length);

  for (const line of CLOSING_REPLIES) {
    assert.equal(line.includes("?"), false, `unexpected question: ${line}`);
    assert.equal(line.length <= 120, true, `too long: ${line}`);
    assert.equal(containsBlockedPhrase(line), false, `blocked: ${line}`);
    assert.equal(
      /aarum varilla|nobody|no one/i.test(line),
      false,
      `nobody talk: ${line}`
    );
  }
});

test("fallback replies are short, neutral, unique and never questions", () => {
  assert.ok(FALLBACK_REPLIES.length >= 15);
  assert.equal(new Set(FALLBACK_REPLIES).size, FALLBACK_REPLIES.length);

  for (const line of FALLBACK_REPLIES) {
    assert.equal(line.includes("?"), false, `unexpected question: ${line}`);
    assert.equal(line.length <= 60, true, `too long: ${line}`);
    assert.equal(containsBlockedPhrase(line), false, `blocked: ${line}`);
    assert.equal(/queue|aarum|varilla/i.test(line), false, `queue talk: ${line}`);
  }

  // The picker never repeats the previously used line.
  for (let index = 0; index < FALLBACK_REPLIES.length; index += 1) {
    const next = pickFallbackReply(
      index,
      () => index / FALLBACK_REPLIES.length
    );
    assert.notEqual(next, FALLBACK_REPLIES[index]);
  }
});

let mongod;

before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

test("bot creates no Conversation/Message documents and does not change online count", async () => {
  const presence = await import("../src/sockets/presence.js");

  const conversationBefore = await Conversation.countDocuments();
  const messageBefore = await Message.countDocuments();

  presence.addUserSocket("bot-test-user", "socket-1");
  const onlineBefore = presence.getOnlineUserCount();

  const { service, events } = makeService();
  service.startSession("bot-test-user");
  await service.handleUserMessage("bot-test-user", "hello");
  service.handleLeave("bot-test-user");

  assert.ok(messages(events).length > 0);
  assert.equal(await Conversation.countDocuments(), conversationBefore);
  assert.equal(await Message.countDocuments(), messageBefore);
  assert.equal(presence.getOnlineUserCount(), onlineBefore);

  presence.removeUserSocket("bot-test-user", "socket-1");
  assert.equal(presence.getOnlineUserCount(), onlineBefore - 1);
});
