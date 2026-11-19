import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";

/**
 * Shared post-login routine used by password login and Google sign-in.
 *
 * Behaviour is intentionally identical to the original Login.jsx flow:
 *   1. Persist the session through AuthContext (signature unchanged).
 *   2. Mark termsAccepted and route to /terms when the server says false.
 *   3. Otherwise route to /avatar-setup when there is no nickname.
 *   4. Otherwise route to /chat-landing.
 */
export const usePostLogin = () => {
  const { login: storeAuth } = useAuth();
  const navigate = useNavigate();

  return useCallback(
    (data) => {
      storeAuth(
        data.token,
        data.isAdmin ?? false,
        data.avatarSeed ?? "default",
        data.refreshToken ?? null,
        data.nickname ?? null,
        data.avatarOptions ?? {}
      );

      // An existing nickname that now fails the unified filter is returned as
      // null with this flag. The setup screen explains why the field is empty.
      if (data.nicknameNeedsChange) {
        sessionStorage.setItem("nicknameNeedsChange", "true");
      }

      if (data.hasAcceptedTerms === false) {
        localStorage.setItem("termsAccepted", "false");
        navigate("/terms", { replace: true });
      } else if (!data.nickname) {
        localStorage.setItem("termsAccepted", "true");
        navigate("/avatar-setup", { replace: true });
      } else {
        localStorage.setItem("termsAccepted", "true");
        navigate("/chat-landing", { replace: true });
      }
    },
    [storeAuth, navigate]
  );
};
