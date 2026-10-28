import { normalizeAvatarOptions } from "../constants/avatarOptions.js";

export const DICEBEAR_AVATAR_BASE = "https://api.dicebear.com/7.x/adventurer/svg";

/**
 * Builds the DiceBear URL for a seed plus optional per-category overrides.
 *
 * With no overrides this returns exactly the same URL as the original
 * implementation, so existing users keep their seed-generated avatar.
 */
export const getAvatarUrl = (avatarSeed, avatarOptions) => {
  // Preserve the legacy behaviour verbatim, including the "default" fallback
  // and the unanchored male_/female_ prefix stripping.
  const seed =
    !avatarSeed || avatarSeed === "default"
      ? "default"
      : String(avatarSeed).replace("male_", "").replace("female_", "");

  const params = new URLSearchParams({ seed });
  const options = normalizeAvatarOptions(avatarOptions);

  // No overrides: reproduce the original URL byte-for-byte (including any
  // legacy seed characters) so existing avatars are untouched.
  if (Object.keys(options).length === 0) {
    return `${DICEBEAR_AVATAR_BASE}?seed=${seed}`;
  }

  if (options.hair === "none") {
    params.set("hairProbability", "0");
  } else if (options.hair) {
    params.set("hair", options.hair);
  }

  if (options.hairColor) params.set("hairColor", options.hairColor);
  if (options.skinColor) params.set("skinColor", options.skinColor);
  if (options.eyes) params.set("eyes", options.eyes);
  if (options.eyebrows) params.set("eyebrows", options.eyebrows);
  if (options.mouth) params.set("mouth", options.mouth);

  if (options.glasses === "none") {
    params.set("glassesProbability", "0");
  } else if (options.glasses) {
    params.set("glasses", options.glasses);
    params.set("glassesProbability", "100");
  }

  if (options.earrings === "none") {
    params.set("earringsProbability", "0");
  } else if (options.earrings) {
    params.set("earrings", options.earrings);
    params.set("earringsProbability", "100");
  }

  if (options.features === "none") {
    params.set("featuresProbability", "0");
  } else if (options.features) {
    params.set("features", options.features);
    params.set("featuresProbability", "100");
  }

  return `${DICEBEAR_AVATAR_BASE}?${params.toString()}`;
};

export default getAvatarUrl;
