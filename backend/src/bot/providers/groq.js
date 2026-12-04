/**
 * Groq provider.
 *
 * Uses Groq's OpenAI-compatible Chat Completions REST endpoint through fetch.
 * The API key is sent in the Authorization header and is never added to the
 * request URL or logged.
 *
 * Official docs (checked 2026-12): base URL https://api.groq.com/openai/v1,
 * endpoint POST /chat/completions, roles system/user/assistant, and the
 * response content at choices[0].message.content. Current production models
 * listed by Groq include openai/gpt-oss-120b and openai/gpt-oss-20b, but the
 * exact model id is always supplied through GROQ_MODEL, never guessed here.
 */

import { BotProviderError } from "./gemini.js";

export { BotProviderError };

const GROQ_CHAT_COMPLETIONS_URL =
  "https://api.groq.com/openai/v1/chat/completions";

/**
 * Converts the bot's internal history into OpenAI-compatible chat messages.
 * The window is bounded, leading assistant turns are dropped, consecutive
 * same-role entries are merged, and trailing assistant turns are removed so
 * the request always ends with a user turn.
 *
 * @param {string} systemPrompt
 * @param {Array<{ role: string, text: string }>} history
 * @param {{ historyLimit?: number, intro?: string }} [options]
 */
export function toGroqMessages(
  systemPrompt,
  history,
  { historyLimit = 24, intro = "" } = {}
) {
  const limit =
    Number.isFinite(historyLimit) && historyLimit > 0
      ? Math.floor(historyLimit)
      : 24;
  const messages = [];
  // Groq drops leading assistant turns, so the seeded intro model turn never
  // reaches it as a message. Describe the intro in the system prompt instead.
  const prompt = intro
    ? `${systemPrompt}\n\nYou have already introduced yourself with: ${intro}. Do not greet or introduce yourself again.`
    : systemPrompt;
  if (typeof prompt === "string" && prompt.trim()) {
    messages.push({ role: "system", content: prompt });
  }

  const entries = (Array.isArray(history) ? history : [])
    .slice(-limit)
    .filter((entry) => entry && typeof entry.text === "string");

  const mapped = entries.map((entry) => ({
    role:
      entry.role === "model" || entry.role === "assistant"
        ? "assistant"
        : entry.role === "system"
        ? "system"
        : "user",
    content: entry.text,
  }));

  while (mapped.length > 0 && mapped[0].role === "assistant") {
    mapped.shift();
  }

  for (const entry of mapped) {
    const previous = messages[messages.length - 1];
    if (
      previous &&
      previous.role === entry.role &&
      entry.role !== "system"
    ) {
      previous.content += `\n${entry.content}`;
    } else {
      messages.push(entry);
    }
  }

  while (messages.length > 1 && messages[messages.length - 1].role === "assistant") {
    messages.pop();
  }

  return messages;
}

// Transient server errors get one retry. 429 is not retried because it needs
// a longer cooldown; it can still switch to the fallback model below.
const RETRYABLE_STATUSES = new Set([500, 503, 504]);

const isRetryableError = (err) =>
  err?.category === "network" ||
  (typeof err?.status === "number" && RETRYABLE_STATUSES.has(err.status));

/**
 * @param {{
 *   apiKey: string,
 *   model: string,
 *   fallbackModel?: string,
 *   timeoutMs: number,
 *   attemptTimeoutMs?: number,
 *   maxOutputTokens?: number,
 *   temperature?: number,
 *   debug?: boolean,
 *   logger?: { info?: Function, warn?: Function },
 *   fetchImpl?: typeof fetch,
 *   sleep?: (ms: number) => Promise<void>,
 *   random?: () => number,
 * }} options
 */
export function createGroqProvider({
  apiKey,
  model,
  fallbackModel = "",
  timeoutMs,
  attemptTimeoutMs = timeoutMs,
  maxOutputTokens = 1024,
  temperature = 0.6,
  debug = false,
  logger = console,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random,
}) {
  if (!apiKey) throw new Error("Groq provider requires an API key");
  if (!model) throw new Error("Groq provider requires a model");

  const logDebug = (payload) => {
    if (!debug) return;
    try {
      logger?.info?.("[Bot] model call", payload);
    } catch {
      // Debug logging must never affect a reply.
    }
  };

  const logAttempt = (payload) => {
    if (!debug) return;
    try {
      logger?.info?.("[Bot] model attempt", {
        provider: "groq",
        ...payload,
      });
    } catch {
      // Debug logging must never affect a reply.
    }
  };

  return {
    name: "groq",

    /**
     * @param {{
     *   systemPrompt: string,
     *   history: Array<{ role: string, text: string }>,
     *   historyLimit?: number,
     *   intro?: string,
     * }} input
     * @param {{ timeoutMs?: number, attemptTimeoutMs?: number }} [runtime]
     * @returns {Promise<string>}
     */
    async generateReply(
      { systemPrompt, history, historyLimit = 24, intro = "" },
      runtime = {}
    ) {
      const messages = toGroqMessages(systemPrompt, history, {
        historyLimit,
        intro,
      });
      // The caller can shrink the overall budget so the whole chain fits
      // inside BOT_TIMEOUT_MS. Each network attempt is capped separately.
      const totalTimeoutMs = runtime.timeoutMs ?? timeoutMs;
      const attemptBudgetMs = Math.max(
        1,
        runtime.attemptTimeoutMs ?? attemptTimeoutMs
      );
      const deadline = Date.now() + totalTimeoutMs;

      const requestOnce = async (modelId, attempt) => {
        const body = {
          model: modelId,
          messages,
          temperature,
          max_completion_tokens: maxOutputTokens,
        };

        const remainingOverall = deadline - Date.now();
        if (remainingOverall <= 0) {
          throw new BotProviderError("Groq request timed out", {
            category: "timeout",
          });
        }

        const attemptTimeout = Math.min(attemptBudgetMs, remainingOverall);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), attemptTimeout);
        const startedAt = Date.now();

        try {
          const response = await fetchImpl(GROQ_CHAT_COMPLETIONS_URL, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
              // Header, never a query parameter: keys must not end up in URLs.
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          });

          if (!response.ok) {
            throw new BotProviderError(
              `Groq request failed with status ${response.status}`,
              { status: response.status, category: "http" }
            );
          }

          let data;
          try {
            data = await response.json();
          } catch {
            throw new BotProviderError("Groq returned invalid JSON", {
              category: "invalid-json",
            });
          }

          const choice = data?.choices?.[0];
          const finishReason = choice?.finish_reason ?? null;
          const text =
            typeof choice?.message?.content === "string"
              ? choice.message.content.trim()
              : "";
          const usage = data?.usage ?? {};

          let rejected = null;
          if (!choice) {
            rejected = "empty";
          } else if (finishReason === "length") {
            rejected = "truncated";
          } else if (finishReason === "content_filter" || !text) {
            rejected = "empty";
          }

          // Never include the key or the request headers in debug output.
          logDebug({
            provider: "groq",
            model: modelId,
            attempt,
            elapsedMs: Date.now() - startedAt,
            historyEntries: messages.length,
            historyRoles: messages.map((entry) => entry.role),
            finishReason,
            usage: {
              prompt: usage.prompt_tokens ?? null,
              completion: usage.completion_tokens ?? null,
              total: usage.total_tokens ?? null,
            },
            text,
            rejected,
          });

          if (!choice) {
            throw new BotProviderError("Groq returned no choices", {
              category: "empty",
            });
          }

          // A partial reply is worse than a safe fallback: never surface it.
          if (finishReason === "length") {
            throw new BotProviderError("Groq response was truncated", {
              category: "truncated",
            });
          }

          if (finishReason === "content_filter") {
            throw new BotProviderError("Groq blocked the response", {
              category: "empty",
            });
          }

          if (!text) {
            throw new BotProviderError("Groq returned an empty response", {
              category: "empty",
            });
          }

          return text;
        } catch (err) {
          let mapped = err;
          if (!(err instanceof BotProviderError)) {
            if (err?.name === "AbortError") {
              mapped = new BotProviderError("Groq request timed out", {
                category: "timeout",
              });
            } else {
              mapped = new BotProviderError("Groq request failed", {
                category: "network",
              });
            }
          }

          // Timeouts never reach the response parser, so log every failed
          // attempt's elapsed time here.
          logAttempt({
            model: modelId,
            attempt,
            elapsedMs: Date.now() - startedAt,
            outcome: "error",
            category: mapped.category,
            status: mapped.status ?? null,
          });
          throw mapped;
        } finally {
          clearTimeout(timer);
        }
      };

      let lastError;

      try {
        return await requestOnce(model, 1);
      } catch (err) {
        lastError = err;
      }

      // One retry, only for transient server errors and network failures. The
      // delay is 500–1000 ms but is capped by the remaining deadline.
      if (isRetryableError(lastError)) {
        const remaining = deadline - Date.now();
        if (remaining > 0) {
          const delay = 500 + Math.floor(random() * 501);
          await sleep(Math.min(delay, remaining));
          try {
            return await requestOnce(model, 2);
          } catch (err) {
            lastError = err;
          }
        }
      }

      const fallback = (fallbackModel || "").trim();
      if (fallback && fallback !== model && deadline - Date.now() > 0) {
        return requestOnce(fallback, 1);
      }

      throw lastError;
    },
  };
}
