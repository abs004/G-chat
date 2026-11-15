import { useSyncExternalStore } from "react";
import {
  dismissInstallBanner,
  getInstallSnapshot,
  promptInstall,
  subscribeInstall,
} from "../services/install/pwaInstall.js";

/**
 * Subscribes to the shared PWA install state captured in pwaInstall.js.
 *
 * Returns the current install snapshot plus the two actions that make sense
 * for a UI surface: promptInstall() (native Chromium prompt) and
 * dismissBanner() (24-hour banner suppression; the menu item stays available).
 */
export default function useInstallPrompt() {
  const snapshot = useSyncExternalStore(
    subscribeInstall,
    getInstallSnapshot,
    getInstallSnapshot
  );

  return {
    ...snapshot,
    promptInstall,
    dismissBanner: dismissInstallBanner,
  };
}
