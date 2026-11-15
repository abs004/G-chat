import { readFileSync } from "node:fs";

/**
 * Loads and validates the Question Game bank once at module evaluation time.
 * Because this module is imported while the server boots, a malformed bank
 * fails startup immediately instead of surfacing later as an empty round.
 */
const DATA_PATH = new URL("../data/questions.json", import.meta.url);

const fail = (message) => {
  throw new Error(`[QuestionBank] Invalid questions.json: ${message}`);
};

const isNonEmptyString = (value) =>
  typeof value === "string" && value.trim().length > 0;

function loadBank() {
  let raw;
  try {
    raw = JSON.parse(readFileSync(DATA_PATH, "utf8"));
  } catch (err) {
    throw new Error(
      `[QuestionBank] Could not read questions.json: ${err?.message || "unknown error"}`
    );
  }

  if (!raw || typeof raw !== "object") fail("root must be an object");
  if (!Number.isInteger(raw.version)) fail("version must be an integer");

  if (!Array.isArray(raw.tiers) || raw.tiers.length === 0) {
    fail("tiers must be a non-empty array");
  }
  const tierSet = new Set();
  for (const tier of raw.tiers) {
    if (!isNonEmptyString(tier)) fail("every tier must be a non-empty string");
    if (tierSet.has(tier)) fail(`duplicate tier "${tier}"`);
    tierSet.add(tier);
  }

  if (!Array.isArray(raw.topics) || raw.topics.length === 0) {
    fail("topics must be a non-empty array");
  }
  const topics = [];
  const topicIds = new Set();
  for (const topic of raw.topics) {
    if (!topic || typeof topic !== "object") fail("every topic must be an object");
    if (!isNonEmptyString(topic.id)) fail("every topic needs a non-empty id");
    if (!isNonEmptyString(topic.label)) fail(`topic "${topic.id}" needs a label`);
    if (topicIds.has(topic.id)) fail(`duplicate topic id "${topic.id}"`);
    topicIds.add(topic.id);
    topics.push({ id: topic.id, label: topic.label });
  }

  if (!Array.isArray(raw.questions) || raw.questions.length === 0) {
    fail("questions must be a non-empty array");
  }
  const questions = [];
  const questionIds = new Set();
  for (const question of raw.questions) {
    if (!question || typeof question !== "object") {
      fail("every question must be an object");
    }
    if (!isNonEmptyString(question.id)) fail("every question needs a non-empty id");
    if (!isNonEmptyString(question.text)) {
      fail(`question "${question.id}" needs text`);
    }
    if (!topicIds.has(question.topic)) {
      fail(`question "${question.id}" references unknown topic "${question.topic}"`);
    }
    if (!tierSet.has(question.tier)) {
      fail(`question "${question.id}" references unknown tier "${question.tier}"`);
    }
    if (questionIds.has(question.id)) fail(`duplicate question id "${question.id}"`);
    questionIds.add(question.id);
    questions.push({
      id: question.id,
      topic: question.topic,
      tier: question.tier,
      text: question.text,
    });
  }

  // ── In-memory indexes ────────────────────────────────────────────────────
  const byTopic = new Map(topics.map((topic) => [topic.id, []]));
  const byTier = new Map(raw.tiers.map((tier) => [tier, []]));

  for (const question of questions) {
    byTopic.get(question.topic).push(question);
    byTier.get(question.tier).push(question);
  }

  console.log(
    `[QuestionBank] Loaded ${questions.length} questions across ${topics.length} topics`
  );

  return {
    version: raw.version,
    tiers: [...raw.tiers],
    topics,
    questions,
    byTopic,
    byTier,
  };
}

const bank = loadBank();

const TOPIC_LABELS = new Map(bank.topics.map((topic) => [topic.id, topic.label]));

/** Public topic list. Returned as copies so callers cannot mutate the bank. */
export const getTopics = () => bank.topics.map((topic) => ({ ...topic }));

export const isValidTopic = (topicId) =>
  typeof topicId === "string" && bank.byTopic.has(topicId);

/**
 * Picks a random eligible question.
 *
 * Preferred pool: the requested topic. If that topic has no eligible
 * questions left, it falls back to every other topic rather than ending the
 * game early. The caller owns the per-room `askedIds` set.
 *
 * @param {object} options
 * @param {string|null} options.topic
 * @param {string[]} options.allowedTiers
 * @param {Set<string>} options.excludeIds
 * @returns {{
 *   question: {id:string, topic:string, tier:string, text:string}|null,
 *   fellBack: boolean,
 *   fromTopicLabel: string|null,
 * }}
 */
export const pickQuestion = ({ topic = null, allowedTiers = [], excludeIds } = {}) => {
  const tiers = new Set(allowedTiers);
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(excludeIds || []);
  const eligible = (question) =>
    tiers.has(question.tier) && !excluded.has(question.id);

  const hasTopic = typeof topic === "string" && topic.length > 0;
  let candidates = (hasTopic ? bank.byTopic.get(topic) || [] : bank.questions).filter(
    eligible
  );
  let fellBack = false;

  if (candidates.length === 0 && hasTopic) {
    candidates = bank.questions.filter(eligible);
    fellBack = true;
  }

  if (candidates.length === 0) {
    return { question: null, fellBack: false, fromTopicLabel: null };
  }

  const picked = candidates[Math.floor(Math.random() * candidates.length)];
  return {
    question: { ...picked },
    fellBack,
    fromTopicLabel: fellBack ? TOPIC_LABELS.get(topic) || topic : null,
  };
};

export default bank;
