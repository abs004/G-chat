import { useSyncExternalStore } from "react";
import {
  getMessageSoundsEnabled,
  setMessageSoundsEnabled,
  subscribeMessageSoundSettings,
} from "../services/sound/soundSettings.js";

/**
 * Subscribes to the shared "Message sounds" preference.
 * Returns the live value plus the setter so Settings can toggle it without a
 * reload while the chat hook reads the same module-level state.
 */
export default function useMessageSoundSetting() {
  const enabled = useSyncExternalStore(
    subscribeMessageSoundSettings,
    getMessageSoundsEnabled,
    () => true
  );

  return {
    enabled,
    setEnabled: setMessageSoundsEnabled,
  };
}
