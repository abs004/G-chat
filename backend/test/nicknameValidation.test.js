import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  validateNickname,
  PROFANITY_MESSAGE,
  SERVICE_UNAVAILABLE_MESSAGE,
} from "../src/utils/nicknameValidation.js";

// Keep the descriptive service-failure log out of the test output.
process.env.NODE_ENV = "test";

const CLEAN_NICKNAME = "Abhi_2004";

/** Mocks global fetch to return a NO THERI JSON body. */
function mockFetchOk(t, body, { status = 200 } = {}) {
  return t.mock.method(globalThis, "fetch", async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })
  );
}

describe("validateNickname — format rules (preserved)", () => {
  test("rejects empty input", async () => {
    const r = await validateNickname("");
    assert.equal(r.valid, false);
  });

  test("rejects names shorter than 3 characters", async () => {
    assert.equal((await validateNickname("ab")).valid, false);
  });

  test("rejects names longer than 20 characters", async () => {
    assert.equal((await validateNickname("a".repeat(21))).valid, false);
  });

  test("rejects characters outside [a-zA-Z0-9_]", async () => {
    assert.equal((await validateNickname("bad name")).valid, false);
    assert.equal((await validateNickname("bad-name")).valid, false);
    assert.equal((await validateNickname("bad.name")).valid, false);
  });

  test("accepts a normal nickname when all layers pass", async (t) => {
    mockFetchOk(t, { contains_profanity: false, profane_words: [] });
    const r = await validateNickname(CLEAN_NICKNAME);
    assert.deepEqual(r, { valid: true });
  });
});

describe("validateNickname — local profanity (English + Manglish dictionary)", () => {
  test("rejects a clearly offensive English term with the expected message", async (t) => {
    // The local layer must reject without ever contacting the external API.
    const fetchMock = t.mock.method(globalThis, "fetch", () => {
      throw new Error("fetch must not be called for locally-detected terms");
    });
    const r = await validateNickname("fuck");
    assert.equal(r.valid, false);
    assert.equal(r.message, PROFANITY_MESSAGE);
    assert.equal(r.code, "PROFANITY");
    assert.equal(fetchMock.mock.calls.length, 0);
  });

  test("rejects profanity regardless of capitalization", async (t) => {
    t.mock.method(globalThis, "fetch", () => {
      throw new Error("fetch must not be called for locally-detected terms");
    });
    assert.equal((await validateNickname("FuCk")).valid, false);
  });

  test("rejects a clearly offensive Manglish term from the custom dictionary", async (t) => {
    t.mock.method(globalThis, "fetch", () => {
      throw new Error("fetch must not be called for locally-detected terms");
    });
    const r = await validateNickname("thayoli");
    assert.equal(r.valid, false);
    assert.equal(r.message, PROFANITY_MESSAGE);
    assert.equal(r.code, "PROFANITY");
  });

  test("rejects a Manglish term wrapped in separators (whole word)", async (t) => {
    t.mock.method(globalThis, "fetch", () => {
      throw new Error("fetch must not be called for locally-detected terms");
    });
    assert.equal((await validateNickname("thayoli_2004")).valid, false);
  });
});

describe("validateNickname — external NO THERI layer", () => {
  test("rejects when NO THERI reports profanity", async (t) => {
    mockFetchOk(t, { contains_profanity: true, profane_words: ["x"] });
    const r = await validateNickname(CLEAN_NICKNAME);
    assert.equal(r.valid, false);
    assert.equal(r.message, PROFANITY_MESSAGE);
    assert.equal(r.code, "PROFANITY");
  });

  test("does not reject an innocent word containing a prohibited substring", async (t) => {
    mockFetchOk(t, { contains_profanity: false, profane_words: [] });
    assert.deepEqual(await validateNickname("class"), { valid: true });
    assert.deepEqual(await validateNickname("scunthorpe"), { valid: true });
  });

  test("fails CLOSED (503-style result) when the API is unreachable", async (t) => {
    t.mock.method(globalThis, "fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const r = await validateNickname(CLEAN_NICKNAME);
    assert.equal(r.valid, false);
    assert.equal(r.message, SERVICE_UNAVAILABLE_MESSAGE);
    assert.equal(r.code, "SERVICE_UNAVAILABLE");
  });

  test("fails CLOSED when the API returns a non-success status", async (t) => {
    mockFetchOk(t, { error: "down" }, { status: 502 });
    const r = await validateNickname(CLEAN_NICKNAME);
    assert.equal(r.valid, false);
    assert.equal(r.code, "SERVICE_UNAVAILABLE");
  });

  test("fails CLOSED when the API returns malformed JSON", async (t) => {
    t.mock.method(
      globalThis,
      "fetch",
      async () => new Response("<<not json>>", { status: 200 })
    );
    const r = await validateNickname(CLEAN_NICKNAME);
    assert.equal(r.valid, false);
    assert.equal(r.code, "SERVICE_UNAVAILABLE");
  });
});
