import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";

/**
 * Renders a GIF-style attachment with a still poster.
 *
 * - Only elements that are on screen animate. Off-screen items keep the still
 *   image, so a long thread or a picker grid does not download/play dozens of
 *   animations at once.
 * - A module-level limiter caps how many animations have a media source at
 *   the same time. Each limit has its own pool, so the picker can raise it
 *   independently of chat bubbles. Scrolling releases old slots and wakes
 *   waiting items; unmounting always releases the slot.
 * - `prefers-reduced-motion` and Save-Data keep the still and expose a
 *   tap-to-play control instead of autoplaying.
 * - MP4/WebM renditions use a muted, looped, inline <video>; animated GIF/WebP
 *   falls back to an <img>. If a video cannot play, the full animated GIF is
 *   tried before the still. When `fallbackOnAutoplayBlock` is set (picker
 *   tiles), a rejected `play()` also swaps to the animated image fallback.
 * - Media is pointer-events-none so the message bubble's long-press / context
 *   menu keeps receiving events.
 */

const DEFAULT_MAX_CONCURRENT_MEDIA = 6;

// Each limit gets its own pool. Chat bubbles keep the conservative default,
// while the picker passes a much larger limit so every visible tile can play.
const createMediaLimiter = (max) => {
  let active = 0;
  const waiters = new Set();

  return {
    acquire() {
      if (active >= max) return false;
      active += 1;
      return true;
    },
    release() {
      if (active > 0) active -= 1;
      for (const waiter of Array.from(waiters)) waiter();
    },
    add(waiter) {
      waiters.add(waiter);
    },
    remove(waiter) {
      waiters.delete(waiter);
    },
  };
};

const limiters = new Map();

const getMediaLimiter = (max) => {
  const limit =
    Number.isFinite(max) && max > 0 ? Math.floor(max) : DEFAULT_MAX_CONCURRENT_MEDIA;
  if (!limiters.has(limit)) limiters.set(limit, createMediaLimiter(limit));
  return limiters.get(limit);
};

const isVideoUrl = (value) =>
  typeof value === "string" && /\.(mp4|webm)(?:[?#]|$)/i.test(value);

const prefersReducedMotion = () => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
};

const prefersSaveData = () => {
  if (typeof navigator === "undefined") return false;
  return navigator.connection?.saveData === true;
};

const AnimatedGif = ({
  animatedUrl,
  stillUrl,
  fallbackUrl,
  alt = "GIF",
  className = "",
  mediaClassName = "h-full w-full object-cover",
  interactive = true,
  maxConcurrent = DEFAULT_MAX_CONCURRENT_MEDIA,
  fallbackOnAutoplayBlock = false,
  intersectionRootRef = null,
  onError,
}) => {
  const hostRef = useRef(null);
  const reportedErrorRef = useRef(false);
  const limiter = getMediaLimiter(maxConcurrent);

  const [inView, setInView] = useState(false);
  const [grantedUrl, setGrantedUrl] = useState(null);
  const [allowPlayback, setAllowPlayback] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [animatedFailed, setAnimatedFailed] = useState(false);
  const [fallbackFailed, setFallbackFailed] = useState(false);
  const [stillFailed, setStillFailed] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  const [saveData, setSaveData] = useState(prefersSaveData);

  const baseStill = stillUrl || fallbackUrl || null;
  const animatedIsVideo = isVideoUrl(animatedUrl);

  // Watch only visibility. When a scroll container is supplied (picker), the
  // observer is rooted there so the rootMargin warms the next row just before
  // it scrolls into view. Otherwise it uses the viewport.
  useEffect(() => {
    const node = hostRef.current;
    if (!node) return undefined;

    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return undefined;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        setInView(entries.some((entry) => entry.isIntersecting));
      },
      {
        root: intersectionRootRef?.current || null,
        rootMargin: "160px 0px",
      }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [intersectionRootRef]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return undefined;
    }
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event) => setReducedMotion(event.matches);
    if (media.addEventListener) media.addEventListener("change", onChange);
    else media.addListener?.(onChange);
    return () => {
      if (media.removeEventListener) media.removeEventListener("change", onChange);
      else media.removeListener?.(onChange);
    };
  }, []);

  useEffect(() => {
    const connection =
      typeof navigator !== "undefined" ? navigator.connection : null;
    if (!connection?.addEventListener) return undefined;
    const onChange = () => setSaveData(connection.saveData === true);
    connection.addEventListener("change", onChange);
    return () => connection.removeEventListener("change", onChange);
  }, []);

  // Reset transient failures whenever the caller supplies a different GIF.
  useEffect(() => {
    reportedErrorRef.current = false;
    setVideoFailed(false);
    setAnimatedFailed(false);
    setFallbackFailed(false);
    setStillFailed(false);
    setAllowPlayback(false);
  }, [animatedUrl, stillUrl, fallbackUrl]);

  const restricted = reducedMotion || saveData;
  const canAnimate = !restricted || allowPlayback;
  const active = Boolean(animatedUrl) && canAnimate && inView && grantedUrl === animatedUrl;

  // Acquire a shared playback slot only while visible and allowed. The cleanup
  // releases it immediately when the item scrolls away, changes, or unmounts.
  useEffect(() => {
    if (!animatedUrl || !canAnimate || !inView) return undefined;

    let cancelled = false;
    let granted = false;
    const tryAcquire = () => {
      if (cancelled) return;
      if (!limiter.acquire()) return;
      granted = true;
      limiter.remove(tryAcquire);
      setGrantedUrl(animatedUrl);
    };

    limiter.add(tryAcquire);
    tryAcquire();

    return () => {
      cancelled = true;
      limiter.remove(tryAcquire);
      if (granted) {
        granted = false;
        limiter.release();
      }
      setGrantedUrl((current) => (current === animatedUrl ? null : current));
    };
  }, [animatedUrl, canAnimate, inView, limiter]);

  // Report a real failure only when there is nothing left to render: no usable
  // still and no animated rendition/fallback.
  useEffect(() => {
    if (!onError || reportedErrorRef.current) return;

    const stillUsable = Boolean(baseStill) && !stillFailed;
    if (stillUsable) return;

    const animatedAttemptFailed = animatedIsVideo ? videoFailed : animatedFailed;
    const fallbackUsable =
      Boolean(fallbackUrl) &&
      fallbackUrl !== animatedUrl &&
      !fallbackFailed;
    const animatedUsable =
      Boolean(animatedUrl) && (!animatedAttemptFailed || fallbackUsable);

    if (!animatedUsable) {
      reportedErrorRef.current = true;
      onError();
    }
  }, [
    onError,
    baseStill,
    stillFailed,
    animatedUrl,
    animatedIsVideo,
    videoFailed,
    animatedFailed,
    fallbackUrl,
    fallbackFailed,
  ]);

  const playable =
    interactive && restricted && !allowPlayback && Boolean(animatedUrl) && inView;

  const startPlayback = () => setAllowPlayback(true);

  // Browsers can refuse the initial autoplay (Low Power Mode, strict policies)
  // without firing an error event. Asking for play() explicitly surfaces that
  // as a rejected promise; the picker then swaps to the animated image so the
  // tile is not frozen. Chat bubbles leave this off and keep prior behavior.
  const handleVideoAutoplay = (event) => {
    if (!fallbackOnAutoplayBlock) return;
    const video = event.currentTarget;
    try {
      const result = video.play?.();
      if (result && typeof result.catch === "function") {
        result.catch(() => setVideoFailed(true));
      }
    } catch {
      setVideoFailed(true);
    }
  };

  const mediaProps = {
    className: `pointer-events-none ${mediaClassName}`,
    draggable: false,
  };

  let media = null;

  if (active && animatedIsVideo && !videoFailed) {
    media = (
      <video
        src={animatedUrl}
        poster={baseStill || undefined}
        autoPlay
        muted
        loop
        playsInline
        preload="auto"
        tabIndex={-1}
        aria-hidden="true"
        disablePictureInPicture
        {...mediaProps}
        onCanPlay={handleVideoAutoplay}
        onError={() => setVideoFailed(true)}
      />
    );
  } else if (active && !animatedIsVideo && !animatedFailed) {
    media = (
      <img
        src={animatedUrl}
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
        {...mediaProps}
        onError={() => setAnimatedFailed(true)}
      />
    );
  } else if (
    active &&
    (videoFailed || animatedFailed) &&
    fallbackUrl &&
    fallbackUrl !== animatedUrl &&
    !fallbackFailed
  ) {
    media = (
      <img
        src={fallbackUrl}
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
        {...mediaProps}
        onError={() => setFallbackFailed(true)}
      />
    );
  } else if (baseStill && !stillFailed) {
    media = (
      <img
        src={baseStill}
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
        {...mediaProps}
        onError={() => setStillFailed(true)}
      />
    );
  }

  // When a play button is shown, the wrapper stays decorative so the button
  // itself carries the accessible name. Making the whole media area a
  // role="button" would make the thread long-press handler skip it.
  const a11yProps = playable
    ? {}
    : alt
      ? { role: "img", "aria-label": alt }
      : { "aria-hidden": "true" };

  return (
    <span
      ref={hostRef}
      className={`relative ${className}`}
      {...a11yProps}
    >
      {media}
      {playable && (
        <>
          <span
            className="pointer-events-none absolute inset-0 z-10 bg-black/30"
            aria-hidden="true"
          />
          <button
            type="button"
            onClick={startPlayback}
            aria-label="Play animated GIF"
            className="absolute left-1/2 top-1/2 z-20 flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-none bg-black/60 text-white shadow-lg ring-1 ring-white/20 transition-transform hover:scale-105"
          >
            <Play size={18} fill="currentColor" aria-hidden="true" />
          </button>
        </>
      )}
    </span>
  );
};

export default AnimatedGif;
