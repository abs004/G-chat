/**
 * Frontend-only PWA install (add-to-home-screen) state.
 *
 * This module is intentionally framework-free so the `beforeinstallprompt`
 * event is captured as early as possible (it is imported for its side effects
 * from main.jsx). React components subscribe through useInstallPrompt().
 *
 * Nothing in here touches auth, chat or game state. It only reads/writes a
 * handful of namespaced localStorage/sessionStorage keys inside try/catch.
 */

const STORAGE_KEYS = {
  visits: "gchat_install_visits",
  visitCountedThisSession: "gchat_install_visit_counted",
  dismissedUntil: "gchat_install_dismissed_until",
  hintDismissedUntil: "gchat_install_hint_dismissed_until",
  bannerShownThisSession: "gchat_install_banner_shown",
  chatCompleted: "gchat_install_chat_completed",
  standaloneNoticeSeen: "gchat_standalone_notify_notice_seen",
};

const DISMISS_DAYS = 14;
const DISMISS_MS = DISMISS_DAYS * 24 * 60 * 60 * 1000;

// The deferred beforeinstallprompt event. It can only be used once.
let deferredPrompt = null;

// Set when `appinstalled` fires, so the UI disappears immediately even before
// the page is reopened in standalone display mode.
let installedThisSession = false;

// In-memory fallback for the "one banner per session" rule in case
// sessionStorage is unavailable.
let bannerShownInMemory = false;

let storageAvailability = null;
let snapshot = null;

const listeners = new Set();

// ── Safe storage helpers ──────────────────────────────────────────────────────

const canUseStorage = () => {
  if (storageAvailability !== null) return storageAvailability;
  if (typeof window === "undefined") {
    storageAvailability = false;
    return storageAvailability;
  }
  try {
    const probe = "__gchat_install_probe__";
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
    storageAvailability = true;
  } catch {
    storageAvailability = false;
  }
  return storageAvailability;
};

const readLocal = (key) => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeLocal = (key, value) => {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
};

const readSession = (key) => {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeSession = (key, value) => {
  try {
    window.sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
};

// ── Device / browser detection ────────────────────────────────────────────────

const getUserAgent = () =>
  typeof navigator !== "undefined" ? navigator.userAgent || "" : "";

export const isStandaloneMode = () => {
  if (typeof window === "undefined") return false;
  try {
    if (window.matchMedia?.("(display-mode: standalone)")?.matches) return true;
  } catch {
    // Ignore matchMedia failures and fall back to the Safari flag.
  }
  return window.navigator.standalone === true;
};

const isIOSDevice = () => {
  if (typeof navigator === "undefined") return false;
  const ua = getUserAgent();
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  // iPadOS 13+ reports itself as a Mac, but has a touch screen.
  return (
    navigator.platform === "MacIntel" &&
    typeof navigator.maxTouchPoints === "number" &&
    navigator.maxTouchPoints > 1
  );
};

const isIOSSafari = () => {
  if (!isIOSDevice()) return false;
  const ua = getUserAgent();
  // Every iOS browser uses WebKit; only Safari can add to the Home Screen.
  return /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|Chrome|Android/i.test(ua);
};

const IN_APP_BROWSER_PATTERN =
  /Instagram|FBAN|FBAV|FBIOS|FB_IAB|WhatsApp|MicroMessenger|Line\/|Twitter|LinkedInApp|Snapchat|TikTok|musical_ly|Pinterest|Reddit|GSA\/|Telegram|KAKAOTALK/i;

const isInAppBrowser = () => IN_APP_BROWSER_PATTERN.test(getUserAgent());

// ── Visit / eligibility tracking ──────────────────────────────────────────────

const readVisitCount = () => {
  const value = Number.parseInt(readLocal(STORAGE_KEYS.visits) || "0", 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
};

/** Counts at most one visit per browser session (tab), never per route. */
const recordVisitOnce = () => {
  if (!canUseStorage()) return;
  if (readSession(STORAGE_KEYS.visitCountedThisSession) === "1") return;

  writeSession(STORAGE_KEYS.visitCountedThisSession, "1");
  writeLocal(STORAGE_KEYS.visits, String(readVisitCount() + 1));
};

const readDismissedUntil = (key) => {
  const raw = Number.parseInt(readLocal(key) || "0", 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
};

export const hasShownInstallBannerThisSession = () =>
  bannerShownInMemory || readSession(STORAGE_KEYS.bannerShownThisSession) === "1";

export const markInstallBannerShown = () => {
  bannerShownInMemory = true;
  writeSession(STORAGE_KEYS.bannerShownThisSession, "1");
};

export const markChatCompleted = () => {
  if (!canUseStorage()) return;
  if (readLocal(STORAGE_KEYS.chatCompleted) === "1") return;
  writeLocal(STORAGE_KEYS.chatCompleted, "1");
  refresh();
};

export const hasSeenStandaloneNotifyNotice = () =>
  readLocal(STORAGE_KEYS.standaloneNoticeSeen) === "1";

export const markStandaloneNotifyNoticeSeen = () => {
  writeLocal(STORAGE_KEYS.standaloneNoticeSeen, "1");
};

// ── Snapshot ──────────────────────────────────────────────────────────────────

const buildSnapshot = () => {
  const installed = installedThisSession || isStandaloneMode();
  const inAppBrowser = isInAppBrowser();
  const storageOk = canUseStorage();

  // Install UI is never shown when the app is already running standalone.
  if (installed) {
    return {
      installed,
      inAppBrowser,
      mode: null,
      canPrompt: false,
      iosManual: false,
      canInstall: false,
      menuVisible: false,
      shouldOfferBanner: false,
    };
  }

  const canPrompt = Boolean(deferredPrompt);
  const iosManual = !inAppBrowser && isIOSSafari();
  const canInstall = canPrompt || iosManual;

  let mode = null;
  if (inAppBrowser) mode = "inapp";
  else if (canPrompt) mode = "native";
  else if (iosManual) mode = "ios";

  const dismissedUntil = storageOk
    ? readDismissedUntil(STORAGE_KEYS.dismissedUntil)
    : 0;
  const hintDismissedUntil = storageOk
    ? readDismissedUntil(STORAGE_KEYS.hintDismissedUntil)
    : 0;
  const hintDismissed = hintDismissedUntil > Date.now();

  // Usage gate: show only after a completed chat or on the 2nd visit.
  // If storage is unavailable, default to not showing anything.
  const visits = storageOk ? readVisitCount() : 0;
  const completedChat =
    storageOk && readLocal(STORAGE_KEYS.chatCompleted) === "1";
  const usageEligible = completedChat || visits >= 2;

  // The in-app hint is shown immediately (the link usually opens as a first
  // visit and the user may never come back). Everything else waits for usage.
  const shouldOfferBanner =
    storageOk &&
    (mode === "inapp"
      ? !hintDismissed
      : dismissedUntil <= Date.now() && canInstall && usageEligible);

  return {
    installed,
    inAppBrowser,
    mode,
    canPrompt,
    iosManual,
    canInstall,
    menuVisible: canInstall,
    shouldOfferBanner,
  };
};

function refresh() {
  snapshot = buildSnapshot();
  for (const listener of listeners) listener();
}

export const getInstallSnapshot = () => {
  if (!snapshot) snapshot = buildSnapshot();
  return snapshot;
};

export const subscribeInstall = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

// ── Actions ───────────────────────────────────────────────────────────────────

/**
 * Shows the native Chromium install prompt (Android/desktop).
 * The stored event is single-use, so it is cleared before prompting.
 */
export const promptInstall = async () => {
  if (!deferredPrompt) {
    refresh();
    return { outcome: "unavailable" };
  }

  const installEvent = deferredPrompt;
  deferredPrompt = null;
  markInstallBannerShown();

  try {
    installEvent.prompt();
    const choice = await installEvent.userChoice;
    return choice || { outcome: "dismissed" };
  } catch (error) {
    console.warn("[PWA] Install prompt failed:", error);
    return { outcome: "error" };
  } finally {
    // Re-evaluate so the banner/menu hide themselves when appropriate.
    refresh();
  }
};

/** Dismisses the banner for 14 days. The menu item is intentionally kept. */
export const dismissInstallBanner = (mode) => {
  markInstallBannerShown();
  if (canUseStorage()) {
    const key =
      mode === "inapp"
        ? STORAGE_KEYS.hintDismissedUntil
        : STORAGE_KEYS.dismissedUntil;
    writeLocal(key, String(Date.now() + DISMISS_MS));
  }
  refresh();
};

// ── Early event wiring ────────────────────────────────────────────────────────

if (typeof window !== "undefined") {
  recordVisitOnce();

  window.addEventListener("beforeinstallprompt", (event) => {
    // Keep the event so our own Install button can call prompt() instead of
    // letting Chrome show its default mini-infobar.
    event.preventDefault();
    deferredPrompt = event;
    refresh();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    installedThisSession = true;
    markInstallBannerShown();
    refresh();
  });

  try {
    const standaloneQuery = window.matchMedia("(display-mode: standalone)");
    if (standaloneQuery?.addEventListener) {
      standaloneQuery.addEventListener("change", refresh);
    } else if (standaloneQuery?.addListener) {
      standaloneQuery.addListener(refresh);
    }
  } catch {
    // matchMedia is optional; the snapshot falls back to navigator.standalone.
  }
}

refresh();
