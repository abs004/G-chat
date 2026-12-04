/**
 * Google Gemini provider.
 *
 * Uses the REST API through fetch because the repository does not depend on
 * the official @google/genai SDK. The API key is sent in the x-goog-api-key
 * header and is never added to the request URL or logged.
 */

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";

export class BotProviderError extends Error {
  constructor(
    message,
    { status = null, category = "provider", providerMessage = null } = {}
  ) {
    super(message);
    this.name = "BotProviderError";
    this.status = status;
    this.category = category;
    this.providerMessage = providerMessage;
  }
}

const isGemini3Or4Model = (model) => {
  const id = (model || "").toLowerCase();
  return id.includes("gemini-3") || id.includes("gemini-4");
};

/**
 * Picks the lowest-latency thinking setting supported by the configured model.
 *
 * The official Gemini API uses `thinkingBudget` for Gemini 2.5 models and
 * `thinkingLevel` for Gemini 3/4 models. Gemini 2.5 Pro cannot disable
 * thinking, so it gets the smallest supported budget. Unknown models omit the
 * setting and use the API default.
 *
 * Gemini 3.5 Flash-Lite and Gemini 3 Flash Preview both support the levels
 * "minimal", "low", "medium" and "high"; "minimal" is their lowest-latency
 * setting. If a model rejects the configured level with HTTP 400, the provider
 * retries once with "low" and remembers that level for the process lifetime.
 *
 * @param {string} model
 * @param {string} [thinkingLevel]
 * @returns {object|undefined}
 */
export function thinkingConfigForModel(model, thinkingLevel = "minimal") {
  const id = (model || "").toLowerCase();

  if (id.includes("gemini-2.5") || id.includes("gemini-2-5")) {
    return { thinkingBudget: id.includes("pro") ? 128 : 0 };
  }

  if (id.includes("gemini-3") || id.includes("gemini-4")) {
    const level = String(thinkingLevel || "minimal")
      .trim()
      .toLowerCase();
    return { thinkingLevel: level || "minimal" };
  }

  return undefined;
}

const toGeminiContents = (history, historyLimit = 24) => {
  const limit =
    Number.isFinite(historyLimit) && historyLimit > 0
      ? Math.floor(historyLimit)
      : 24;
  const entries = (Array.isArray(history) ? history : [])
    .slice(-limit)
    .filter((entry) => entry && typeof entry.text === "string");

  // A truncated window can begin with a model turn. Gemini expects a user turn
  // first, so drop any leading bot messages.
  while (entries.length > 0 && entries[0].role !== "user") {
    entries.shift();
  }

  // Merge consecutive same-role entries so roles always alternate. This also
  // collapses any duplicate user turns left behind by older sessions.
  const contents = [];
  for (const entry of entries) {
    const role = entry.role === "model" ? "model" : "user";
    const previous = contents[contents.length - 1];

    if (previous && previous.role === role) {
      previous.parts[0].text += `\n${entry.text}`;
    } else {
      contents.push({ role, parts: [{ text: entry.text }] });
    }
  }

  // The final entry must be the user's current turn. Drop a trailing model
  // reply if one was supplied by a caller.
  while (contents.length > 0 && contents[contents.length - 1].role !== "user") {
    contents.pop();
  }

  return contents;
};

// Transient server errors get one retry. 429 is not retried because it needs
// a longer cooldown; it can still switch to the fallback model below.
const RETRYABLE_STATUSES = new Set([500, 503, 504]);

const isRetryableError = (err) =>
  err?.category === "network" ||
  (typeof err?.status === "number" && RETRYABLE_STATUSES.has(err.status));

const errorMessageFromBody = (data) => {
  if (!data) return "";
  if (typeof data === "string") return data;
  return (
    data?.error?.message ||
    data?.error?.status ||
    data?.message ||
    ""
  );
};

/**
 * @param {{
 *   apiKey: string,
 *   model: string,
 *   fallbackModel?: string,
 *   timeoutMs: number,
 *   attemptTimeoutMs?: number,
 *   maxOutputTokens?: number,
 *   temperature?: number,
 *   thinkingLevel?: string,
 *   debug?: boolean,
 *   logger?: { info?: Function, warn?: Function },
 *   fetchImpl?: typeof fetch,
 *   sleep?: (ms: number) => Promise<void>,
 *   random?: () => number,
 * }} options
 */
export function createGeminiProvider({
  apiKey,
  model,
  fallbackModel = "",
  timeoutMs,
  attemptTimeoutMs = timeoutMs,
  maxOutputTokens = 1024,
  temperature = 0.6,
  thinkingLevel = "minimal",
  debug = false,
  logger = console,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random,
}) {
  if (!apiKey) throw new Error("Gemini provider requires an API key");
  if (!model) throw new Error("Gemini provider requires a model");

  // A model rejects an unsupported thinking level once, then we remember the
  // working level for the rest of the process.
  const workingThinkingLevel = new Map();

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
        provider: "gemini",
        ...payload,
      });
    } catch {
      // Debug logging must never affect a reply.
    }
  };

  return {
    name: "gemini",

    /**
     * @param {{
     *   systemPrompt: string,
     *   history: Array<{ role: "user"|"model", text: string }>,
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
      const contents = toGeminiContents(history, historyLimit);
      // Gemini needs a user turn first, so the seeded intro model turn is not
      // sent as contents. Tell the model about it in the system instruction.
      const systemInstruction = intro
        ? `${systemPrompt}\n\nYou have already introduced yourself with: ${intro}. Do not greet or introduce yourself again.`
        : systemPrompt;
      // The overall deadline covers this provider's retry, fallback model and
      // any truncation/thinking-level retries. Each network attempt is capped
      // separately by attemptTimeoutMs.
      const deadline = Date.now() + (runtime.timeoutMs ?? timeoutMs);
      const attemptBudgetMs = Math.max(
        1,
        runtime.attemptTimeoutMs ?? attemptTimeoutMs
      );

      const requestOnce = async (modelId, attempt, { maxTokens, level }) => {
        const generationConfig = {
          temperature,
          maxOutputTokens: maxTokens,
        };

        const thinkingConfig = thinkingConfigForModel(modelId, level);
        if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;

        const body = {
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents,
          generationConfig,
        };

        const remainingOverall = deadline - Date.now();
        if (remainingOverall <= 0) {
          logAttempt({
            model: modelId,
            attempt,
            elapsedMs: 0,
            outcome: "error",
            category: "timeout",
          });
          throw new BotProviderError("Gemini request timed out", {
            category: "timeout",
          });
        }

        // The per-attempt cap can never exceed the remaining chain budget.
        const attemptTimeout = Math.min(attemptBudgetMs, remainingOverall);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), attemptTimeout);
        const startedAt = Date.now();

        try {
          const response = await fetchImpl(
            `${GEMINI_API_BASE}/models/${encodeURIComponent(
              modelId
            )}:generateContent`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
                // Header, never a query parameter: keys must not end up in URLs.
                "x-goog-api-key": apiKey,
              },
              body: JSON.stringify(body),
              signal: controller.signal,
            }
          );

          if (!response.ok) {
            let data = null;
            try {
              data = await response.json();
            } catch {
              // The status code is enough to classify the failure.
            }
            throw new BotProviderError(
              `Gemini request failed with status ${response.status}`,
              {
                status: response.status,
                category: "http",
                providerMessage: errorMessageFromBody(data),
              }
            );
          }

          let data;
          try {
            data = await response.json();
          } catch {
            throw new BotProviderError("Gemini returned invalid JSON", {
              category: "invalid-json",
            });
          }

          const candidate = data?.candidates?.[0];
          const finishReason = candidate?.finishReason ?? null;
          const blockReason = data?.promptFeedback?.blockReason ?? null;
          const text = Array.isArray(candidate?.content?.parts)
            ? candidate.content.parts
                .map((part) => (typeof part?.text === "string" ? part.text : ""))
                .join("")
                .trim()
            : "";
          const usage = data?.usageMetadata ?? {};
          const elapsedMs = Date.now() - startedAt;

          let rejected = null;
          if (blockReason || !candidate) {
            rejected = "empty";
          } else if (finishReason === "MAX_TOKENS") {
            rejected = "truncated";
          } else if (finishReason === "SAFETY" || !text) {
            rejected = "empty";
          }

          // Never include the key or the request headers in debug output.
          logDebug({
            model: modelId,
            attempt,
            elapsedMs,
            maxOutputTokens: maxTokens,
            thinkingLevel: thinkingConfig?.thinkingLevel ?? null,
            historyEntries: contents.length,
            historyRoles: contents.map((entry) => entry.role),
            finishReason,
            blockReason,
            usage: {
              prompt: usage.promptTokenCount ?? null,
              candidates: usage.candidatesTokenCount ?? null,
              thoughts: usage.thoughtsTokenCount ?? null,
              total: usage.totalTokenCount ?? null,
            },
            text,
            rejected,
          });

          return { candidate, blockReason, finishReason, text };
        } catch (err) {
          let mapped = err;
          if (!(err instanceof BotProviderError)) {
            if (err?.name === "AbortError") {
              mapped = new BotProviderError("Gemini request timed out", {
                category: "timeout",
              });
            } else {
              mapped = new BotProviderError("Gemini request failed", {
                category: "network",
              });
            }
          }

          // Timeouts abort before the response is parsed, so log the elapsed
          // time here for every failed attempt, including timeouts.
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

      const buildResult = (raw) => {
        if (raw.blockReason) {
          throw new BotProviderError("Gemini blocked the prompt", {
            category: "empty",
          });
        }
        if (!raw.candidate) {
          throw new BotProviderError("Gemini returned no candidates", {
            category: "empty",
          });
        }
        if (raw.finishReason === "MAX_TOKENS") {
          return { truncated: true, text: raw.text };
        }
        if (raw.finishReason === "SAFETY") {
          throw new BotProviderError("Gemini blocked the response", {
            category: "empty",
          });
        }
        if (!raw.text) {
          throw new BotProviderError("Gemini returned an empty response", {
            category: "empty",
          });
        }
        return { truncated: false, text: raw.text };
      };

      const isThinkingLevelRejection = (modelId, err) =>
        isGemini3Or4Model(modelId) &&
        err?.status === 400 &&
        err?.category === "http";

      const requestWithLevelFallback = async (
        modelId,
        attempt,
        { maxTokens, level }
      ) => {
        try {
          return await requestOnce(modelId, attempt, { maxTokens, level });
        } catch (err) {
          // A 400 on a Gemini 3/4 model usually means the configured thinking
          // level is not supported. Retry once with "low" and remember it.
          if (isThinkingLevelRejection(modelId, err) && level !== "low") {
            const result = await requestOnce(modelId, attempt, {
              maxTokens,
              level: "low",
            });
            workingThinkingLevel.set(modelId, "low");
            return result;
          }
          throw err;
        }
      };

      const runModel = async (modelId, attempt) => {
        const preferredLevel =
          workingThinkingLevel.get(modelId) || thinkingLevel;

        const firstRaw = await requestWithLevelFallback(modelId, attempt, {
          maxTokens: maxOutputTokens,
          level: preferredLevel,
        });
        const first = buildResult(firstRaw);
        if (!first.truncated) return first.text;

        // Truncation recovery: retry once immediately with double the output
        // budget and the lowest thinking level. Never surface the partial text.
        const retryRaw = await requestWithLevelFallback(modelId, attempt, {
          maxTokens: maxOutputTokens * 2,
          level: "minimal",
        });
        const retry = buildResult(retryRaw);
        if (retry.truncated) {
          throw new BotProviderError("Gemini response was truncated", {
            category: "truncated",
          });
        }
        return retry.text;
      };

      let lastError;

      try {
        return await runModel(model, 1);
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
            return await runModel(model, 2);
          } catch (err) {
            lastError = err;
          }
        }
      }

      // Any primary-model failure (including timeouts) gets the fallback model
      // once, before the caller falls back to a canned line.
      const fallback = (fallbackModel || "").trim();
      if (fallback && fallback !== model && deadline - Date.now() > 0) {
        // A fallback model gets its own thinking config because budgets and
        // levels differ between Gemini model families.
        return runModel(fallback, 1);
      }

      throw lastError;
    },
  };
}
