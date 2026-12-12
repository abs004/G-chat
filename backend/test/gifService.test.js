import { test } from "node:test";
import assert from "node:assert/strict";

import { setBaseEnv } from "./helpers/harness.js";

// gifService imports the central env module, which requires every server
// variable at import time. The Klipy key is the only value this test needs.
setBaseEnv({ KLIPY_API_KEY: "test-klipy-key" });
process.env.MONGO_URI = "mongodb://127.0.0.1:27017/gif-service-test";

const withFetch = async (payload, run) => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = null;

  globalThis.fetch = async (input) => {
    requestedUrl = new URL(String(input));
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    await run(() => requestedUrl);
  } finally {
    globalThis.fetch = originalFetch;
  }
};

test("searchGifs prefers small MP4 renditions while keeping the existing GIF URLs", async () => {
  const item = {
    id: 42,
    file: {
      hd: {
        gif: {
          url: "https://static.klipy.com/ii/cat/14/af/cat-hd.gif",
          width: 800,
          height: 500,
        },
      },
      md: {
        gif: {
          url: "https://static.klipy.com/ii/cat/14/af/cat-md.gif",
          width: 400,
          height: 250,
        },
      },
      sm: {
        mp4: {
          url: "https://static.klipy.com/ii/cat/14/af/cat-sm.mp4",
          width: 240,
          height: 150,
          size: 50000,
        },
        jpg: {
          url: "https://static.klipy.com/ii/cat/14/af/cat-sm.jpg",
          width: 240,
          height: 150,
          size: 9000,
        },
      },
      xs: {
        mp4: {
          url: "https://static.klipy.com/ii/cat/14/af/cat-xs.mp4",
          width: 120,
          height: 75,
          size: 20000,
        },
        gif: { url: "https://static.klipy.com/ii/cat/14/af/cat-xs.gif" },
        jpg: {
          url: "https://static.klipy.com/ii/cat/14/af/cat-xs.jpg",
          width: 120,
          height: 75,
          size: 3000,
        },
      },
    },
  };

  await withFetch({ data: { data: [item], has_next: true } }, async (getUrl) => {
    const { searchGifs } = await import("../src/services/gifService.js");
    const result = await searchGifs("cats", 1);

    // The provider must be asked for MP4 as well as the legacy formats.
    assert.match(getUrl().searchParams.get("format_filter"), /\bmp4\b/);
    assert.match(getUrl().searchParams.get("format_filter"), /\bgif\b/);
    assert.match(getUrl().searchParams.get("format_filter"), /\bjpg\b/);

    assert.deepEqual(result.gifs[0], {
      id: "42",
      previewUrl: "https://static.klipy.com/ii/cat/14/af/cat-sm.jpg",
      url: "https://static.klipy.com/ii/cat/14/af/cat-md.gif",
      animatedUrl: "https://static.klipy.com/ii/cat/14/af/cat-sm.mp4",
      animatedPreviewUrl: "https://static.klipy.com/ii/cat/14/af/cat-xs.mp4",
      picker: {
        animated: [
          {
            size: "xs",
            format: "mp4",
            url: "https://static.klipy.com/ii/cat/14/af/cat-xs.mp4",
            width: 120,
            height: 75,
            bytes: 20000,
          },
          {
            size: "sm",
            format: "mp4",
            url: "https://static.klipy.com/ii/cat/14/af/cat-sm.mp4",
            width: 240,
            height: 150,
            bytes: 50000,
          },
        ],
        animatedFallback: [
          {
            size: "xs",
            format: "gif",
            url: "https://static.klipy.com/ii/cat/14/af/cat-xs.gif",
            width: null,
            height: null,
            bytes: null,
          },
          {
            size: "md",
            format: "gif",
            url: "https://static.klipy.com/ii/cat/14/af/cat-md.gif",
            width: 400,
            height: 250,
            bytes: null,
          },
        ],
        still: [
          {
            size: "xs",
            format: "jpg",
            url: "https://static.klipy.com/ii/cat/14/af/cat-xs.jpg",
            width: 120,
            height: 75,
            bytes: 3000,
          },
          {
            size: "sm",
            format: "jpg",
            url: "https://static.klipy.com/ii/cat/14/af/cat-sm.jpg",
            width: 240,
            height: 150,
            bytes: 9000,
          },
        ],
      },
      width: 240,
      height: 150,
    });
    assert.equal(result.hasNext, true);
  });
});

test("searchGifs falls back to small GIFs and drops results outside the media allowlist", async () => {
  const items = [
    {
      id: 7,
      file: {
        md: {
          gif: {
            url: "https://static.klipy.com/ii/dog/14/af/dog-md.gif",
            width: 400,
            height: 250,
          },
        },
        sm: {
          gif: { url: "https://static.klipy.com/ii/dog/14/af/dog-sm.gif" },
          jpg: {
            url: "https://static.klipy.com/ii/dog/14/af/dog-sm.jpg",
            width: 240,
            height: 150,
          },
        },
        xs: {
          gif: { url: "https://static.klipy.com/ii/dog/14/af/dog-xs.gif" },
        },
      },
    },
    {
      // Only a full GIF exists, so there is no separate animated rendition.
      id: 8,
      file: {
        md: {
          gif: {
            url: "https://static.klipy.com/ii/only/14/af/only-md.gif",
            width: 320,
            height: 200,
          },
          jpg: { url: "https://static.klipy.com/ii/only/14/af/only-md.jpg" },
        },
      },
    },
    {
      // A foreign host must never reach the picker or a message.
      id: 9,
      file: {
        md: { gif: { url: "https://evil.example/loop.gif" } },
        sm: { jpg: { url: "https://evil.example/loop.jpg" } },
      },
    },
  ];

  await withFetch(
    { data: { data: items, has_next: false } },
    async () => {
      const { searchGifs } = await import("../src/services/gifService.js");
      const result = await searchGifs("dogs", 1);

      assert.equal(result.gifs.length, 2);

      const fallback = result.gifs[0];
      assert.equal(
        fallback.url,
        "https://static.klipy.com/ii/dog/14/af/dog-md.gif"
      );
      assert.equal(
        fallback.previewUrl,
        "https://static.klipy.com/ii/dog/14/af/dog-sm.jpg"
      );
      assert.equal(
        fallback.animatedUrl,
        "https://static.klipy.com/ii/dog/14/af/dog-sm.gif"
      );
      assert.equal(
        fallback.animatedPreviewUrl,
        "https://static.klipy.com/ii/dog/14/af/dog-xs.gif"
      );
      assert.deepEqual(
        fallback.picker.animated.map((rendition) => rendition.size),
        ["xs", "sm", "md"]
      );
      assert.deepEqual(
        fallback.picker.animatedFallback.map((rendition) => rendition.size),
        ["xs", "sm", "md"]
      );
      assert.deepEqual(
        fallback.picker.still.map((rendition) => rendition.size),
        ["sm"]
      );

      const fullOnly = result.gifs[1];
      assert.equal(
        fullOnly.url,
        "https://static.klipy.com/ii/only/14/af/only-md.gif"
      );
      assert.equal(
        fullOnly.previewUrl,
        "https://static.klipy.com/ii/only/14/af/only-md.jpg"
      );
      assert.equal("animatedUrl" in fullOnly, false);
      assert.equal("animatedPreviewUrl" in fullOnly, false);
      assert.deepEqual(
        fullOnly.picker.animated.map((rendition) => rendition.size),
        ["md"]
      );
      assert.deepEqual(
        fullOnly.picker.animatedFallback.map((rendition) => rendition.size),
        ["md"]
      );
    }
  );
});
