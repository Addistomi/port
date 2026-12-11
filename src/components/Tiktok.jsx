import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useReels } from "../data/reelsData.js";
import { extractSource, getVideoInfo, withAutoplay } from "../data/videoLinks.js";
import {
  SLOW_AFTER_MS,
  connectionLevel,
  useNearScreen,
  usePlayerLoad,
  useRowScroll,
  warmUp,
} from "../data/reelUtils.js";
import { useVideoControls, useYouTubeControls } from "../data/reelControls.js";
import ReelControls from "./ReelControls.jsx";

/* ==========================================================================
   Settings
   ========================================================================== */

const PRELOAD_MARGIN = "0px 400px"; // cards this close to the screen are loaded ahead of the tap
const AUTOPLAY_FALLBACK_MS = 1000;  // a preloaded YouTube player that stays silent is reloaded with autoplay

/* ==========================================================================
   Helpers
   ========================================================================== */

/** Removes mute / muted from a player address so the video starts with sound. */
function withSound(url) {
  try {
    const parsed = new URL(url, window.location.href);
    parsed.searchParams.delete("mute");
    parsed.searchParams.delete("muted");
    return parsed.toString();
  } catch {
    return url.replace(/([?&])(mute|muted)=[^&#]*&?/gi, "$1").replace(/[?&]$/, "");
  }
}

/** Sends a command to a YouTube iframe. */
function commandPlayer(iframe, func, args = []) {
  try {
    iframe?.contentWindow?.postMessage(JSON.stringify({ event: "command", func, args }), "*");
  } catch {
    /* the player is not reachable yet */
  }
}

/* ==========================================================================
   Small pieces
   ========================================================================== */

/** Spinner while the video starts, or a small Reload / Open pill when it is slow. */
function Loader({ slow, onRetry, href }) {
  if (!slow) {
    return (
      <div className="reel-status" role="status" aria-label="Loading video">
        <span className="reel-spinner" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className="reel-status is-slow" role="status" aria-live="polite">
      <div className="reel-actions">
        <button type="button" onClick={onRetry}>Reload</button>
        <a href={href} target="_blank" rel="noopener noreferrer">Open</a>
      </div>
    </div>
  );
}

function Poster({ src }) {
  return (
    <img
      className="reel-poster"
      src={src}
      alt=""
      decoding="async"
      draggable="false"
      onError={(event) => {
        // Not every YouTube video has the largest thumbnail: use the smaller one.
        const image = event.currentTarget;
        if (image.src.includes("maxresdefault")) {
          image.src = image.src.replace("maxresdefault", "hqdefault");
        }
      }}
    />
  );
}

/** What the card shows when the video cannot be played here. */
function FallbackFrame({ info, linkUrl }) {
  return (
    <div className="reel-frame">
      {info ? (
        <div className="reel-link">
          <a href={linkUrl} target="_blank" rel="noopener noreferrer">Watch video</a>
        </div>
      ) : (
        <div className="reel-unavailable">Video unavailable</div>
      )}
    </div>
  );
}

/** The cover over the player: poster, play button, and the loading state. */
function Cover({ active, slow, near, poster, linkUrl, warmHref, onRetry, onActivate }) {
  const state = slow ? " is-slow" : active ? " is-loading" : "";

  return (
    <div className={`reel-cover${state}`}>
      {near && poster && !slow && <Poster src={poster} />}

      {active ? (
        <Loader slow={slow} onRetry={onRetry} href={linkUrl} />
      ) : (
        <button
          type="button"
          className="reel-play"
          aria-label="Play video"
          onClick={onActivate}
          onPointerDown={(event) => event.pointerType === "mouse" && onActivate()}
          onFocus={() => warmHref && warmUp(warmHref)}
        >
          <span className="reel-play-icon" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/* ==========================================================================
   One video
   ========================================================================== */

function PlayableMedia({ video, info, linkUrl, rootRef, active, onActivate }) {
  const frameRef = useRef(null);
  const iframeRef = useRef(null);
  const videoRef = useRef(null);

  const [started, setStarted] = useState(false); // YouTube: has it really begun playing?
  const [autoplayFallback, setAutoplayFallback] = useState(false);

  const fast = connectionLevel() === "fast";
  const near = useNearScreen(frameRef, rootRef);
  const inView = useNearScreen(frameRef, rootRef, { margin: PRELOAD_MARGIN, sticky: false });

  const isFile = info.type === "file";
  const isEmbed = info.type === "embed";
  const isYouTube = info.provider === "youtube";

  const load = usePlayerLoad(active, fast ? SLOW_AFTER_MS : SLOW_AFTER_MS * 2.5, isYouTube ? started : undefined);
  const { reset, retry } = load;

  const rawPoster = video.poster || info.poster || "";
  const poster = fast ? rawPoster : rawPoster.replace("maxresdefault", "hqdefault");
  const warmHref = info.embedUrl || info.fileUrl;

  // YouTube players and video files are loaded ahead of the tap (hidden under
  // the cover), so pressing play starts them at once. TikTok, Instagram and the
  // others are only loaded when tapped, because they would start by themselves.
  const preload = inView && fast && (isYouTube || isFile);
  const mountEmbed = isEmbed && (active || preload);
  const mountFile = isFile && (active || preload);
  const mounted = mountEmbed || mountFile;

  // Play, pause and drag-to-seek for YouTube and for video files.
  const youtube = useYouTubeControls(iframeRef, isYouTube && load.ready);
  const file = useVideoControls(videoRef, active && isFile, load.attempt);
  const controls = isYouTube ? youtube : isFile ? file : null;
  const { start, stop } = youtube;

  const unmute = useCallback(() => {
    commandPlayer(iframeRef.current, "unMute");
    commandPlayer(iframeRef.current, "setVolume", [100]);
  }, []);

  // The latest "loaded" callback, readable from effects without re-running them.
  const markReadyRef = useRef(load.markReady);
  markReadyRef.current = load.markReady;

  /* ---------- Loading ahead ---------- */

  // Connections to the player's servers, opened before they are needed.
  useEffect(() => {
    if (near && warmHref) warmUp(warmHref);
  }, [near, warmHref]);

  // The player was removed from the page: forget that it had loaded.
  useEffect(() => {
    if (!mounted) reset();
  }, [mounted, reset]);

  /* ---------- Playing ---------- */

  // Only one video plays at a time: when another card is chosen, this one
  // is paused and goes back to its cover.
  useEffect(() => {
    if (!active) return undefined;
    return () => {
      stop();
      setStarted(false);
    };
  }, [active, stop]);

  // A preloaded video file starts on the tap.
  useEffect(() => {
    const element = videoRef.current;
    if (!active || !isFile || !element) return;
    if (element.readyState >= 2) markReadyRef.current();
    element.currentTime = 0;
    element.play().catch(() => {});
  }, [active, isFile, load.attempt]);

  // YouTube: remember that it has really started, so its loading screen is never shown.
  useEffect(() => {
    if (active && youtube.playing) setStarted(true);
  }, [active, youtube.playing]);

  useEffect(() => {
    setStarted(false);
  }, [load.attempt]);

  // YouTube: sound on, then play from the start.
  useEffect(() => {
    if (!active || !isYouTube || !youtube.ready) return;
    unmute();
    start();
  }, [active, isYouTube, youtube.ready, unmute, start]);

  // ...and once more when it is really playing (after the reload below).
  useEffect(() => {
    if (active && isYouTube && youtube.playing) unmute();
  }, [active, isYouTube, youtube.playing, unmute]);

  // A preloaded YouTube player that never answers is reloaded once, with autoplay in its address.
  useEffect(() => {
    if (!active || !isYouTube || youtube.ready || !load.ready || autoplayFallback) return undefined;
    const timer = setTimeout(() => {
      setAutoplayFallback(true);
      retry();
    }, AUTOPLAY_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [active, isYouTube, youtube.ready, load.ready, retry, autoplayFallback]);

  /* ---------- Render ---------- */

  const slow = active && load.slow;
  const playerShown = isYouTube ? started : load.ready;
  const showCover = !active || !playerShown;

  // Loaded early without autoplay; autoplay is added only for the fallback and for other providers.
  const needsAutoplay = !isYouTube || !fast || autoplayFallback;
  const embedSrc = isEmbed ? withSound(needsAutoplay ? withAutoplay(info.embedUrl) : info.embedUrl) : undefined;

  // YouTube ignores the mouse (so it never shows its own overlays), so a click
  // on the picture pauses or plays through our own controls.
  const handleFrameClick = (event) => {
    if (!active || !controls || event.target.closest(".reel-cover")) return;
    controls.toggle();
  };

  return (
    <>
      <div className="reel-frame" ref={frameRef} onClick={handleFrameClick}>
        {mountFile && (
          <video
            key={load.attempt}
            ref={videoRef}
            src={info.fileUrl}
            poster={poster || undefined}
            muted={false}
            playsInline
            preload={fast || active ? "auto" : "metadata"}
            onLoadedData={load.markReady}
            onError={load.markStuck}
          />
        )}

        {mountEmbed && (
          <iframe
            key={load.attempt}
            ref={iframeRef}
            className={isYouTube ? "is-youtube" : undefined}
            src={embedSrc}
            title="Video"
            tabIndex={active ? 0 : -1}
            aria-hidden={active ? undefined : true}
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            onLoad={load.markReady}
          />
        )}

        {showCover && (
          <Cover
            active={active}
            slow={slow}
            near={near}
            poster={poster}
            linkUrl={linkUrl}
            warmHref={warmHref}
            onRetry={retry}
            onActivate={onActivate}
          />
        )}
      </div>

      {active && controls && <ReelControls controls={controls} />}
    </>
  );
}

function ReelMedia({ video, ...props }) {
  const source = video.embedCode || video.url || "";
  const info = useMemo(() => getVideoInfo(source), [source]);
  const linkUrl = useMemo(() => extractSource(video.url || source), [video.url, source]);

  const playable = info?.type === "file" || info?.type === "embed";
  if (!playable) return <FallbackFrame info={info} linkUrl={linkUrl} />;

  return <PlayableMedia video={video} info={info} linkUrl={linkUrl} {...props} />;
}

function ReelCard({ video, rootRef, active, onActivate, onClose }) {
  const slotRef = useRef(null);
  const [slotHeight, setSlotHeight] = useState(null);

  // The card leaves the row when it pops out, so the empty place keeps its size.
  const handleActivate = () => {
    const measured = slotRef.current?.offsetHeight ?? null;
    setSlotHeight((current) => current ?? measured);
    onActivate(video.id);
  };

  useEffect(() => {
    if (!active) setSlotHeight(null);
  }, [active]);

  return (
    <div
      className="reel-slot"
      ref={slotRef}
      style={active && slotHeight ? { height: slotHeight } : undefined}
    >
      <article className={`reel${active ? " is-playing" : ""}`}>
        <ReelMedia video={video} rootRef={rootRef} active={active} onActivate={handleActivate} />

        {active && (
          <button type="button" className="reel-close" aria-label="Close video" onClick={onClose}>
            ×
          </button>
        )}
      </article>
    </div>
  );
}

/* ==========================================================================
   Section
   ========================================================================== */

export default function TikTokReels() {
  const { items, status, online, reload } = useReels();
  const rowRef = useRef(null);
  const row = useRowScroll(rowRef, items.length);
  const [activeId, setActiveId] = useState(null); // the one video that is playing

  const hasItems = items.length > 0;
  const popped = activeId !== null;
  const close = useCallback(() => setActiveId(null), []);

  // While a card is popped out: Escape closes it and the page behind does not scroll.
  useEffect(() => {
    if (!popped) return undefined;
    const onKey = (event) => event.key === "Escape" && close();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [popped, close]);

  if (status === "off" || (status === "ready" && !hasItems)) return null;

  const showError = status === "error" && !hasItems;
  const showSkeleton = status === "loading" && !hasItems;

  return (
    <section
      className={`reels${popped ? " has-popout" : ""}`}
      id="reels"
      aria-labelledby="reelsTitle"
      aria-busy={status === "loading"}
    >
      <div className="reels-head">
        <div>
          <h2 id="reelsTitle">Short cuts</h2>
          <p>Quick edits from my videos. Tap one to play.</p>
        </div>

        {items.length > 1 && (
          <div className="reels-nav">
            <button type="button" onClick={() => row.scrollBy(-1)} disabled={row.start} aria-label="Previous videos">
              ‹
            </button>
            <button type="button" onClick={() => row.scrollBy(1)} disabled={row.end} aria-label="Next videos">
              ›
            </button>
          </div>
        )}
      </div>

      {popped && <div className="reels-backdrop" onClick={close} aria-hidden="true" />}

      {showError ? (
        <div className="reels-error" role="alert">
          <p>{online ? "The videos could not be loaded." : "No internet connection."}</p>
          <button type="button" onClick={reload}>Try again</button>
        </div>
      ) : (
        <div className="reels-row" ref={rowRef}>
          {showSkeleton &&
            [0, 1, 2].map((index) => (
              <div className="reel skeleton" key={index} aria-hidden="true">
                <span className="reel-spinner" />
              </div>
            ))}

          {items.map((video) => (
            <ReelCard
              key={video.id}
              video={video}
              rootRef={rowRef}
              active={activeId === video.id}
              onActivate={setActiveId}
              onClose={close}
            />
          ))}
        </div>
      )}
    </section>
  );
}