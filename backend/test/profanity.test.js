import { test } from "node:test";
import assert from "node:assert/strict";

import {
  containsProfanity,
  maskProfanity,
} from "../src/utils/profanity.js";
import {
  PROFANITY_MESSAGE,
  validateNickname,
} from "../src/utils/nicknameValidation.js";

test("clean nicknames pass", () => {
  const clean = [
    "BlueTiger",
    "classy",
    "grass",
    "passion",
    "bass",
    "Scunthorpe",
    "assassin",
    "butter",
    "peacock",
    "cocktail",
    "Student2004",
    "my_name",
    "LinkedNick",
    "document",
    "assume",
    "classic",
    "shitake",
    "badword",
    "BlackCoffee",
    "hello_world",
  ];

  for (const nickname of clean) {
    assert.equal(containsProfanity(nickname), false, nickname);
  }
});

test("obvious profanity fails", () => {
  const profane = [
    "fuck",
    "shit",
    "bitch",
    "asshole",
    "thayoli",
    "myre",
    "kunna",
  ];

  for (const nickname of profane) {
    assert.equal(containsProfanity(nickname), true, nickname);
  }
});

test("leetspeak and symbol variants fail", () => {
  const profane = [
    "sh1t",
    "@ss",
    "f*ck",
    "$hit",
    "b!tch",
    "f@ck",
    "a$$",
    "f4ck",
    "sh!t",
    "th4yoli",
  ];

  for (const nickname of profane) {
    assert.equal(containsProfanity(nickname), true, nickname);
  }
});

test("repeated letters fail", () => {
  const profane = ["fuuuck", "thayoliii", "biiitch"];

  for (const nickname of profane) {
    assert.equal(containsProfanity(nickname), true, nickname);
  }
});

test("spaced and separated letters fail", () => {
  const profane = [
    "f u c k",
    "f.u.c.k",
    "f_u_c_k",
    "f-u-c-k",
    "fu.ck",
    "thayoli_2004",
    "f u c k y o u",
    "b a d a s s",
  ];

  for (const nickname of profane) {
    assert.equal(containsProfanity(nickname), true, nickname);
  }
});

test("mixed case fails", () => {
  const profane = ["FuCk", "ThAyOlI", "BaDaSs"];

  for (const nickname of profane) {
    assert.equal(containsProfanity(nickname), true, nickname);
  }
});

test("Manglish samples from the existing word list fail", () => {
  const profane = [
    "thayoli",
    "myre",
    "kunna",
    "koothi",
    "pooru",
    "oombu",
    "punda",
    "polayadi",
    "thayoli_2004",
  ];

  for (const nickname of profane) {
    assert.equal(containsProfanity(nickname), true, nickname);
  }
});

test("accents, fullwidth characters and homoglyphs fail", () => {
  // fück, fullwidth ｆｕｃｋ, Cyrillic с/і look-alikes, accented shít.
  const profane = ["fück", "ｆｕｃｋ", "fu\u0441k", "sh\u0456t", "shít"];

  for (const nickname of profane) {
    assert.equal(containsProfanity(nickname), true, JSON.stringify(nickname));
  }
});

test("harmless words containing bad substrings are not blocked", () => {
  // Whole-word matching plus the shared compound/inflection rules keeps these
  // safe, exactly as chat masking does.
  const clean = [
    "class",
    "grass",
    "pass",
    "bass",
    "assassin",
    "classic",
    "cocky",
    "butter",
    "peacock",
    "scunthorpe",
    "document",
    "assume",
  ];

  for (const nickname of clean) {
    assert.equal(containsProfanity(nickname), false, nickname);
  }
});

test("validateNickname rejects profanity locally with the friendly message", async () => {
  for (const nickname of ["fuck", "fuuuck", "thayoli", "badass", "f_u_c_k"]) {
    const result = await validateNickname(nickname);
    assert.equal(result.valid, false, nickname);
    assert.equal(result.code, "PROFANITY", nickname);
    assert.equal(result.message, PROFANITY_MESSAGE, nickname);
  }

  assert.equal(PROFANITY_MESSAGE, "That name isn't allowed, please choose another");
});

const CLEAN_NICKNAME = "Student2004";

const runExternalFailureCase = async ({ failure, expectedReason }) => {
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const warnings = [];
  let fetchCalls = 0;

  globalThis.fetch = async () => {
    fetchCalls += 1;
    if (failure === "timeout") {
      const err = new Error("timed out");
      err.name = "TimeoutError";
      throw err;
    }
    if (failure === "network") {
      throw new TypeError("network unavailable");
    }
    if (failure === "non-2xx") {
      return { ok: false, status: 503 };
    }
    if (failure === "bad-json") {
      return {
        ok: true,
        status: 200,
        async json() {
          throw new SyntaxError("bad JSON");
        },
      };
    }
    throw new Error(`unknown failure mode: ${failure}`);
  };
  console.warn = (...args) => {
    warnings.push(args.join(" "));
  };

  try {
    const accepted = await validateNickname(CLEAN_NICKNAME);
    assert.deepEqual(accepted, { valid: true });
    assert.equal(fetchCalls, 1);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes("[Profanity]"));
    assert.ok(warnings[0].includes(expectedReason));
    assert.equal(warnings[0].includes(CLEAN_NICKNAME), false);

    fetchCalls = 0;
    warnings.length = 0;
    const rejected = await validateNickname("thayoli");
    assert.deepEqual(rejected, {
      valid: false,
      message: PROFANITY_MESSAGE,
      code: "PROFANITY",
    });
    assert.equal(fetchCalls, 0);
    assert.equal(warnings.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
};

test("external profanity timeout accepts clean nickname and rejects local profanity", async () => {
  await runExternalFailureCase({ failure: "timeout", expectedReason: "timeout" });
});

test("external profanity network error accepts clean nickname and rejects local profanity", async () => {
  await runExternalFailureCase({
    failure: "network",
    expectedReason: "network error",
  });
});

test("external profanity non-2xx accepts clean nickname and rejects local profanity", async () => {
  await runExternalFailureCase({
    failure: "non-2xx",
    expectedReason: "non-success status 503",
  });
});

test("external profanity bad JSON accepts clean nickname and rejects local profanity", async () => {
  await runExternalFailureCase({
    failure: "bad-json",
    expectedReason: "invalid JSON response",
  });
});

test("chat masking output is unchanged (pre-refactor snapshot)", () => {
  const samples = {
    "hello world": "hello world",
    "Hello, how are you?": "Hello, how are you?",
    "fuck you": "**** you",
    "FUCK this": "**** this",
    "fuuuck": "****",
    "sh1t": "****",
    "f*ck": "f*ck",
    "@ss": "@ss",
    "f u c k": "****",
    "f.u.c.k": "****",
    "f-u-c-k": "****",
    "f_u_c_k": "****",
    "fu.ck": "fu.ck",
    thayoli: "****",
    "Thayoli_2004": "****_2004",
    "myre kunna": "**** ****",
    "p o o r u": "****",
    badass: "****",
    fuckyou: "****",
    motherfucker: "****",
    assholes: "****",
    bitchy: "****",
    "assassin class grass pass": "assassin class grass pass",
    "cocky butter peacock": "cocky butter peacock",
    "horseshit!": "****!",
    "what the shit?": "what the ****?",
    "fück shít ｆｕｃｋ": "fück shít ｆｕｃｋ",
    "no profanity here: pass the class": "no profanity here: pass the class",
    "**** already masked ****": "**** already masked ****",
  };

  for (const [input, expected] of Object.entries(samples)) {
    assert.equal(maskProfanity(input), expected, input);
    // Masking is idempotent, and re-running must not change the snapshot.
    assert.equal(maskProfanity(expected), expected, input);
  }
});
