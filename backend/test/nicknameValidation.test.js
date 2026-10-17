import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { validateNickname } from "../src/utils/nicknameValidation.js";

const PROFANITY_MESSAGE = "Nickname contains inappropriate language.";

describe("validateNickname — format rules (preserved)", () => {
  test("rejects empty input", () => {
    const r = validateNickname("");
    assert.equal(r.valid, false);
  });

  test("rejects names shorter than 3 characters", () => {
    assert.equal(validateNickname("ab").valid, false);
  });

  test("rejects names longer than 20 characters", () => {
    assert.equal(validateNickname("a".repeat(21)).valid, false);
  });

  test("rejects characters outside [a-zA-Z0-9_]", () => {
    assert.equal(validateNickname("bad name").valid, false);
    assert.equal(validateNickname("bad-name").valid, false);
    assert.equal(validateNickname("bad.name").valid, false);
  });

  test("accepts a normal nickname", () => {
    const r = validateNickname("Abhi_2004");
    assert.deepEqual(r, { valid: true });
  });
});

describe("validateNickname — profanity enforcement", () => {
  test("rejects a clearly offensive English term with the expected message", () => {
    const r = validateNickname("fuck");
    assert.equal(r.valid, false);
    assert.equal(r.message, PROFANITY_MESSAGE);
  });

  test("rejects profanity regardless of capitalization", () => {
    assert.equal(validateNickname("FuCk").valid, false);
  });

  test("rejects a clearly offensive Manglish term from the custom dictionary", () => {
    const r = validateNickname("thayoli");
    assert.equal(r.valid, false);
    assert.equal(r.message, PROFANITY_MESSAGE);
  });

  test("does not incorrectly reject an innocent word containing a prohibited substring", () => {
    assert.equal(validateNickname("class").valid, true);
    assert.equal(validateNickname("scunthorpe").valid, true);
  });
});
