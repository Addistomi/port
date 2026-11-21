import { useEffect, useMemo, useRef, useState } from "react";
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

const PRELOAD_MARGIN = "0px 150px"; // preload YouTube players for cards this close to the screen
const AUTOPLAY_FALLBACK_MS = 1500;  // if a preloaded player does not answer, reload it with autoplay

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

/* ==========================================================================
   One video
   ========================================================================== */

function ReelMedia({ video, rootRef, active, onActivate }) {
  const source = video.embedCode || video.url || "";
  const info = useMemo(() => getVideoInfo(source), [source]);
  const linkUrl = useMemo(() => extractSource(video.url || source), [video.url, source]);

  const frameRef = useRef(null);
  const iframeRef = useRef(null);
  const videoRef = useRef(null);

  const [started, setStarted] = useState(false); // YouTube: has it really begun playing?
  const [autoplayFallback, setAutoplayFallback] = useState(false);

  const fast = connectionLevel() === "fast";
  const near = useNearScreen(frameRef, rootRef);
  const inView = useNearScreen(frameRef, rootRef, { margin: PRELOAD_MARGIN, sticky: false });

  const isFile = info?.type === "file";
  const isYouTube = info?.provider === "youtube";
  const playable = isFile || info?.type === "embed";

  const load = usePlayerLoad(active, fast ? SLOW_AFTER_MS : SLOW_AFTER_MS * 2.5, isYouTube ? started : undefined);

  const rawPoster = video.poster || info?.poster || "";
  const poster = fast ? rawPoster : rawPoster.replace("maxresdefault", "hqdefault");
  const warmHref = info?.embedUrl || info?.fileUrl;

  // YouTube players are loaded early (hidden under the cover) so a tap plays at once.
  const preload = isYouTube && inView && fast;
  const mountEmbed = info?.type === "embed" && (active || preload);
  const mounted = mountEmbed || (active && isFile);

  // Play, pause and drag-to-seek for YouTube and for direct video files.
  // TikTok, Instagram and the others bring their own controls.
  const youtube = useYouTubeControls(iframeRef, isYouTube && load.ready);
  const file = useVideoControls(videoRef, active && isFile, load.attempt);
  const controls = isYouTube ? youtube : isFile ? file : null;

  const { start, stop } = youtube;
  const { reset, retry } = load;

  // Connections to the player's servers, opened before they are needed.
  useEffect(() => {
    if (near && warmHref) warmUp(warmHref);
  }, [near, warmHref]);

  // The player was removed from the page: forget that it had loaded.
  useEffect(() => {
    if (!mounted) reset();
  }, [mounted, reset]);

  // Remember that YouTube has really started, so its loading screen is never shown.
  useEffect(() => {
    if (active && youtube.playing) setStarted(true);
  }, [active, youtube.playing]);

  useEffect(() => {
    setStarted(false);
  }, [load.attempt]);

  // Only one video plays at a time: when another card is chosen, this one
  // is paused and goes back to its cover.
  useEffect(() => {
    if (!active) return undefined;
    return () => {
      stop();
      setStarted(false);
    };
  }, [active, stop]);

  // Tap: play with sound from the start.
  useEffect(() => {
    if (active && isYouTube && youtube.ready) start();
  }, [active, isYouTube, youtube.ready, start]);

  // If a preloaded player never answers, reload it once with autoplay in its address.
  useEffect(() => {
    if (!active || !isYouTube || youtube.ready || !load.ready || autoplayFallback) return undefined;
    const timer = setTimeout(() => {
      setAutoplayFallback(true);
      retry();
    }, AUTOPLAY_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [active, isYouTube, youtube.ready, load.ready, retry, autoplayFallback]);

  // Not playable here: a plain link, or a message.
  if (!playable) {
    return (
      <div className="reel-frame" ref={frameRef}>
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

  const slow = active && load.slow;
  const playerShown = isYouTube ? started : load.ready;
  const showCover = !active || !playerShown;

  // Created early (no autoplay) when preloading; created at the tap otherwise.
  const embedSrc =
    info.type === "embed" && (!isYouTube || !fast || autoplayFallback)
      ? withAutoplay(info.embedUrl)
      : info.embedUrl;

  // YouTube ignores the mouse (so it never shows its own overlays), so a click
  // on the picture pauses or plays through our own controls.
  const handleFrameClick = (event) => {
    if (!active || !controls || event.target.closest(".reel-cover")) return;
    controls.toggle();
  };

  return (
    <>
      <div className="reel-frame" ref={frameRef} onClick={handleFrameClick}>
        {active && isFile && (
          <video
            key={load.attempt}
            ref={videoRef}
            src={info.fileUrl}
            poster={poster || undefined}
            autoPlay
            playsInline
            preload={fast ? "auto" : "metadata"}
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
          <div className={`reel-cover${slow ? " is-slow" : active ? " is-loading" : ""}`}>
            {near && poster && !slow && <Poster src={poster} />}

            {active ? (
              <Loader slow={slow} onRetry={retry} href={linkUrl} />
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
        )}
      </div>

      {active && controls && <ReelControls controls={controls} />}
    </>
  );
}

function ReelCard({ video, rootRef, active, onActivate }) {
  return (
    <article className={`reel${active ? " is-playing" : ""}`}>
      <ReelMedia
        video={video}
        rootRef={rootRef}
        active={active}
        onActivate={() => onActivate(video.id)}
      />
    </article>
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

  if (status === "off" || (status === "ready" && !hasItems)) return null;

  const showError = status === "error" && !hasItems;
  const showSkeleton = status === "loading" && !hasItems;

  return (
    <section
      className="reels"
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
            />
          ))}
        </div>
      )}
    </section>
  );
}
