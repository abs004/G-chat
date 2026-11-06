import { useCallback, useEffect, useRef, useState } from "react";
import { googleLogin } from "../../services/api/authApi.js";
import { usePostLogin } from "../../hooks/usePostLogin.js";
import {
  GOOGLE_CLIENT_ID,
  initializeGoogleIdentity,
  unregisterGoogleCredentialHandler,
} from "../../services/google/googleIdentity.js";

const UNAVAILABLE_HINT =
  "Google sign-in isn't available in this browser. Use email and password, or open G-Chat in Chrome or Safari.";

/**
 * Official Google Identity Services button.
 *
 * - Renders nothing when VITE_GOOGLE_CLIENT_ID is missing.
 * - Loads the GIS script once and never uses One Tap / redirect mode.
 * - Shows a muted fallback hint when the script or button cannot load
 *   (common in Instagram / WhatsApp in-app webviews).
 */
export default function GoogleSignInButton({ onError }) {
  const containerRef = useRef(null);
  const postLogin = usePostLogin();
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);

  const busyRef = useRef(false);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const handleCredential = useCallback(
    async (response) => {
      const credential = response?.credential;
      if (!credential || busyRef.current) {
        if (!credential) onErrorRef.current?.("Google sign-in failed");
        return;
      }

      busyRef.current = true;
      setBusy(true);
      onErrorRef.current?.("");

      try {
        const data = await googleLogin(credential);
        postLogin(data);
      } catch (err) {
        onErrorRef.current?.(err.message || "Google sign-in failed");
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [postLogin]
  );

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return undefined;

    let cancelled = false;
    let observer = null;
    let mutationObserver = null;
    let google = null;

    const enforceTapTarget = () => {
      const host = containerRef.current;
      if (!host) return;
      // GIS "large" is 40px tall. Stretch the actual clickable node (and its
      // wrapper/iframe) to the 44px mobile tap-target minimum.
      const nodes = [
        host.firstElementChild,
        host.querySelector('div[role="button"]'),
        host.querySelector("iframe"),
      ];
      for (const node of nodes) {
        if (node) node.style.height = "44px";
      }
    };

    const renderButton = () => {
      const host = containerRef.current;
      if (!host || !google || cancelled) return;
      const available = Math.floor(host.clientWidth || 0);
      // GIS accepts 200–400px. Keep it inside the panel at 390px viewports.
      const width = Math.max(200, Math.min(400, available || 300));
      try {
        host.replaceChildren();
        google.accounts.id.renderButton(host, {
          theme: "outline",
          size: "large",
          text: "continue_with",
          shape: "rectangular",
          logo_alignment: "left",
          width,
        });
        enforceTapTarget();
      } catch {
        if (!cancelled) setUnavailable(true);
      }
    };

    (async () => {
      try {
        google = await initializeGoogleIdentity(handleCredential);
        if (cancelled) return;
        renderButton();

        if (typeof MutationObserver !== "undefined" && containerRef.current) {
          mutationObserver = new MutationObserver(enforceTapTarget);
          mutationObserver.observe(containerRef.current, {
            childList: true,
            subtree: true,
          });
        }

        if (typeof ResizeObserver !== "undefined" && containerRef.current) {
          observer = new ResizeObserver(renderButton);
          observer.observe(containerRef.current);
        }
      } catch {
        if (!cancelled) setUnavailable(true);
      }
    })();

    return () => {
      cancelled = true;
      observer?.disconnect();
      mutationObserver?.disconnect();
      unregisterGoogleCredentialHandler(handleCredential);
    };
  }, [handleCredential]);

  if (!GOOGLE_CLIENT_ID) return null;

  return (
    <div className="w-full">
      <div
        ref={containerRef}
        aria-busy={busy}
        className={`w-full min-h-[44px] flex items-center justify-center overflow-hidden ${busy ? "opacity-60 pointer-events-none" : ""}`}
      />
      {unavailable && (
        <p className="text-xs text-gray-500 leading-relaxed text-center mt-3">
          {UNAVAILABLE_HINT}
        </p>
      )}
    </div>
  );
}
