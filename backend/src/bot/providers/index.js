import { createGeminiProvider } from "./gemini.js";
import { createGroqProvider } from "./groq.js";

/**
 * Default per-attempt cap, used only when the config does not provide
 * BOT_ATTEMPT_TIMEOUT_MS. The whole chain still has to fit inside BOT_TIMEOUT_MS.
 */
export const PROVIDER_ATTEMPT_TIMEOUT_MS = 10_000;

const geminiConfigured = (config) => Boolean(config?.apiKey && config?.model);
const groqConfigured = (config) =>
  Boolean(config?.groqConfigured || (config?.groqApiKey && config?.groqModel));

/**
 * @param {"gemini"|"groq"} name
 * @param {ReturnType<import("../../config/bot.js").loadBotConfig>} config
 * @param {{ fetchImpl?: typeof fetch, logger?: object }} options
 * @param {{ isPrimary: boolean }} role
 */
function createFor(name, config, options, { isPrimary }) {
  if (name === "gemini") {
    if (!geminiConfigured(config)) return null;
    return createGeminiProvider({
      apiKey: config.apiKey,
      model: config.model,
      // BOT_FALLBACK_MODEL belongs to the primary provider's model family.
      fallbackModel: isPrimary ? config.fallbackModel : "",
      timeoutMs: config.timeoutMs,
      attemptTimeoutMs: config.attemptTimeoutMs,
      maxOutputTokens: config.maxOutputTokens,
      temperature: config.temperature,
      thinkingLevel: config.thinkingLevel,
      debug: config.debug,
      logger: options.logger,
      fetchImpl: options.fetchImpl,
    });
  }

  if (name === "groq") {
    if (!groqConfigured(config)) return null;
    return createGroqProvider({
      apiKey: config.groqApiKey,
      model: config.groqModel,
      // BOT_FALLBACK_MODEL belongs to the primary provider's model family.
      fallbackModel: isPrimary ? config.fallbackModel : "",
      timeoutMs: config.timeoutMs,
      attemptTimeoutMs: config.attemptTimeoutMs,
      maxOutputTokens: config.maxOutputTokens,
      temperature: config.temperature,
      debug: config.debug,
      logger: options.logger,
      fetchImpl: options.fetchImpl,
    });
  }

  return null;
}

/**
 * Creates the configured provider chain:
 * primary provider -> optional cross-provider fallback.
 *
 * The same-provider BOT_FALLBACK_MODEL is handled inside the primary provider.
 * Providers are exposed through `.providers` so BotService can apply its own
 * per-provider circuit breakers and timeouts.
 *
 * @param {ReturnType<import("../../config/bot.js").loadBotConfig>} config
 * @param {{ fetchImpl?: typeof fetch, logger?: object }} [options]
 */
export function createProvider(config, options = {}) {
  if (!config?.enabled) return null;

  const providers = [];

  const primary = createFor(config.provider, config, options, {
    isPrimary: true,
  });
  if (primary) providers.push(primary);

  const fallbackName = (config.fallbackProvider || "").trim().toLowerCase();
  if (fallbackName && fallbackName !== config.provider) {
    const fallback = createFor(fallbackName, config, options, {
      isPrimary: false,
    });
    if (fallback) providers.push(fallback);
  }

  if (providers.length === 0) return null;

  return {
    name: providers[0].name,
    providers,

    /**
     * Convenience entry point for direct callers. BotService normally walks
     * `.providers` itself so it can apply circuit breakers between attempts.
     *
     * @param {{ systemPrompt: string, history: Array<{ role: string, text: string }> }} input
     * @param {{ timeoutMs?: number, isProviderOpen?: (name: string) => boolean }} [runtime]
     */
    async generateReply(input, runtime = {}) {
      const deadline = Date.now() + (runtime.timeoutMs ?? config.timeoutMs);
      const attemptTimeoutMs =
        runtime.attemptTimeoutMs ??
        config.attemptTimeoutMs ??
        PROVIDER_ATTEMPT_TIMEOUT_MS;
      const isProviderOpen = runtime.isProviderOpen || (() => false);
      let lastError = null;

      for (const provider of providers) {
        if (isProviderOpen(provider.name)) continue;

        const remaining = deadline - Date.now();
        if (remaining <= 0) break;

        try {
          return await provider.generateReply(input, {
            timeoutMs: remaining,
            attemptTimeoutMs: Math.min(attemptTimeoutMs, remaining),
          });
        } catch (err) {
          lastError = err;
        }
      }

      if (lastError) throw lastError;
      throw new Error("No bot provider is available");
    },
  };
}

export default createProvider;
