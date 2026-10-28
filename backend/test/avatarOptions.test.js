/**
 * avatarOptions.test.js
 * ───────────────────────────────────────────────────────────────────────────
 * Unit tests for PATCH /avatar option validation.
 *
 * RUN:
 *   node --test "test/avatarOptions.test.js"
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeAvatarOptions,
  buildAvatarUpdate,
  AVATAR_OPTIONS_MAX_KEYS,
} from "../src/utils/avatarOptions.js";

describe("sanitizeAvatarOptions", () => {
  it("accepts an empty object (clear customization)", () => {
    const result = sanitizeAvatarOptions({});
    assert.equal(result.ok, true);
    assert.deepEqual(result.value, {});
  });

  it("accepts every supported category", () => {
    const input = {
      hair: "long12",
      hairColor: "0E0E0E",
      skinColor: "ecad80",
      eyes: "variant07",
      eyebrows: "variant03",
      mouth: "variant11",
      glasses: "variant02",
      earrings: "variant04",
      features: "mustache",
    };

    const result = sanitizeAvatarOptions(input);
    assert.equal(result.ok, true);
    assert.deepEqual(result.value, {
      hair: "long12",
      hairColor: "0e0e0e",
      skinColor: "ecad80",
      eyes: "variant07",
      eyebrows: "variant03",
      mouth: "variant11",
      glasses: "variant02",
      earrings: "variant04",
      features: "mustache",
    });
  });

  it("accepts explicit none for optional categories", () => {
    const result = sanitizeAvatarOptions({
      hair: "none",
      glasses: "none",
      earrings: "none",
      features: "none",
    });

    assert.equal(result.ok, true);
    assert.deepEqual(result.value, {
      hair: "none",
      glasses: "none",
      earrings: "none",
      features: "none",
    });
  });

  it("rejects an invalid variant", () => {
    const result = sanitizeAvatarOptions({ eyes: "variant99" });
    assert.equal(result.ok, false);
    assert.match(result.error, /eyes/);
  });

  it("rejects none for a category that does not support it", () => {
    const result = sanitizeAvatarOptions({ eyes: "none" });
    assert.equal(result.ok, false);
    assert.match(result.error, /eyes/);
  });

  it("rejects malformed colors", () => {
    for (const color of ["#0e0e0e", "0e0e0", "zzzzzz", "0e0e0e0", ""]) {
      const result = sanitizeAvatarOptions({ hairColor: color });
      assert.equal(result.ok, false, `expected ${JSON.stringify(color)} to be rejected`);
      assert.match(result.error, /color/i);
    }
  });

  it("rejects unsupported keys", () => {
    for (const key of ["clothing", "hat", "glassesProbability", "backgroundColor"]) {
      const result = sanitizeAvatarOptions({ [key]: "variant01" });
      assert.equal(result.ok, false, `expected "${key}" to be rejected`);
      assert.match(result.error, /Unsupported/);
    }
  });

  it("rejects non-object payloads", () => {
    for (const input of [null, undefined, [], "hair=long01", 42, true]) {
      const result = sanitizeAvatarOptions(input);
      assert.equal(result.ok, false);
    }
  });

  it("rejects non-string values", () => {
    const result = sanitizeAvatarOptions({ eyes: 1 });
    assert.equal(result.ok, false);
    assert.match(result.error, /string/);
  });

  it("rejects too many properties", () => {
    const input = {
      hair: "long01",
      hairColor: "ac6511",
      skinColor: "f2d3b1",
      eyes: "variant01",
      eyebrows: "variant01",
      mouth: "variant01",
      glasses: "variant01",
      earrings: "variant01",
      features: "freckles",
      clothing: "shirt",
    };
    assert.equal(Object.keys(input).length, AVATAR_OPTIONS_MAX_KEYS + 1);

    const result = sanitizeAvatarOptions(input);
    assert.equal(result.ok, false);
    assert.match(result.error, /at most/);
  });

  it("ignores prototype-pollution style keys", () => {
    const payload = JSON.parse('{"__proto__":{"hair":"long01"},"constructor":"x"}');
    const result = sanitizeAvatarOptions(payload);
    assert.equal(result.ok, false);
    assert.match(result.error, /Unsupported/);
    assert.equal({}.hair, undefined);
  });
});

describe("buildAvatarUpdate", () => {
  it("leaves avatarOptions untouched for a legacy seed-only request", () => {
    const result = buildAvatarUpdate({ avatarSeed: "abc123" });
    assert.equal(result.ok, true);
    assert.deepEqual(result.update, { avatarSeed: "abc123" });
    assert.equal(Object.hasOwn(result.update, "avatarOptions"), false);
  });

  it("clears customization when avatarOptions is an empty object", () => {
    const result = buildAvatarUpdate({ avatarSeed: "abc123", avatarOptions: {} });
    assert.equal(result.ok, true);
    assert.deepEqual(result.update, { avatarSeed: "abc123", avatarOptions: {} });
  });

  it("accepts options without changing the seed", () => {
    const result = buildAvatarUpdate({ avatarOptions: { eyes: "variant01" } });
    assert.equal(result.ok, true);
    assert.deepEqual(result.update, { avatarOptions: { eyes: "variant01" } });
    assert.equal(Object.hasOwn(result.update, "avatarSeed"), false);
  });

  it("trims a valid seed", () => {
    const result = buildAvatarUpdate({ avatarSeed: "  abc123  " });
    assert.equal(result.ok, true);
    assert.deepEqual(result.update, { avatarSeed: "abc123" });
  });

  it("rejects a body with no avatar changes", () => {
    const result = buildAvatarUpdate({});
    assert.equal(result.ok, false);
    assert.match(result.error, /No avatar changes/);
  });

  it("rejects an invalid seed", () => {
    for (const seed of ["", "   ", 123, null, "x".repeat(51)]) {
      const result = buildAvatarUpdate({ avatarSeed: seed });
      assert.equal(result.ok, false, `expected ${JSON.stringify(seed)} to be rejected`);
      assert.match(result.error, /avatarSeed/);
    }
  });

  it("rejects invalid options", () => {
    const result = buildAvatarUpdate({ avatarOptions: { eyes: "variant99" } });
    assert.equal(result.ok, false);
    assert.match(result.error, /eyes/);
  });
});
