import { useSyncExternalStore } from "react";

/**
 * Remembers, per device, whether the Question Game rules have been seen.
 * Reading or writing localStorage can throw in private/blocked contexts, so
 * everything is guarded and an unavailable store means "not seen yet", which
 * keeps the rules expanded (the safe default).
 */
const STORAGE_KEY = "qgame_rules_seen";
const listeners = new Set();

const readSeen = () => {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
};

let rulesSeen = readSeen();

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const markQuestionGameRulesSeen = () => {
  try {
    window.localStorage.setItem(STORAGE_KEY, "1");
  } catch {
    // Keep the in-memory flag regardless; persistence is best-effort.
  }

  if (rulesSeen) return;
  rulesSeen = true;
  for (const listener of listeners) listener();
};

export const useQuestionGameRulesSeen = () =>
  useSyncExternalStore(subscribe, () => rulesSeen, () => false);
