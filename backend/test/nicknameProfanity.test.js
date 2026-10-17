import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { isProfane } from "../src/utils/nicknameProfanity.js";

const require = createRequire(import.meta.url);
const manglishList = require("../src/data/manglish-profanity.json");

// A representative sample from the shipped dictionary so the test stays in sync
// with the real data file instead of hard-coding assumptions about it.
const SAMPLE_MANGLISH = ["thayoli", "myre", "kunna", "oombu", "pooru"].filter((w) =>
  manglishList.map((x) => x.toLowerCase()).includes(w)
);

describe("isProfane — English profanity (glin-profanity)", () => {
  test("rejects a clearly offensive English term", () => {
    assert.equal(isProfane("fuck"), true);
  });

  test("is case-insensitive", () => {
    assert.equal(isProfane("FuCk"), true);
    assert.equal(isProfane("FUCK"), true);
  });

  test("rejects repeated-letter obfuscation", () => {
    assert.equal(isProfane("fuuuck"), true);
    assert.equal(isProfane("fuuuuuuck"), true);
  });

  test("rejects leetspeak/obfuscated spellings", () => {
    assert.equal(isProfane("sh1t"), true);
    assert.equal(isProfane("f4ck"), true);
  });

  test("rejects punctuation and spacing variants", () => {
    assert.equal(isProfane("f.u.c.k"), true);
    assert.equal(isProfane("f u c k"), true);
    assert.equal(isProfane("f_u_c_k"), true);
  });

  test("does NOT reject innocent words that merely contain a prohibited substring", () => {
    for (const innocent of [
      "class",
      "grass",
      "pass",
      "bass",
      "shitake",
      "scunthorpe",
      "assassin",
      "passport",
      "cocktail",
      "peacock",
      "hello",
    ]) {
      assert.equal(isProfane(innocent), false, `"${innocent}" should be allowed`);
    }
  });
});

describe("isProfane — Manglish profanity (custom dictionary)", () => {
  test("rejects dictionary terms whole-word", () => {
    for (const term of SAMPLE_MANGLISH) {
      assert.equal(isProfane(term), true, `"${term}" should be rejected`);
    }
  });

  test("is case-insensitive", () => {
    assert.equal(isProfane("THAYOLI"), true);
    assert.equal(isProfane("ThAyOlI"), true);
  });

  test("rejects repeated-letter obfuscation", () => {
    assert.equal(isProfane("thayoliii"), true);
  });

  test("rejects the term when surrounded by separators (whole word)", () => {
    // Underscores act as word separators, so the term is a standalone word.
    assert.equal(isProfane("thayoli_2004"), true);
    assert.equal(isProfane("xX_thayoli_Xx"), true);
  });

  test("does NOT reject a longer alphanumeric token containing the term (whole-word rule)", () => {
    // "myre123" is a single token, not the whole word "myre": per the required
    // whole-word semantics this is allowed, which avoids false positives.
    assert.equal(isProfane("myre123"), false);
  });
});

describe("isProfane — safe handling", () => {
  test("returns false for empty / non-string input", () => {
    assert.equal(isProfane(""), false);
    assert.equal(isProfane(null), false);
    assert.equal(isProfane(undefined), false);
    assert.equal(isProfane(12345), false);
  });

  test("accepts a normal nickname", () => {
    assert.equal(isProfane("Abhi_2004"), false);
  });
});
