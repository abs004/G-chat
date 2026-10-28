/**
 * Validation for the optional `avatarOptions` stored on a user.
 *
 * Only the categories supported by the DiceBear `adventurer` 7.x style are
 * accepted. Unknown keys, unknown variants and malformed colors are rejected
 * so the value can be passed safely to the avatar URL builder.
 */

const buildVariants = (prefix, count) =>
  Array.from({ length: count }, (_, index) => `${prefix}${String(index + 1).padStart(2, "0")}`);

const HAIR_VALUES = new Set([...buildVariants("short", 19), ...buildVariants("long", 26)]);
const EYE_VALUES = new Set(buildVariants("variant", 26));
const EYEBROW_VALUES = new Set(buildVariants("variant", 15));
const MOUTH_VALUES = new Set(buildVariants("variant", 30));
const GLASSES_VALUES = new Set(buildVariants("variant", 5));
const EARRINGS_VALUES = new Set(buildVariants("variant", 6));
const FEATURE_VALUES = new Set(["mustache", "blush", "birthmark", "freckles"]);

const HEX_COLOR = /^[a-fA-F0-9]{6}$/;

const RULES = new Map([
  ["hair", { kind: "variant", values: HAIR_VALUES, allowNone: true }],
  ["hairColor", { kind: "color" }],
  ["skinColor", { kind: "color" }],
  ["eyes", { kind: "variant", values: EYE_VALUES }],
  ["eyebrows", { kind: "variant", values: EYEBROW_VALUES }],
  ["mouth", { kind: "variant", values: MOUTH_VALUES }],
  ["glasses", { kind: "variant", values: GLASSES_VALUES, allowNone: true }],
  ["earrings", { kind: "variant", values: EARRINGS_VALUES, allowNone: true }],
  ["features", { kind: "variant", values: FEATURE_VALUES, allowNone: true }],
]);

/** Maximum number of category keys a client may send. */
export const AVATAR_OPTIONS_MAX_KEYS = RULES.size;

/**
 * Validates and normalizes an avatarOptions payload.
 *
 * @param {unknown} input
 * @returns {{ ok: true, value: Record<string, string> } | { ok: false, error: string }}
 */
export const sanitizeAvatarOptions = (input) => {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "avatarOptions must be an object" };
  }

  const keys = Object.keys(input);
  if (keys.length > AVATAR_OPTIONS_MAX_KEYS) {
    return {
      ok: false,
      error: `avatarOptions supports at most ${AVATAR_OPTIONS_MAX_KEYS} properties`,
    };
  }

  const value = {};

  for (const key of keys) {
    const rule = RULES.get(key);
    if (!rule) {
      return { ok: false, error: `Unsupported avatar option "${key}"` };
    }

    const option = input[key];
    if (typeof option !== "string") {
      return { ok: false, error: `Avatar option "${key}" must be a string` };
    }

    if (rule.kind === "color") {
      if (!HEX_COLOR.test(option)) {
        return { ok: false, error: `Invalid color for "${key}"` };
      }
      value[key] = option.toLowerCase();
      continue;
    }

    if (option === "none") {
      if (!rule.allowNone) {
        return { ok: false, error: `Invalid value for "${key}"` };
      }
      value[key] = option;
      continue;
    }

    if (!rule.values.has(option)) {
      return { ok: false, error: `Invalid value for "${key}"` };
    }

    value[key] = option;
  }

  return { ok: true, value };
};

/**
 * Builds the partial update for PATCH /avatar.
 *
 * Omitting `avatarOptions` leaves the stored options untouched (legacy
 * clients), while sending `{}` explicitly clears customization.
 *
 * @param {unknown} body
 * @returns {{ ok: true, update: Record<string, unknown> } | { ok: false, error: string }}
 */
export const buildAvatarUpdate = (body) => {
  const { avatarSeed, avatarOptions } = body ?? {};

  if (avatarSeed === undefined && avatarOptions === undefined) {
    return { ok: false, error: "No avatar changes provided" };
  }

  const update = {};

  if (avatarSeed !== undefined) {
    if (
      typeof avatarSeed !== "string" ||
      avatarSeed.trim() === "" ||
      avatarSeed.length > 50
    ) {
      return { ok: false, error: "Invalid avatarSeed provided" };
    }
    update.avatarSeed = avatarSeed.trim();
  }

  if (avatarOptions !== undefined) {
    const result = sanitizeAvatarOptions(avatarOptions);
    if (!result.ok) {
      return { ok: false, error: result.error };
    }
    update.avatarOptions = result.value;
  }

  return { ok: true, update };
};

export default sanitizeAvatarOptions;
