/**
 * Umesh bot configuration.
 *
 * Parsed separately from config/env.js so a missing or malformed bot variable
 * can never stop the server from booting. BOT_ENABLED defaults to false.
 */

const DEFAULTS = {
  BOT_ENABLED: false,
  BOT_PROVIDER: "gemini",
  GEMINI_API_KEY: "",
  BOT_MODEL: "",
  BOT_FALLBACK_MODEL: "",
  BOT_FALLBACK_PROVIDER: "",
  GROQ_API_KEY: "",
  GROQ_MODEL: "",
  BOT_OFFER_DELAY_SECONDS: 10,
  BOT_MAX_REPLIES_PER_SESSION: 12,
  BOT_HISTORY_LIMIT: 24,
  BOT_MAX_SESSIONS_PER_USER_PER_DAY: 5,
  BOT_MIN_MESSAGE_INTERVAL_MS: 1500,
  BOT_GLOBAL_DAILY_MODEL_CALLS: 500,
  BOT_TIMEOUT_MS: 25000,
  BOT_ATTEMPT_TIMEOUT_MS: 10000,
  BOT_SESSION_TTL_MINUTES: 30,
  BOT_MAX_OUTPUT_TOKENS: 1024,
  BOT_TEMPERATURE: 0.6,
  BOT_THINKING_LEVEL: "minimal",
  BOT_DEBUG: false,
};

// Gemini 3/4 models accept these thinking levels. Unknown values fall back to
// "minimal", the lowest-latency setting.
const THINKING_LEVELS = new Set([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

const parseBoolean = (value, fallback) => {
  if (value == null || value === "") return fallback;
  return String(value).trim().toLowerCase() === "true";
};

const parseNumber = (value, fallback, { min = 0, integer = false } = {}) => {
  const parsed = integer
    ? Number.parseInt(value, 10)
    : Number.parseFloat(value);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
};

/**
 * Day key in Asia/Kolkata (IST). Daily bot counters reset on this boundary,
 * not on the server's local timezone.
 *
 * @param {Date} [date]
 * @returns {string} YYYY-MM-DD
 */
export function getKolkataDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const value = (type) => parts.find((part) => part.type === type)?.value;
  return `${value("year")}-${value("month")}-${value("day")}`;
}

/**
 * Loads bot config from an env-like object.
 *
 * @param {Record<string, string | undefined>} [source]
 */
export function loadBotConfig(source = process.env) {
  const requestedEnabled = parseBoolean(
    source.BOT_ENABLED,
    DEFAULTS.BOT_ENABLED
  );
  const provider = (source.BOT_PROVIDER || DEFAULTS.BOT_PROVIDER)
    .trim()
    .toLowerCase();
  const apiKey = (source.GEMINI_API_KEY || "").trim();
  const model = (source.BOT_MODEL || "").trim();
  const fallbackModel = (source.BOT_FALLBACK_MODEL || "").trim();
  const fallbackProvider = (source.BOT_FALLBACK_PROVIDER || "")
    .trim()
    .toLowerCase();
  const groqApiKey = (source.GROQ_API_KEY || "").trim();
  const groqModel = (source.GROQ_MODEL || "").trim();
  // Groq is opt-in. Missing either value simply means it is not configured.
  const groqConfigured = Boolean(groqApiKey && groqModel);
  const nodeEnv = String(
    source.NODE_ENV ?? process.env.NODE_ENV ?? ""
  )
    .trim()
    .toLowerCase();
  // Debug logging can expose conversation text, so it is local development
  // only. The flag is ignored entirely in production.
  const debug =
    parseBoolean(source.BOT_DEBUG, DEFAULTS.BOT_DEBUG) &&
    nodeEnv !== "production";

  const config = {
    enabled: requestedEnabled,
    requestedEnabled,
    provider,
    apiKey,
    model,
    fallbackModel,
    fallbackProvider,
    groqApiKey,
    groqModel,
    groqConfigured,
    offerDelaySeconds: parseNumber(
      source.BOT_OFFER_DELAY_SECONDS,
      DEFAULTS.BOT_OFFER_DELAY_SECONDS,
      { min: 0 }
    ),
    maxRepliesPerSession: parseNumber(
      source.BOT_MAX_REPLIES_PER_SESSION,
      DEFAULTS.BOT_MAX_REPLIES_PER_SESSION,
      { min: 1, integer: true }
    ),
    historyLimit: parseNumber(
      source.BOT_HISTORY_LIMIT,
      DEFAULTS.BOT_HISTORY_LIMIT,
      { min: 1, integer: true }
    ),
    maxSessionsPerUserPerDay: parseNumber(
      source.BOT_MAX_SESSIONS_PER_USER_PER_DAY,
      DEFAULTS.BOT_MAX_SESSIONS_PER_USER_PER_DAY,
      { min: 1, integer: true }
    ),
    minMessageIntervalMs: parseNumber(
      source.BOT_MIN_MESSAGE_INTERVAL_MS,
      DEFAULTS.BOT_MIN_MESSAGE_INTERVAL_MS,
      { min: 0, integer: true }
    ),
    globalDailyModelCalls: parseNumber(
      source.BOT_GLOBAL_DAILY_MODEL_CALLS,
      DEFAULTS.BOT_GLOBAL_DAILY_MODEL_CALLS,
      { min: 1, integer: true }
    ),
    timeoutMs: parseNumber(source.BOT_TIMEOUT_MS, DEFAULTS.BOT_TIMEOUT_MS, {
      min: 1,
      integer: true,
    }),
    attemptTimeoutMs: parseNumber(
      source.BOT_ATTEMPT_TIMEOUT_MS,
      DEFAULTS.BOT_ATTEMPT_TIMEOUT_MS,
      { min: 1, integer: true }
    ),
    sessionTtlMinutes: parseNumber(
      source.BOT_SESSION_TTL_MINUTES,
      DEFAULTS.BOT_SESSION_TTL_MINUTES,
      { min: 1, integer: true }
    ),
    maxOutputTokens: parseNumber(
      source.BOT_MAX_OUTPUT_TOKENS,
      DEFAULTS.BOT_MAX_OUTPUT_TOKENS,
      { min: 1, integer: true }
    ),
    temperature: parseNumber(
      source.BOT_TEMPERATURE,
      DEFAULTS.BOT_TEMPERATURE,
      { min: 0 }
    ),
    thinkingLevel: (() => {
      const level = String(
        source.BOT_THINKING_LEVEL || DEFAULTS.BOT_THINKING_LEVEL
      )
        .trim()
        .toLowerCase();
      return THINKING_LEVELS.has(level)
        ? level
        : DEFAULTS.BOT_THINKING_LEVEL;
    })(),
    debug,
    configError: null,
  };

  if (requestedEnabled) {
    if (provider === "gemini") {
      if (!apiKey) {
        config.configError = "GEMINI_API_KEY is missing";
      } else if (!model) {
        config.configError = "BOT_MODEL is missing";
      }
    } else if (provider === "groq") {
      if (!groqApiKey) {
        config.configError = "GROQ_API_KEY is missing";
      } else if (!groqModel) {
        config.configError = "GROQ_MODEL is missing";
      }
    } else {
      config.configError = `unsupported BOT_PROVIDER "${provider}"`;
    }

    if (
      !config.configError &&
      fallbackProvider &&
      fallbackProvider !== "gemini" &&
      fallbackProvider !== "groq"
    ) {
      config.configError = `unsupported BOT_FALLBACK_PROVIDER "${fallbackProvider}"`;
    }
  }

  // Keep the bot disabled unless it is fully configured. The error below never
  // includes the key value.
  config.enabled = requestedEnabled && !config.configError;

  return config;
}

const botConfig = loadBotConfig();

if (botConfig.configError) {
  console.error(
    `[Bot] BOT_ENABLED is true but the bot is disabled: ${botConfig.configError}.`
  );
}

export default botConfig;
