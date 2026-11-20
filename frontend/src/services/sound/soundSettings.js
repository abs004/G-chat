/**
 * Frontend-only "Message sounds" preference.
 *
 * Mirrors the small store pattern used by the install/rules helpers so React
 * can subscribe through useSyncExternalStore and updates apply live without a
 * page reload. Storage is best-effort: if localStorage is unavailable (private
 * mode, blocked storage, quota), the in-memory value is kept for the session
 * and the default stays ON.
 */

const STORAGE_KEY = "gchat_message_sounds";

const listeners = new Set();

const readEnabled = () => {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    // Missing key means the user has never chosen: default ON.
    if (stored === null) return true;
    return stored !== "0";
  } catch {
    return true;
  }
};

let messageSoundsEnabled = readEnabled();

export const getMessageSoundsEnabled = () => messageSoundsEnabled;

export const subscribeMessageSoundSettings = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const setMessageSoundsEnabled = (enabled) => {
  const next = Boolean(enabled);

  try {
    window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
  } catch {
    // Persistence failed: keep the choice for this session only.
  }

  if (messageSoundsEnabled === next) return;

  messageSoundsEnabled = next;
  for (const listener of listeners) listener();
};
