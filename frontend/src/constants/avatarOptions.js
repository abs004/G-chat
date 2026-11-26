/**
 * DiceBear `adventurer` 7.x option catalog.
 *
 * Only options supported by the existing style are listed here. The catalog is
 * intentionally data-driven so the character creator UI stays generic.
 *
 * A missing category key means "Auto": DiceBear derives that value from the
 * avatar seed, exactly as it did before customization existed.
 */

const buildVariants = (prefix, count, label) =>
  Array.from({ length: count }, (_, index) => {
    const number = String(index + 1).padStart(2, "0");
    return { value: `${prefix}${number}`, label: `${label} ${number}` };
  });

export const HAIR_OPTIONS = [
  ...buildVariants("short", 19, "Short"),
  ...buildVariants("long", 26, "Long"),
];

export const EYE_OPTIONS = buildVariants("variant", 26, "Style");
export const EYEBROW_OPTIONS = buildVariants("variant", 15, "Brow");
export const MOUTH_OPTIONS = buildVariants("variant", 30, "Mouth");
export const GLASSES_OPTIONS = buildVariants("variant", 5, "Frame");
export const EARRINGS_OPTIONS = buildVariants("variant", 6, "Pair");

export const FEATURE_OPTIONS = [
  { value: "mustache", label: "Mustache" },
  { value: "blush", label: "Blush" },
  { value: "birthmark", label: "Birthmark" },
  { value: "freckles", label: "Freckles" },
];

/** Palette from the adventurer 7.x schema. */
export const HAIR_COLOR_OPTIONS = [
  { value: "ac6511", label: "Auburn" },
  { value: "cb6820", label: "Copper" },
  { value: "ab2a18", label: "Rust" },
  { value: "e5d7a3", label: "Platinum" },
  { value: "b9a05f", label: "Sandy" },
  { value: "796a45", label: "Ash brown" },
  { value: "6a4e35", label: "Chestnut" },
  { value: "562306", label: "Dark brown" },
  { value: "0e0e0e", label: "Black" },
  { value: "afafaf", label: "Silver" },
  { value: "3eac2c", label: "Green" },
  { value: "85c2c6", label: "Mint" },
  { value: "dba3be", label: "Pink" },
  { value: "592454", label: "Plum" },
];

/** Skin tones from the adventurer 7.x schema. */
export const SKIN_TONE_OPTIONS = [
  { value: "f2d3b1", label: "Light" },
  { value: "ecad80", label: "Medium" },
  { value: "c28851", label: "Light tan" },
  { value: "9e5622", label: "Tan" },
  { value: "763900", label: "Deep" },
  
];

export const AVATAR_CATEGORIES = [
  {
    key: "hair",
    label: "Hair",
    type: "variant",
    options: HAIR_OPTIONS,
    allowNone: true,
    noneLabel: "Bald",
  },
  { key: "hairColor", label: "Hair color", type: "color", options: HAIR_COLOR_OPTIONS },
  { key: "skinColor", label: "Skin tone", type: "color", options: SKIN_TONE_OPTIONS },
  { key: "eyes", label: "Eyes", type: "variant", options: EYE_OPTIONS },
  { key: "eyebrows", label: "Eyebrows", type: "variant", options: EYEBROW_OPTIONS },
  { key: "mouth", label: "Mouth", type: "variant", options: MOUTH_OPTIONS },
  {
    key: "glasses",
    label: "Glasses",
    type: "variant",
    options: GLASSES_OPTIONS,
    allowNone: true,
    noneLabel: "None",
  },
  {
    key: "earrings",
    label: "Earrings",
    type: "variant",
    options: EARRINGS_OPTIONS,
    allowNone: true,
    noneLabel: "None",
  },
  {
    key: "features",
    label: "Face extras",
    type: "variant",
    options: FEATURE_OPTIONS,
    allowNone: true,
    noneLabel: "None",
  },
];

export const AVATAR_OPTION_KEYS = AVATAR_CATEGORIES.map((category) => category.key);

const CATEGORY_VALUES = Object.fromEntries(
  AVATAR_CATEGORIES.map((category) => [
    category.key,
    new Set(category.options.map((option) => option.value)),
  ])
);

const HEX_COLOR = /^[a-fA-F0-9]{6}$/;

const pickRandom = (items) => items[Math.floor(Math.random() * items.length)];

/**
 * Keeps only known category keys with values supported by adventurer 7.x.
 * Unknown keys and malformed values are dropped, so old or hand-edited data
 * can never break avatar rendering.
 */
export const normalizeAvatarOptions = (raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};

  const normalized = {};

  for (const category of AVATAR_CATEGORIES) {
    const value = raw[category.key];
    if (typeof value !== "string") continue;

    if (category.type === "color") {
      if (HEX_COLOR.test(value)) normalized[category.key] = value.toLowerCase();
      continue;
    }

    if (value === "none") {
      if (category.allowNone) normalized[category.key] = "none";
      continue;
    }

    if (CATEGORY_VALUES[category.key].has(value)) {
      normalized[category.key] = value;
    }
  }

  return normalized;
};

/** True when two option objects are equivalent after normalization. */
export const areAvatarOptionsEqual = (left, right) => {
  const a = normalizeAvatarOptions(left);
  const b = normalizeAvatarOptions(right);
  const aKeys = Object.keys(a);

  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((key) => a[key] === b[key]);
};

/**
 * Builds a complete draft. Accessories use low probabilities so randomized
 * characters stay varied instead of always wearing every extra.
 */
export const randomizeAvatarOptions = () => ({
  hair: Math.random() < 0.08 ? "none" : pickRandom(HAIR_OPTIONS).value,
  hairColor: pickRandom(HAIR_COLOR_OPTIONS).value,
  skinColor: pickRandom(SKIN_TONE_OPTIONS).value,
  eyes: pickRandom(EYE_OPTIONS).value,
  eyebrows: pickRandom(EYEBROW_OPTIONS).value,
  mouth: pickRandom(MOUTH_OPTIONS).value,
  glasses: Math.random() < 0.25 ? pickRandom(GLASSES_OPTIONS).value : "none",
  earrings: Math.random() < 0.25 ? pickRandom(EARRINGS_OPTIONS).value : "none",
  features: Math.random() < 0.15 ? pickRandom(FEATURE_OPTIONS).value : "none",
});

/** Returns the display label for a category value (null = Auto). */
export const getAvatarOptionLabel = (category, value) => {
  if (value == null) return "Auto";
  if (value === "none") return category.noneLabel || "None";

  const option = category.options.find((entry) => entry.value === value);
  return option?.label || "Auto";
};
