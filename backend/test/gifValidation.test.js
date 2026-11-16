import { test } from "node:test";
import assert from "node:assert/strict";

import { isAllowedGifUrl, validateGifAttachment } from "../src/utils/gifValidation.js";

const validGif = {
  url: "https://static.klipy.com/ii/abc/tenor.gif",
  previewUrl: "https://static1.klipy.com/ii/abc/tenor.jpg",
  width: 480,
  height: 270,
  provider: "evil-provider",
};

test("isAllowedGifUrl accepts https Klipy media hosts", () => {
  assert.equal(isAllowedGifUrl("https://static.klipy.com/a.gif"), true);
  assert.equal(isAllowedGifUrl("https://static1.klipy.com/a.gif"), true);
  assert.equal(isAllowedGifUrl("https://static2.klipy.com/a.gif"), true);
});

test("isAllowedGifUrl rejects non-https, foreign hosts and credentials", () => {
  assert.equal(isAllowedGifUrl("http://static.klipy.com/a.gif"), false);
  assert.equal(isAllowedGifUrl("https://evil.example.com/a.gif"), false);
  assert.equal(isAllowedGifUrl("https://static.klipy.com.evil.example/a.gif"), false);
  assert.equal(isAllowedGifUrl("https://user:pass@static.klipy.com/a.gif"), false);
  assert.equal(isAllowedGifUrl("javascript:alert(1)"), false);
});

test("isAllowedGifUrl rejects malformed or oversized values", () => {
  assert.equal(isAllowedGifUrl(""), false);
  assert.equal(isAllowedGifUrl(null), false);
  assert.equal(isAllowedGifUrl(42), false);
  assert.equal(
    isAllowedGifUrl(`https://static.klipy.com/${"a".repeat(2048)}.gif`),
    false
  );
});

test("validateGifAttachment normalizes dimensions and forces provider", () => {
  const result = validateGifAttachment({ ...validGif, width: 480.4, height: 270.6 });

  assert.deepEqual(result, {
    url: validGif.url,
    previewUrl: validGif.previewUrl,
    width: 480,
    height: 271,
    provider: "klipy",
  });
});

test("validateGifAttachment rejects invalid payloads", () => {
  assert.throws(() => validateGifAttachment(null), /Invalid GIF/);
  assert.throws(() => validateGifAttachment([]), /Invalid GIF/);
  assert.throws(
    () => validateGifAttachment({ ...validGif, url: "https://evil.example.com/a.gif" }),
    /Invalid GIF URL/
  );
  assert.throws(
    () => validateGifAttachment({ ...validGif, previewUrl: "https://evil.example.com/a.jpg" }),
    /Invalid GIF URL/
  );
  assert.throws(() => validateGifAttachment({ ...validGif, width: 0 }), /Invalid GIF dimensions/);
  assert.throws(() => validateGifAttachment({ ...validGif, height: 5000 }), /Invalid GIF dimensions/);
  assert.throws(
    () => validateGifAttachment({ ...validGif, width: "not-a-number" }),
    /Invalid GIF dimensions/
  );
});
