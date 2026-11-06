/**
 * Shared email helpers.
 *
 * The college domain is defined exactly once here so signup, password login
 * and Google sign-in can never drift apart.
 */

export const COLLEGE_EMAIL_DOMAIN = "@gecskp.ac.in";
export const COLLEGE_HD = "gecskp.ac.in";

/** Trims and lowercases an email address. Returns "" for non-strings. */
export const normalizeEmail = (email) =>
  typeof email === "string" ? email.trim().toLowerCase() : "";

/**
 * True only for an exact `local@gecskp.ac.in` address with a non-empty local
 * part and no whitespace. Subdomains (`a@sub.gecskp.ac.in`), lookalikes
 * (`a@gecskp.ac.in.evil.com`, `a@evilgecskp.ac.in`) and a bare
 * `@gecskp.ac.in` are all rejected.
 */
export const isCollegeEmail = (email) => {
  const normalized = normalizeEmail(email);
  if (!normalized || /\s/.test(normalized)) return false;
  if (!normalized.endsWith(COLLEGE_EMAIL_DOMAIN)) return false;

  const localPart = normalized.slice(0, -COLLEGE_EMAIL_DOMAIN.length);
  return localPart.length > 0 && !localPart.includes("@");
};

/** Escapes user input before it is embedded in a MongoDB regular expression. */
export const escapeRegex = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Builds a case-insensitive exact-match expression for an email.
 * Used to find legacy accounts whose stored email still has mixed case.
 */
export const emailEqualsInsensitive = (email) => ({
  $regex: `^${escapeRegex(normalizeEmail(email))}$`,
  $options: "i",
});
