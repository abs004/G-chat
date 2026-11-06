import { OAuth2Client } from "google-auth-library";
import env from "../config/env.js";

const MAX_ID_TOKEN_LENGTH = 4096;

/**
 * Verifies a Google Identity Services ID token ("credential") server-side.
 *
 * google-auth-library verifies the signature, issuer, audience and expiry.
 * This wrapper additionally enforces the input type/length and that Google
 * itself marked the email as verified.
 *
 * This is the single seam the integration tests stub; nothing else in the
 * codebase should call google-auth-library directly.
 *
 * @param {string} idToken
 * @returns {Promise<{ sub: string, email: string, emailVerified: boolean, hd?: string }>}
 */
const verifyGoogleIdToken = async (idToken) => {
  if (typeof idToken !== "string" || idToken.length === 0 || idToken.length > MAX_ID_TOKEN_LENGTH) {
    throw new Error("Invalid Google ID token");
  }

  if (!env.GOOGLE_CLIENT_ID) {
    throw new Error("Google sign-in is not configured");
  }

  const client = new OAuth2Client(env.GOOGLE_CLIENT_ID);
  const ticket = await client.verifyIdToken({
    idToken,
    audience: env.GOOGLE_CLIENT_ID,
  });

  const payload = ticket.getPayload();
  if (!payload) throw new Error("Invalid Google ID token");

  // Never trust a client-sent email/claim: only Google's verified payload counts.
  if (payload.email_verified !== true) {
    throw new Error("Google email is not verified");
  }
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw new Error("Google ID token is missing a subject");
  }

  return {
    sub: payload.sub,
    email: typeof payload.email === "string" ? payload.email : "",
    emailVerified: payload.email_verified === true,
    hd: typeof payload.hd === "string" ? payload.hd : undefined,
  };
};

/**
 * Default-exported object so tests can replace `verifyGoogleIdToken` without
 * module-loader mocking. Production code calls the property at request time.
 */
const googleAuth = { verifyGoogleIdToken };

export { verifyGoogleIdToken };
export default googleAuth;
