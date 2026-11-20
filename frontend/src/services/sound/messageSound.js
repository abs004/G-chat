import { getMessageSoundsEnabled } from "./soundSettings.js";

/**
 * Shared incoming-message sound.
 *
 * One Audio element is created and preloaded for the whole app (never one per
 * message). Mobile browsers and the installed PWA block audio until the first
 * user gesture, so unlock() is wired to the first pointerdown/touchend/keydown
 * anywhere in the app. play() swallows autoplay rejections so a blocked sound
 * can never throw into the socket handler.
 */

const SOURCES = [
  { src: "/sounds/message-in.mp3", type: "audio/mpeg" },
  { src: "/sounds/message-in.ogg", type: "audio/ogg; codecs=vorbis" },
];

const VOLUME = 0.5;
// At most one sound per 800ms so a burst of messages does not stack.
const THROTTLE_MS = 800;
const UNLOCK_EVENTS = ["pointerdown", "touchend", "keydown"];

let audio = null;
let lastPlayedAt = 0;
let unlockInstalled = false;
let removeUnlockListeners = null;

/** Prefers the mp3, falling back to ogg only when mp3 cannot be played. */
const pickSource = () => {
  if (typeof document === "undefined") return SOURCES[0].src;

  try {
    const probe = document.createElement("audio");
    for (const source of SOURCES) {
      if (!probe.canPlayType || probe.canPlayType(source.type)) {
        return source.src;
      }
    }
  } catch {
    // Fall through to the primary source.
  }

  return SOURCES[0].src;
};

const ensureAudio = () => {
  if (typeof window === "undefined" || typeof Audio === "undefined") return null;

  if (audio) return audio;

  try {
    audio = new Audio();
    audio.preload = "auto";
    audio.volume = VOLUME;
    audio.src = pickSource();
    audio.load?.();
  } catch {
    audio = null;
  }

  return audio;
};

/**
 * Plays the incoming-message sound. No-op when the setting is off or the
 * throttle window is still open. Returns whether a play was attempted.
 */
export const play = () => {
  if (!getMessageSoundsEnabled()) return false;

  const el = ensureAudio();
  if (!el) return false;

  const now = Date.now();
  if (now - lastPlayedAt < THROTTLE_MS) return false;
  lastPlayedAt = now;

  try {
    try {
      el.currentTime = 0;
    } catch {
      // Some browsers throw before metadata is ready; play from the start.
    }

    const result = el.play();
    // Autoplay/gesture rejection must never surface as an unhandled error.
    if (result && typeof result.catch === "function") {
      result.catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
};

/**
 * Unlocks audio on the first user gesture by playing muted and pausing
 * immediately. Returns whether an unlock attempt was made.
 */
export const unlock = () => {
  const el = ensureAudio();
  if (!el) return false;

  const previousVolume = el.volume;

  try {
    el.volume = 0;
    try {
      el.currentTime = 0;
    } catch {
      // Ignore; the muted play() below still counts as the gesture unlock.
    }

    const result = el.play();
    const finish = () => {
      try {
        el.pause();
        el.currentTime = 0;
      } catch {
        // Ignore pause failures.
      }
      el.volume = previousVolume;
    };

    if (result && typeof result.then === "function") {
      result.then(finish).catch(() => {
        el.volume = previousVolume;
      });
    } else {
      finish();
    }

    return true;
  } catch {
    el.volume = previousVolume;
    return false;
  }
};

const installUnlockListeners = () => {
  if (unlockInstalled || typeof window === "undefined") return;
  unlockInstalled = true;

  const handleFirstInteraction = () => {
    if (unlock()) {
      removeUnlockListeners?.();
    }
  };

  removeUnlockListeners = () => {
    for (const eventName of UNLOCK_EVENTS) {
      window.removeEventListener(eventName, handleFirstInteraction, true);
    }
    removeUnlockListeners = null;
  };

  for (const eventName of UNLOCK_EVENTS) {
    window.addEventListener(eventName, handleFirstInteraction, {
      capture: true,
      passive: true,
    });
  }
};

// Preload immediately and start listening for the first gesture as early as
// this module is imported (main.jsx imports it for this side effect).
if (typeof window !== "undefined") {
  ensureAudio();
  installUnlockListeners();
}
