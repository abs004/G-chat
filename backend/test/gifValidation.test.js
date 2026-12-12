import { test } from "node:test";
import assert from "node:assert/strict";

import {
  getGifAssetId,
  isAllowedAnimatedGifUrl,
  isAllowedGifUrl,
  validateGifAttachment,
} from "../src/utils/gifValidation.js";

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

test("validateGifAttachment accepts animated renditions from Klipy hosts", () => {
  const animatedGif = {
    ...validGif,
    animatedUrl: "https://static.klipy.com/ii/abc/tenor.mp4",
    animatedPreviewUrl: "https://static2.klipy.com/ii/abc/tenor-small.webp",
  };

  const result = validateGifAttachment(animatedGif);

  assert.equal(result.animatedUrl, animatedGif.animatedUrl);
  assert.equal(result.animatedPreviewUrl, animatedGif.animatedPreviewUrl);
  assert.equal(result.provider, "klipy");
});

test("isAllowedAnimatedGifUrl requires both the host allowlist and an animation format", () => {
  assert.equal(
    isAllowedAnimatedGifUrl("https://static.klipy.com/ii/abc/a.mp4"),
    true
  );
  assert.equal(
    isAllowedAnimatedGifUrl("https://static.klipy.com/ii/abc/a.gif?x=1"),
    true
  );
  assert.equal(
    isAllowedAnimatedGifUrl("https://static.klipy.com/ii/abc/a.webm"),
    true
  );
  assert.equal(
    isAllowedAnimatedGifUrl("https://evil.example/ii/abc/a.mp4"),
    false
  );
  assert.equal(
    isAllowedAnimatedGifUrl("https://static.klipy.com/ii/abc/a.jpg"),
    false
  );
});

test("getGifAssetId reads the stable Klipy asset segment", () => {
  assert.equal(
    getGifAssetId(
      "https://static.klipy.com/ii/935d7ab9d8c6202580a668421940ec81/14/af/um0L4dFH.gif"
    ),
    "935d7ab9d8c6202580a668421940ec81"
  );
  assert.equal(
    getGifAssetId("https://static1.klipy.com/ii/abc/tenor.mp4"),
    "abc"
  );
  assert.equal(getGifAssetId("https://static.klipy.com/ii/tenor.gif"), null);
  assert.equal(getGifAssetId("https://static.klipy.com/tenor.gif"), null);
  assert.equal(getGifAssetId("https://evil.example/ii/abc/tenor.gif"), null);
});

test("validateGifAttachment drops animated renditions from another asset", () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));

  try {
    const droppedAnimated = validateGifAttachment({
      ...validGif,
      animatedUrl: "https://static.klipy.com/ii/other/tenor.mp4",
    });
    assert.deepEqual(droppedAnimated, {
      url: validGif.url,
      previewUrl: validGif.previewUrl,
      width: validGif.width,
      height: validGif.height,
      provider: "klipy",
    });

    const droppedPreview = validateGifAttachment({
      ...validGif,
      animatedPreviewUrl: "https://static.klipy.com/ii/other/tenor.webp",
    });
    assert.equal("animatedUrl" in droppedPreview, false);
    assert.equal("animatedPreviewUrl" in droppedPreview, false);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(warnings.length, 2);
  assert.ok(warnings.every((line) => line.startsWith("[GIF] Dropped")));
  // The warning must not echo user-supplied URLs or content.
  assert.ok(!warnings.join(" ").includes("static.klipy.com"));
  assert.ok(!warnings.join(" ").includes("other"));
});

test("validateGifAttachment drops only the mismatched animated field", () => {
  const originalWarn = console.warn;
  console.warn = () => {};

  try {
    const result = validateGifAttachment({
      ...validGif,
      animatedUrl: "https://static.klipy.com/ii/abc/tenor.mp4",
      animatedPreviewUrl: "https://static2.klipy.com/ii/other/tenor-small.webp",
    });

    assert.equal(
      result.animatedUrl,
      "https://static.klipy.com/ii/abc/tenor.mp4"
    );
    assert.equal("animatedPreviewUrl" in result, false);
  } finally {
    console.warn = originalWarn;
  }
});

test("validateGifAttachment drops animated fields when the main asset id is unknown", () => {
  const legacyUrl = "https://static.klipy.com/tenor.gif";
  const originalWarn = console.warn;
  console.warn = () => {};

  try {
    const result = validateGifAttachment({
      ...validGif,
      url: legacyUrl,
      animatedUrl: "https://static.klipy.com/tenor.mp4",
    });
    assert.equal(result.url, legacyUrl);
    assert.equal("animatedUrl" in result, false);

    // Old messages have no animated fields, so they stay valid even when their
    // URL does not expose an asset id.
    assert.doesNotThrow(() =>
      validateGifAttachment({ ...validGif, url: legacyUrl })
    );
  } finally {
    console.warn = originalWarn;
  }
});

test("validateGifAttachment still rejects animated fields off the allowlist or in a still format", () => {
  assert.throws(
    () =>
      validateGifAttachment({
        ...validGif,
        animatedUrl: "https://evil.example/loop.mp4",
      }),
    /Invalid GIF URL/
  );
  assert.throws(
    () =>
      validateGifAttachment({
        ...validGif,
        animatedPreviewUrl: "https://static.klipy.com/ii/abc/still.jpg",
      }),
    /Invalid GIF URL/
  );
  assert.throws(
    () =>
      validateGifAttachment({
        ...validGif,
        animatedUrl: "https://static.klipy.com/ii/abc/loop.exe",
      }),
    /Invalid GIF URL/
  );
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
