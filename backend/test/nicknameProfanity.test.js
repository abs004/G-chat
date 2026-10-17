import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  hasLocalProfanity,
  isProfane,
  ProfanityServiceError,
} from "../src/utils/nicknameProfanity.js";

// Keep the descriptive service-failure log out of the test output.
process.env.NODE_ENV = "test";

const require = createRequire(import.meta.url);
const manglishList = require("../src/data/manglish-profanity.json");

// A representative sample from the shipped dictionary so the test stays in sync
// with the real data file instead of hard-coding assumptions about it.
const SAMPLE_MANGLISH = ["thayoli", "myre", "kunna", "oombu", "pooru"].filter((w) =>
  manglishList.map((x) => x.toLowerCase()).includes(w)
);

/** A nickname that all local layers treat as clean. */
const CLEAN_NICKNAME = "Abhi_2004";

/** Mocks global fetch to return a JSON body (the NO THERI contract). */
function mockFetchOk(t, body, { status = 200 } = {}) {
  return t.mock.method(globalThis, "fetch", async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })
  );
}

describe("hasLocalProfanity — English profanity (glin-profanity)", () => {
  test("rejects a clearly offensive English term", () => {
    assert.equal(hasLocalProfanity("fuck"), true);
  });

  test("is case-insensitive", () => {
    assert.equal(hasLocalProfanity("FuCk"), true);
    assert.equal(hasLocalProfanity("FUCK"), true);
  });

  test("rejects repeated-letter obfuscation", () => {
    assert.equal(hasLocalProfanity("fuuuck"), true);
    assert.equal(hasLocalProfanity("fuuuuuuck"), true);
  });

  test("rejects leetspeak/obfuscated spellings", () => {
    assert.equal(hasLocalProfanity("sh1t"), true);
    assert.equal(hasLocalProfanity("f4ck"), true);
  });

  test("rejects punctuation and spacing variants", () => {
    assert.equal(hasLocalProfanity("f.u.c.k"), true);
    assert.equal(hasLocalProfanity("f u c k"), true);
    assert.equal(hasLocalProfanity("f_u_c_k"), true);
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
      assert.equal(hasLocalProfanity(innocent), false, `"${innocent}" should be allowed`);
    }
  });
});

describe("hasLocalProfanity — Manglish profanity (custom dictionary)", () => {
  test("rejects dictionary terms whole-word", () => {
    for (const term of SAMPLE_MANGLISH) {
      assert.equal(hasLocalProfanity(term), true, `"${term}" should be rejected`);
    }
  });

  test("is case-insensitive", () => {
    assert.equal(hasLocalProfanity("THAYOLI"), true);
    assert.equal(hasLocalProfanity("ThAyOlI"), true);
  });

  test("rejects repeated-letter obfuscation", () => {
    assert.equal(hasLocalProfanity("thayoliii"), true);
  });

  test("rejects the term when surrounded by separators (whole word)", () => {
    // Underscores act as word separators, so the term is a standalone word.
    assert.equal(hasLocalProfanity("thayoli_2004"), true);
    assert.equal(hasLocalProfanity("xX_thayoli_Xx"), true);
  });

  test("does NOT reject a longer alphanumeric token containing the term (whole-word rule)", () => {
    // "myre123" is a single token, not the whole word "myre": per the required
    // whole-word semantics this is allowed, which avoids false positives.
    assert.equal(hasLocalProfanity("myre123"), false);
  });
});

describe("hasLocalProfanity — safe handling", () => {
  test("returns false for empty / non-string input", () => {
    assert.equal(hasLocalProfanity(""), false);
    assert.equal(hasLocalProfanity(null), false);
    assert.equal(hasLocalProfanity(undefined), false);
    assert.equal(hasLocalProfanity(12345), false);
  });

  test("accepts a normal nickname", () => {
    assert.equal(hasLocalProfanity(CLEAN_NICKNAME), false);
  });
});

describe("isProfane — local layers + external NO THERI API", () => {
  test("never calls the API when a local layer already matches", async (t) => {
    const fetchMock = t.mock.method(globalThis, "fetch", () => {
      throw new Error("fetch must not be called for locally-detected terms");
    });

    assert.equal(await isProfane("fuck"), true);
    assert.equal(fetchMock.mock.calls.length, 0, "local match must short-circuit");
  });

  test("returns true for a positive NO THERI response", async (t) => {
    const fetchMock = mockFetchOk(t, {
      contains_profanity: true,
      profane_words: ["something"],
    });

    assert.equal(await isProfane(CLEAN_NICKNAME), true);
    assert.equal(fetchMock.mock.calls.length, 1);
    // Only the nickname is sent, and only in the `text` field.
    const [, init] = fetchMock.mock.calls[0].arguments;
    assert.deepEqual(JSON.parse(init.body), { text: CLEAN_NICKNAME });
  });

  test("returns false for a negative NO THERI response", async (t) => {
    mockFetchOk(t, { contains_profanity: false, profane_words: [] });
    assert.equal(await isProfane(CLEAN_NICKNAME), false);
  });

  test("throws ProfanityServiceError on a non-success HTTP status", async (t) => {
    mockFetchOk(t, { error: "nope" }, { status: 500 });
    await assert.rejects(
      isProfane(CLEAN_NICKNAME),
      (err) => err instanceof ProfanityServiceError
    );
  });

  test("throws ProfanityServiceError on malformed JSON", async (t) => {
    t.mock.method(
      globalThis,
      "fetch",
      async () => new Response("<<not json>>", { status: 200 })
    );
    await assert.rejects(
      isProfane(CLEAN_NICKNAME),
      (err) => err instanceof ProfanityServiceError
    );
  });

  test("throws ProfanityServiceError on an unexpected response shape", async (t) => {
    // `contains_profanity` must be a boolean; a string is not a usable answer.
    mockFetchOk(t, { contains_profanity: "yes" });
    await assert.rejects(
      isProfane(CLEAN_NICKNAME),
      (err) => err instanceof ProfanityServiceError
    );
  });

  test("throws ProfanityServiceError on network failure", async (t) => {
    t.mock.method(globalThis, "fetch", async () => {
      throw new TypeError("fetch failed");
    });
    await assert.rejects(
      isProfane(CLEAN_NICKNAME),
      (err) => err instanceof ProfanityServiceError && err.reason === "network error"
    );
  });

  test("throws ProfanityServiceError on timeout (and does not hang)", async (t) => {
    const previous = process.env.NO_THERI_TIMEOUT_MS;
    process.env.NO_THERI_TIMEOUT_MS = "20";
    // AbortSignal.timeout() uses an unref'd timer. A real hung request keeps the
    // event loop alive via its socket, but a mocked fetch has no I/O — so hold
    // the loop open here to let the timeout fire.
    const keepAlive = setTimeout(() => {}, 1000);
    try {
      t.mock.method(
        globalThis,
        "fetch",
        (_url, init) =>
          new Promise((_resolve, reject) => {
            // Reject only when the request timeout aborts the signal, mirroring
            // how a real hung connection behaves.
            init.signal.addEventListener("abort", () => reject(init.signal.reason));
          })
      );

      await assert.rejects(
        isProfane(CLEAN_NICKNAME),
        (err) => err instanceof ProfanityServiceError && err.reason === "timeout"
      );
    } finally {
      clearTimeout(keepAlive);
      if (previous === undefined) delete process.env.NO_THERI_TIMEOUT_MS;
      else process.env.NO_THERI_TIMEOUT_MS = previous;
    }
  });
});
