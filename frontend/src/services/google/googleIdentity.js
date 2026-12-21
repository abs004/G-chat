/**
 * Google Identity Services (GIS) loader.
 *
 * The script is loaded at most once per page, no matter how many times Login /
 * Signup mount (including React StrictMode double-mounts and route changes).
 * No client secret, OAuth redirect, One Tap or access tokens are involved.
 */

export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || "";

const SCRIPT_SRC = "https://accounts.google.com/gsi/client";
const SCRIPT_ID = "g-chat-google-gsi";

let scriptPromise = null;
let initializedClientId = null;
let credentialHandler = null;

export const isGoogleIdentityLoaded = () =>
  typeof window !== "undefined" && Boolean(window.google?.accounts?.id);

/** Loads https://accounts.google.com/gsi/client exactly once. */
export const loadGoogleIdentityScript = () => {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Google Identity Services unavailable"));
  }
  if (isGoogleIdentityLoaded()) return Promise.resolve(window.google);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise((resolve, reject) => {
    const succeed = () => {
      if (isGoogleIdentityLoaded()) {
        resolve(window.google);
      } else {
        scriptPromise = null;
        reject(new Error("Google Identity Services failed to initialise"));
      }
    };
    const fail = () => {
      scriptPromise = null;
      document.getElementById(SCRIPT_ID)?.remove();
      reject(new Error("Google Identity Services failed to load"));
    };

    const existing =
      document.getElementById(SCRIPT_ID) ||
      document.querySelector(`script[src="${SCRIPT_SRC}"]`);

    if (existing) {
      if (isGoogleIdentityLoaded()) {
        resolve(window.google);
        return;
      }
      existing.addEventListener("load", succeed, { once: true });
      existing.addEventListener("error", fail, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.id = SCRIPT_ID;
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener("load", succeed, { once: true });
    script.addEventListener("error", fail, { once: true });
    document.head.appendChild(script);
  });

  return scriptPromise;
};

/**
 * Initialises GIS once per client id. `onCredential` is stored at module level
 * so StrictMode remounts do not add duplicate callbacks.
 */
export const initializeGoogleIdentity = async (onCredential) => {
  credentialHandler = onCredential;
  const google = await loadGoogleIdentityScript();

  if (initializedClientId !== GOOGLE_CLIENT_ID) {
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      hd: "gecskp.ac.in",
      auto_select: false,
      callback: (response) => {
        credentialHandler?.(response);
      },
    });
    initializedClientId = GOOGLE_CLIENT_ID;
  }

  return google;
};

/** Clears the callback only if it still belongs to the unmounting component. */
export const unregisterGoogleCredentialHandler = (handler) => {
  if (credentialHandler === handler) credentialHandler = null;
};

/** Clears Google's auto-select state (used on logout, especially shared PCs). */
export const disableGoogleAutoSelect = () => {
  try {
    if (isGoogleIdentityLoaded()) {
      window.google.accounts.id.disableAutoSelect();
    }
  } catch {
    // GIS not loaded / partially loaded — logout must still work.
  }
};
