import { createContext, useContext, useState, useCallback, useRef, useEffect } from "react";
import { API_BASE_URL } from "../constants/config.js";
import { normalizeAvatarOptions } from "../constants/avatarOptions.js";
import { disableGoogleAutoSelect } from "../services/google/googleIdentity.js";
import {
  getToken,
  setToken,
  removeToken,
  getStoredUserId,
  isTokenExpired,
} from "../utils/token.js";
import {
  refreshError,
  isTemporaryRefreshError,
} from "../utils/refreshError.js";

/** Reads avatar options from localStorage, tolerating missing/corrupt values. */
const readStoredAvatarOptions = () => {
  try {
    const raw = localStorage.getItem("avatarOptions");
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? normalizeAvatarOptions(parsed)
      : {};
  } catch {
    return {};
  }
};

/**
 * AuthContext provides authentication state across the entire app.
 * Components read userId / token and call login / logout without
 * touching localStorage or decoding JWTs themselves.
 *
 * authReady: false while the startup token-validation / silent-refresh
 * is in progress. Protected routes must wait for authReady before
 * deciding whether to render or redirect, preventing the flash of
 * content (or premature redirect to /login) on page reload.
 */
const AuthContext = createContext(null);

/** Generic retryable response used when a refresh is temporarily unavailable. */
const serviceUnavailableResponse = () =>
  new Response(
    JSON.stringify({
      success: false,
      code: "SERVICE_UNAVAILABLE",
      message: "The service is temporarily unavailable. Please try again shortly.",
    }),
    {
      status: 503,
      headers: { "Content-Type": "application/json", "Retry-After": "60" },
    }
  );

/**
 * Performs a silent token refresh using the stored refreshToken.
 * Returns the new access token on success, or throws on failure.
 * Exported so socketService can reuse the same logic without duplicating it.
 */
export const silentRefresh = async () => {
  const storedRefreshToken = localStorage.getItem("refreshToken");
  if (!storedRefreshToken) throw refreshError("No refresh token stored");

  const refreshRes = await fetch(`${API_BASE_URL}/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken: storedRefreshToken }),
  });

  if (!refreshRes.ok) throw refreshError("Refresh failed", refreshRes.status);

  const data = await refreshRes.json();
  const payload = data?.data ?? data;
  const newToken = payload?.token;
  const newRefreshToken = payload?.refreshToken;

  if (!newToken) throw new Error("No token in refresh response");

  setToken(newToken);
  if (newRefreshToken) {
    localStorage.setItem("refreshToken", newRefreshToken);
  }

  return payload;
};

/**
 * Best-effort: detach only this browser's push subscription on logout.
 *
 * A user may be logged in on several devices. The server stores one document
 * per user, so sending DELETE would detach the account everywhere. Instead we
 * read this browser's current PushSubscription endpoint and ask the server to
 * detach only when it matches. No browser subscription means no request.
 */
const detachThisBrowserSubscription = async (authToken, authenticatedFetch) => {
  if (!authToken || typeof authenticatedFetch !== "function") return;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }

  try {
    const registration = navigator.serviceWorker.getRegistration
      ? await navigator.serviceWorker.getRegistration()
      : null;
    const subscription = await registration?.pushManager?.getSubscription?.();
    const endpoint = subscription?.endpoint;
    if (!endpoint) return;

    await authenticatedFetch(`${API_BASE_URL}/push/detach`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ endpoint }),
      // Teardown must never trigger a refresh or a second logout.
      _isRetry: true,
    });
  } catch {
    // Best effort: logout must proceed regardless.
  }
};

export const AuthProvider = ({ children }) => {
  const [token, setTokenState] = useState(() => getToken());
  const [userId, setUserId] = useState(() => getStoredUserId());
  const [isAdmin, setIsAdmin] = useState(() => localStorage.getItem("isAdmin") === "true");
  const [avatarSeed, setAvatarSeed] = useState(() => localStorage.getItem("avatarSeed") || "default");
  const [avatarOptions, setAvatarOptions] = useState(readStoredAvatarOptions);
  const [nickname, setNickname] = useState(() => localStorage.getItem("nickname") || null);

  /**
   * authReady starts false and flips to true once the startup check
   * (token still valid OR silent refresh OR confirmed logged-out) completes.
   * Protected routes render null / a spinner until this is true.
   */
  const [authReady, setAuthReady] = useState(false);

  // Ref so the refresh logic always reads the latest logout without stale closure.
  const logoutRef = useRef(null);
  // Ref so logout can use the authenticated fetch wrapper defined below without
  // a use-before-define dependency cycle.
  const authFetchRef = useRef(null);

  /** Stores the token, updates userId, isAdmin, avatarSeed, avatarOptions, refreshToken, and nickname from the login response. */
  const login = useCallback((newToken, adminFlag = false, seed = "default", refreshToken = null, nick = null, options = {}) => {
    setToken(newToken);
    setTokenState(newToken);
    setUserId(getStoredUserId());
    const isAdminBool = Boolean(adminFlag);
    localStorage.setItem("isAdmin", isAdminBool ? "true" : "false");
    setIsAdmin(isAdminBool);
    localStorage.setItem("avatarSeed", seed);
    setAvatarSeed(seed);
    const nextOptions = normalizeAvatarOptions(options);
    localStorage.setItem("avatarOptions", JSON.stringify(nextOptions));
    setAvatarOptions(nextOptions);
    if (refreshToken) {
      localStorage.setItem("refreshToken", refreshToken);
    }
    localStorage.setItem("nickname", nick || "");
    setNickname(nick || null);
  }, []);

  /** Updates the user's nickname locally after a successful PATCH /nickname call. */
  const updateNickname = useCallback((newNickname) => {
    setNickname(newNickname || null);
    localStorage.setItem("nickname", newNickname || "");
  }, []);

  /** Updates the user's avatar seed locally. */
  const updateAvatarSeed = useCallback((seed) => {
    localStorage.setItem("avatarSeed", seed);
    setAvatarSeed(seed);
  }, []);

  /** Updates the user's avatar customization locally. */
  const updateAvatarOptions = useCallback((options) => {
    const nextOptions = normalizeAvatarOptions(options);
    localStorage.setItem("avatarOptions", JSON.stringify(nextOptions));
    setAvatarOptions(nextOptions);
  }, []);

  /** Clears auth state and removes all auth tokens from storage. */
  const logout = useCallback(() => {
    const authToken = getToken();

    // Best-effort: detach only this browser's push subscription while the
    // token is still valid. Fire-and-forget with _isRetry so a 401 during
    // teardown never starts a refresh or another logout. Failures are ignored
    // and logout never waits for the request.
    detachThisBrowserSubscription(authToken, authFetchRef.current);

    removeToken();
    setTokenState(null);
    setUserId(null);
    setIsAdmin(false);
    setAvatarSeed("default");
    setAvatarOptions({});
    setNickname(null);
    localStorage.removeItem("isAdmin");
    localStorage.removeItem("termsAccepted");
    localStorage.removeItem("avatarSeed");
    localStorage.removeItem("avatarOptions");
    localStorage.removeItem("refreshToken");
    localStorage.removeItem("nickname");
    // Shared lab PCs: clear Google's auto-select state when GIS is available.
    // Safe no-op when the script was never loaded.
    disableGoogleAutoSelect();
    // Best-effort: notify the server (reserved for future token revocation).
    fetch(`${API_BASE_URL}/logout`, { method: "POST" }).catch(() => {});
  }, []);

  // Keep the ref in sync so refresh logic always calls the latest logout.
  logoutRef.current = logout;

  // ── Startup auth initialization ────────────────────────────────────────────
  // Runs once on mount. Inspects the stored access token:
  //   - If valid (not expired)   → continue as authenticated.
  //   - If expired/missing       → attempt silent refresh via localStorage refreshToken.
  //   - If refresh also fails    → clear all auth state (treat as logged out).
  // Only sets authReady=true after this process resolves, preventing protected
  // routes from rendering with stale/expired credentials.
  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;

    const initialize = async () => {
      const storedToken = getToken();

      if (storedToken && !isTokenExpired(storedToken)) {
        // Token is still valid — nothing to do.
        setAuthReady(true);
        return;
      }

      // Token is expired or absent — try a silent refresh.
      const storedRefreshToken = localStorage.getItem("refreshToken");
      if (!storedRefreshToken) {
        // No refresh token either; user is genuinely logged out.
        // Clear any stale access token that might remain.
        if (storedToken) removeToken();
        setTokenState(null);
        setUserId(null);
        setAuthReady(true);
        return;
      }

      try {
        const payload = await silentRefresh();
        if (cancelled) return;
        setTokenState(payload.token);
        setUserId(getStoredUserId());
        
        if (payload.isAdmin !== undefined) {
          const adminFlag = Boolean(payload.isAdmin);
          setIsAdmin(adminFlag);
          localStorage.setItem("isAdmin", adminFlag ? "true" : "false");
        }
        if (payload.avatarSeed !== undefined) {
          setAvatarSeed(payload.avatarSeed);
          localStorage.setItem("avatarSeed", payload.avatarSeed);
        }
        if (payload.avatarOptions !== undefined) {
          const nextOptions = normalizeAvatarOptions(payload.avatarOptions);
          setAvatarOptions(nextOptions);
          localStorage.setItem("avatarOptions", JSON.stringify(nextOptions));
        }
      } catch (err) {
        if (cancelled) return;

        if (isTemporaryRefreshError(err)) {
          // Temporary outage: never clear tokens or log out. If an access
          // token exists (even expired), render the app and let authFetch
          // retry the refresh on demand instead of redirecting to /login.
          if (getToken()) {
            setAuthReady(true);
          } else {
            // No access token yet: retry without sending the user to /login.
            retryTimer = setTimeout(initialize, 5000);
          }
          return;
        }

        // Definitive failure (invalid/expired refresh token or banned).
        logoutRef.current?.();
      }

      if (!cancelled) setAuthReady(true);
    };

    initialize();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, []); // Intentionally runs only once on mount

  /**
   * Wraps fetch with 401 retry logic:
   *   1. Read refreshToken from localStorage and POST to /refresh.
   *   2. Retry the original request with the new access token.
   *   3. Log out if refresh fails.
   */
  const authFetch = useCallback(async (input, init = {}) => {
    const url = typeof input === "string" ? input : input?.url ?? "";

    // Skip intercepting auth routes to prevent infinite loops
    const isAuthRoute =
      url.includes("/refresh") ||
      url.includes("/login") ||
      url.includes("/logout");

    const response = await fetch(input, init);

    if (response.status === 401 && !init._isRetry && !isAuthRoute) {
      try {
        const payload = await silentRefresh();

        // Update React state so SocketContext and other consumers stay in sync
        setTokenState(payload.token);
        setUserId(getStoredUserId());
        
        if (payload.isAdmin !== undefined) {
          const adminFlag = Boolean(payload.isAdmin);
          setIsAdmin(adminFlag);
          localStorage.setItem("isAdmin", adminFlag ? "true" : "false");
        }
        if (payload.avatarSeed !== undefined) {
          setAvatarSeed(payload.avatarSeed);
          localStorage.setItem("avatarSeed", payload.avatarSeed);
        }
        if (payload.avatarOptions !== undefined) {
          const nextOptions = normalizeAvatarOptions(payload.avatarOptions);
          setAvatarOptions(nextOptions);
          localStorage.setItem("avatarOptions", JSON.stringify(nextOptions));
        }

        // Retry the original request with the new token
        const retryInit = {
          ...init,
          _isRetry: true,
          headers: {
            ...(init.headers || {}),
            Authorization: `Bearer ${payload.token}`,
          },
        };

        return fetch(input, retryInit);
      } catch (err) {
        if (isTemporaryRefreshError(err)) {
          // Temporary server/network outage: keep the session and return a
          // retryable 503 so callers show an error instead of logging out.
          return serviceUnavailableResponse();
        }
        // Refresh definitively failed (expired/invalid refresh token) — force logout
        logoutRef.current?.();
      }
    }

    return response;
  }, []);

  // Keep the ref in sync so logout can call the authenticated wrapper.
  authFetchRef.current = authFetch;

  return (
    <AuthContext.Provider value={{ token, userId, isAdmin, avatarSeed, avatarOptions, nickname, authReady, login, logout, updateAvatarSeed, updateAvatarOptions, updateNickname, authenticatedFetch: authFetch }}>
      {children}
    </AuthContext.Provider>
  );
};

/** Convenience hook — components use this instead of useContext(AuthContext). */
export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
};

export default AuthContext;