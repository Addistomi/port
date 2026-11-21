import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  collection,
  onSnapshot,
  query,
  where,
} from "firebase/firestore";
import { db, configured } from "../firebase.js";

/**
 * Wedding videos from two Firestore collections:
 *   wedding  -> landscape videos
 *   pwedding -> portrait videos
 *
 * Current document fields:
 *   title, sortOrder, description, embedUrl, published
 *
 * The legacy url/embedCode/order field names are also read temporarily so
 * older documents can still display while they are migrated.
 */

const LANDSCAPE_COLLECTION = "wedding";
const PORTRAIT_COLLECTION = "pwedding";
const SLOW_AFTER_MS = 8000;

const IFRAME_SRC = /<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/i;
const VIDEO_FILE = /\.(mp4|webm|mov|m4v|ogv)$/i;

// Accept a plain URL or a full iframe snippet and return its src URL.
function extractSource(value = "") {
  const input = String(value ?? "").trim();
  const match = input.match(IFRAME_SRC);
  return (match ? match[1] : input).replace(/&amp;/g, "&").trim();
}

function parseUrl(value = "") {
  try {
    const url = new URL(extractSource(value));
    return ["http:", "https:"].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

function vimeoEmbed({ url, path }) {
  const match = path.match(/\/(?:video\/)?(\d+)(?:\/([a-z0-9]+))?/i);
  if (!match) return null;

  const params = new URLSearchParams(url.search);
  const hash = match[2] || params.get("h");
  if (hash) params.set("h", hash);

  ["title", "byline", "portrait", "badge"].forEach((key) =>
    params.set(key, "0")
  );
  params.set("dnt", "1");
  params.set("playsinline", "1");

  return `https://player.vimeo.com/video/${match[1]}?${params.toString()}`;
}

const PROVIDERS = [
  {
    name: "Vimeo",
    match: (host) => host === "vimeo.com" || host.endsWith(".vimeo.com"),
    embed: vimeoEmbed,
  },
  {
    name: "YouTube",
    match: (host) =>
      host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com") ||
      host === "youtube-nocookie.com" || host.endsWith(".youtube-nocookie.com"),
    embed: ({ url, host, path }) => {
      const id =
        host === "youtu.be"
          ? path.split("/")[1]
          : path === "/watch"
            ? url.searchParams.get("v")
            : path.match(/^\/(?:shorts|embed|live|v)\/([\w-]{6,})/)?.[1];

      return id
        ? `https://www.youtube.com/embed/${encodeURIComponent(id)}?autoplay=1&playsinline=1&rel=0&modestbranding=1&iv_load_policy=3&fs=1`
        : null;
    },
    poster: ({ url, host, path }) => {
      const id =
        host === "youtu.be"
          ? path.split("/")[1]
          : path === "/watch"
            ? url.searchParams.get("v")
            : path.match(/^\/(?:shorts|embed|live|v)\/([\w-]{6,})/)?.[1];
      return id ? encodeURIComponent(id) : null;
    },
  },
  {
    name: "TikTok",
    match: (host) => host === "tiktok.com" || host.endsWith(".tiktok.com"),
    embed: ({ path }) => {
      const id =
        path.match(/\/video\/(\d+)/)?.[1] ||
        path.match(/\/embed\/v2\/(\d+)/)?.[1];
      return id ? `https://www.tiktok.com/embed/v2/${id}` : null;
    },
  },
  {
    name: "Instagram",
    match: (host) => host === "instagram.com" || host.endsWith(".instagram.com"),
    embed: ({ path }) => {
      const match = path.match(/\/(reel|reels|p|tv)\/([\w-]+)/);
      if (!match) return null;
      const kind = match[1] === "reels" ? "reel" : match[1];
      return `https://www.instagram.com/${kind}/${match[2]}/embed`;
    },
  },
  {
    name: "Facebook",
    match: (host) =>
      host === "facebook.com" || host.endsWith(".facebook.com") || host === "fb.watch",
    embed: ({ url, path }) => {
      if (path.startsWith("/plugins/video.php")) return url.href;
      return `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url.href)}&show_text=false`;
    },
  },
  {
    name: "Google Drive",
    match: (host) => host === "drive.google.com" || host.endsWith(".drive.google.com") || host === "docs.google.com",
    embed: ({ url, path }) => {
      const id = path.match(/\/file\/d\/([^/]+)/)?.[1] || url.searchParams.get("id");
      return id ? `https://drive.google.com/file/d/${encodeURIComponent(id)}/preview` : null;
    },
  },
];

/** Convert a saved embed URL into an iframe or direct-video source. */
function getVideoInfo(value = "") {
  const url = parseUrl(value);
  if (!url) return null;

  const host = url.hostname.replace(/^(www\.|m\.)/i, "").toLowerCase();
  const context = { url, host, path: url.pathname };

  for (const provider of PROVIDERS) {
    if (!provider.match(host)) continue;
    const embedUrl = provider.embed(context);
    if (embedUrl) {
      const posterId = provider.poster ? provider.poster(context) : null;
      return { type: "embed", name: provider.name, embedUrl, posterId };
    }
  }

  if (VIDEO_FILE.test(url.pathname)) {
    return { type: "file", name: "Video file", fileUrl: url.href };
  }

  // The admin stores iframe src values in embedUrl. Support custom embed
  // providers too, not only the providers listed above.
  return { type: "embed", name: "Embedded video", embedUrl: url.href };
}

/** Live list of published documents from one collection. */
function useVideoCollection(name) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!configured || !db) {
      setLoading(false);
      setError("Firebase is not configured.");
      return undefined;
    }

    setLoading(true);
    setError("");

    // Firestore security rules are not filters. This query explicitly limits
    // public reads to documents whose published field is boolean true.
    const publishedQuery = query(
      collection(db, name),
      where("published", "==", true)
    );

    const unsubscribe = onSnapshot(
      publishedQuery,
      (snapshot) => {
        const nextItems = snapshot.docs
          .map((document) => {
            const data = document.data();
            return {
              id: document.id,
              ...data,
              // Current schema first; legacy fields are fallback only.
              embedUrl: data.embedUrl || data.embedCode || data.url || "",
              sortOrder: Number(data.sortOrder ?? data.order ?? 0),
            };
          })
          .filter((video) => video.embedUrl)
          .sort((a, b) => a.sortOrder - b.sortOrder);

        setItems(nextItems);
        setLoading(false);
        setError("");
      },
      (err) => {
        console.error(`Firestore read failed for "${name}":`, err);
        setItems([]);
        setLoading(false);
        setError(err?.message || err?.code || "Could not load videos.");
      }
    );

    return unsubscribe;
  }, [name]);

  return { items, loading, error };
}

/** True when the player is close to the viewport. */
function useNearScreen(ref, margin = "300px 0px") {
  const [near, setNear] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element || near) return undefined;

    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return undefined;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: margin }
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, near, margin]);

  return near;
}

/** Tracks player load and exposes a retry action. */
function usePlayerLoad(enabled) {
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!enabled || ready) return undefined;
    setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, ready, attempt]);

  const markReady = useCallback(() => {
    setReady(true);
    setSlow(false);
  }, []);

  const markStuck = useCallback(() => setSlow(true), []);

  const retry = useCallback(() => {
    setReady(false);
    setSlow(false);
    setAttempt((value) => value + 1);
  }, []);

  return { attempt, ready, slow, markReady, markStuck, retry };
}

function Loader({ slow, onRetry }) {
  return (
    <div className={`wd-loader${slow ? " is-slow" : ""}`} role="status" aria-live="polite">
      {slow ? (
        <>
          <p className="wd-loader-text">Taking longer than usual…</p>
          <button type="button" onClick={onRetry}>Reload video</button>
        </>
      ) : (
        <>
          <span className="wd-spinner" aria-hidden="true" />
          <p className="wd-loader-text">Loading video…</p>
        </>
      )}
    </div>
  );
}

/** Loads the YouTube IFrame API once. */
let ytApiPromise = null;
function loadYouTubeApi() {
  if (typeof window === "undefined") return Promise.reject(new Error("No window"));
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);

  if (!ytApiPromise) {
    ytApiPromise = new Promise((resolve, reject) => {
      const previous = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof previous === "function") previous();
        resolve(window.YT);
      };
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.onerror = () => {
        ytApiPromise = null;
        reject(new Error("YouTube player could not load."));
      };
      document.head.appendChild(script);
    });
  }
  return ytApiPromise;
}

/** Thumbnail + play button (also used as the paused / ended cover, so
 *  YouTube's own pause screen and suggestions are never visible). */
function Poster({ id, title, onPlay, loading = false }) {
  const [src, setSrc] = useState(`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`);

  return (
    <button
      type="button"
      className={`wd-poster${loading ? " is-loading" : ""}`}
      onClick={onPlay}
      disabled={loading}
      aria-label={`Play ${title}`}
    >
      <img
        src={src}
        alt=""
        loading="lazy"
        onError={() => setSrc(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`)}
      />
      <span className="wd-play" aria-hidden="true">
        {loading ? (
          <span className="wd-spinner" />
        ) : (
          <svg viewBox="0 0 24 24" width="28" height="28"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>
        )}
      </span>
    </button>
  );
}

const fmtTime = (sec = 0) => {
  const t = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(t / 60);
  const s2 = String(t % 60).padStart(2, "0");
  return `${m}:${s2}`;
};

const getFullscreenElement = () =>
  document.fullscreenElement || document.webkitFullscreenElement || null;

// Turn YouTube captions (including auto-generated ones) off.
function disableCaptions(player) {
  try {
    player.unloadModule("captions");
    player.unloadModule("cc");
  } catch {
    /* not loaded yet */
  }
}

/** Big "card" over a blurred page that plays the video with our own controls only.
 *  YouTube's interface is hidden:
 *  - native controls, title, logo and keyboard are off
 *  - the iframe is taller than the stage, so YouTube's title bar is clipped
 *  - a transparent layer blocks YouTube's hover/pause UI
 *  - paused / ended screens are covered by a blurred layer
 *  Our own bar gives play/pause, a draggable seek bar, -10s/+10s, mute and
 *  fullscreen. */
function YouTubeLightbox({ id, title, portrait, onClose }) {
  const rootRef = useRef(null);
  const hostRef = useRef(null);
  const playerRef = useRef(null);
  const hideTimer = useRef(null);
  const scrubbing = useRef(false);

  const [phase, setPhase] = useState("loading"); // loading | playing | paused | ended
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [showUi, setShowUi] = useState(true);
  const [isFull, setIsFull] = useState(false);
  const [failed, setFailed] = useState(false);

  /* ---- controls helpers ---- */
  const poke = useCallback(() => {
    setShowUi(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setShowUi(false), 2800);
  }, []);

  const toggle = useCallback(() => {
    const p = playerRef.current;
    if (!p || typeof p.playVideo !== "function") return;

    const state = typeof p.getPlayerState === "function" ? p.getPlayerState() : -1;
    const isPlaying = state === 1 || state === 3; // playing or buffering

    if (isPlaying) {
      p.pauseVideo();
    } else {
      if (state === 0) p.seekTo(0, true); // ended: start again
      p.playVideo();

      // Some phones refuse to start with sound from a script. If nothing
      // started shortly after the tap, start muted (always allowed); the
      // viewer can unmute with the speaker button.
      setTimeout(() => {
        const current = playerRef.current;
        if (!current || typeof current.getPlayerState !== "function") return;
        const st = current.getPlayerState();
        if (st !== 1 && st !== 3) {
          current.mute();
          setMuted(true);
          current.playVideo();
        }
      }, 1200);
    }
    poke();
  }, [poke]);

  const skip = useCallback(
    (delta) => {
      const p = playerRef.current;
      if (!p || typeof p.getCurrentTime !== "function") return;
      const next = Math.min(Math.max(0, p.getCurrentTime() + delta), p.getDuration() || Infinity);
      p.seekTo(next, true);
      setTime(next);
      poke();
    },
    [poke]
  );

  const toggleMute = () => {
    const p = playerRef.current;
    if (!p) return;
    if (p.isMuted()) {
      p.unMute();
      setMuted(false);
    } else {
      p.mute();
      setMuted(true);
    }
    poke();
  };

  const toggleFullscreen = () => {
    const el = rootRef.current;
    if (!el) return;
    if (getFullscreenElement()) {
      (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
    } else {
      (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el);
    }
    poke();
  };

  const close = useCallback(() => {
    if (getFullscreenElement()) {
      (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
    }
    onClose();
  }, [onClose]);

  /* ---- create the player ---- */
  useEffect(() => {
    let cancelled = false;

    loadYouTubeApi()
      .then((YT) => {
        if (cancelled || !hostRef.current) return;
        const mount = document.createElement("div");
        hostRef.current.appendChild(mount);

        playerRef.current = new YT.Player(mount, {
          videoId: id,
          playerVars: {
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            fs: 0,
            iv_load_policy: 3,
            modestbranding: 1,
            rel: 0,
            playsinline: 1,
            cc_load_policy: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: (e) => {
              disableCaptions(e.target);
              setDuration(e.target.getDuration() || 0);
              e.target.playVideo();
            },
            onStateChange: (e) => {
              const S = YT.PlayerState;
              if (e.data === S.PLAYING) {
                disableCaptions(e.target);
                setPhase("playing");
                setDuration(e.target.getDuration() || 0);
              } else if (e.data === S.PAUSED) setPhase("paused");
              else if (e.data === S.ENDED) setPhase("ended");
              else if (e.data === S.CUED || e.data === -1) {
                // Autoplay was blocked (common on phones): show the play button.
                setTimeout(() => {
                  const st = playerRef.current?.getPlayerState?.();
                  if (st === -1 || st === 5) setPhase("paused");
                }, 1500);
              }
            },
            onError: () => setFailed(true),
          },
        });
      })
      .catch(() => setFailed(true));

    return () => {
      cancelled = true;
      try {
        playerRef.current?.destroy();
      } catch {
        /* ignore */
      }
      playerRef.current = null;
    };
  }, [id]);

  /* ---- never leave the viewer on an endless spinner ---- */
  useEffect(() => {
    if (phase !== "loading") return undefined;
    const t = setTimeout(() => setPhase((p) => (p === "loading" ? "paused" : p)), 5000);
    return () => clearTimeout(t);
  }, [phase]);

  /* ---- progress ticker ---- */
  useEffect(() => {
    const timer = setInterval(() => {
      const p = playerRef.current;
      if (!p || typeof p.getCurrentTime !== "function" || scrubbing.current) return;
      setTime(p.getCurrentTime() || 0);
      const d = p.getDuration() || 0;
      if (d) setDuration(d);
    }, 250);
    return () => clearInterval(timer);
  }, []);

  /* ---- open: lock page scroll, focus (fullscreen only if the visitor taps the button) ---- */
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const el = rootRef.current;
    el?.focus();
    const onFs = () => setIsFull(Boolean(getFullscreenElement()));
    document.addEventListener("fullscreenchange", onFs);
    document.addEventListener("webkitfullscreenchange", onFs);
    poke();

    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("fullscreenchange", onFs);
      document.removeEventListener("webkitfullscreenchange", onFs);
      clearTimeout(hideTimer.current);
    };
  }, [poke]);

  /* ---- keyboard ---- */
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") {
        // First Escape leaves browser fullscreen on its own; the next closes the card.
        if (!getFullscreenElement()) close();
      } else if (e.key === " " || e.key === "k") {
        e.preventDefault();
        toggle();
      } else if (e.key === "ArrowRight") {
        skip(5);
      } else if (e.key === "ArrowLeft") {
        skip(-5);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, toggle, skip]);

  /* ---- seek bar (drag forward / backward) ---- */
  const onScrub = (e) => {
    scrubbing.current = true;
    setTime(Number(e.target.value));
    poke();
  };

  const commitScrub = (e) => {
    const t = Number(e.currentTarget.value);
    scrubbing.current = false;
    playerRef.current?.seekTo?.(t, true);
    setTime(t);
    poke();
  };

  const pct = duration ? Math.min(100, (time / duration) * 100) : 0;
  const stageClass = `wd-lb-stage ${portrait ? "wd-lb-stage--port" : "wd-lb-stage--land"}`;

  return createPortal(
    <div
      className={`wd-lb is-${phase}${showUi ? " is-ui" : ""}${isFull ? " is-full" : ""}`}
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      onMouseMove={poke}
      onTouchStart={poke}
    >
      <div className="wd-lb-backdrop" onClick={close} />

      <button type="button" className="wd-lb-close" onClick={close} aria-label="Close video">
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      </button>

      <div className={stageClass}>
        <div className="wd-yt-box" ref={hostRef} />

        {/* blocks YouTube's own hover UI; a tap plays / pauses */}
        <button
          type="button"
          className="wd-tap"
          onClick={toggle}
          aria-label={phase === "playing" ? "Pause video" : "Play video"}
        />

        {/* paused / ended / loading cover (hides any YouTube pause screen) */}
        {phase !== "playing" && (
          <div className={`wd-lb-cover is-${phase}`} onClick={toggle}>
            <img src={`https://i.ytimg.com/vi/${id}/hqdefault.jpg`} alt="" />
            <span className="wd-play" aria-hidden="true">
              {phase === "loading" ? (
                <span className="wd-spinner" />
              ) : (
                <svg viewBox="0 0 24 24" width="28" height="28"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>
              )}
            </span>
          </div>
        )}

        {failed && (
          <a
            className="wd-yt-fail"
            href={`https://www.youtube.com/watch?v=${id}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Could not load the player. Open video ↗
          </a>
        )}

        {/* our own controls */}
        <div className="wd-ctrl" onClick={(e) => e.stopPropagation()}>
          <input
            className="wd-seek"
            type="range"
            min="0"
            max={duration || 0}
            step="0.1"
            value={Math.min(time, duration || 0)}
            onChange={onScrub}
            onPointerUp={commitScrub}
            onMouseUp={commitScrub}
            onTouchEnd={commitScrub}
            onKeyUp={commitScrub}
            aria-label="Seek"
            aria-valuetext={`${fmtTime(time)} of ${fmtTime(duration)}`}
            style={{ "--wd-pct": `${pct}%` }}
          />
          <div className="wd-ctrl-row">
            <button type="button" className="wd-btn" onClick={toggle} aria-label={phase === "playing" ? "Pause" : "Play"}>
              {phase === "playing" ? (
                <svg viewBox="0 0 24 24" width="22" height="22"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor" /></svg>
              ) : (
                <svg viewBox="0 0 24 24" width="22" height="22"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>
              )}
            </button>
            <button type="button" className="wd-btn wd-btn--txt" onClick={() => skip(-10)} aria-label="Back 10 seconds">−10</button>
            <button type="button" className="wd-btn wd-btn--txt" onClick={() => skip(10)} aria-label="Forward 10 seconds">+10</button>
            <span className="wd-time">{fmtTime(time)} / {fmtTime(duration)}</span>
            <span className="wd-spacer" />
            <button type="button" className="wd-btn" onClick={toggleMute} aria-label={muted ? "Unmute" : "Mute"}>
              {muted ? (
                <svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" /><path d="M16 9l5 6M21 9l-5 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
              ) : (
                <svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" /><path d="M16 8.5a5 5 0 010 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" /></svg>
              )}
            </button>
            <button type="button" className="wd-btn" onClick={toggleFullscreen} aria-label="Toggle full screen">
              <svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

function WeddingMedia({ video, portrait }) {
  const source = video.embedUrl || video.embedCode || video.url || "";
  const info = useMemo(() => getVideoInfo(source), [source]);
  const linkUrl = useMemo(() => extractSource(source), [source]);

  const frameRef = useRef(null);
  const near = useNearScreen(frameRef);
  const isPlayable = info?.type === "embed" || info?.type === "file";
  const [open, setOpen] = useState(false);
  const usePoster = Boolean(info?.posterId);
  const mountPlayer = !usePoster && near;
  const load = usePlayerLoad(isPlayable && mountPlayer);
  const frameClass = `wd-frame ${portrait ? "wd-frame--port" : "wd-frame--land"}`;

  if (!isPlayable) {
    return (
      <div className={frameClass} ref={frameRef}>
        <div className="wd-fallback">
          {info ? (
            <>
              <span>{info.name || "External link"}</span>
              <a href={linkUrl} target="_blank" rel="noopener noreferrer">Open video link ↗</a>
            </>
          ) : (
            <span>Video link is invalid.</span>
          )}
        </div>
      </div>
    );
  }

  const title = video.title || `${info.name || "Wedding"} video`;

  return (
    <div className={frameClass} ref={frameRef}>
      {near && info.type === "file" && (
        <video
          key={load.attempt}
          src={info.fileUrl}
          title={title}
          controls
          playsInline
          preload="metadata"
          onLoadedData={load.markReady}
          onError={load.markStuck}
        />
      )}

      {usePoster && (
        <>
          <Poster id={info.posterId} title={title} onPlay={() => setOpen(true)} />
          {open && (
            <YouTubeLightbox
              id={info.posterId}
              title={title}
              portrait={portrait}
              onClose={() => setOpen(false)}
            />
          )}
        </>
      )}

      {mountPlayer && info.type === "embed" && (
        <iframe
          key={load.attempt}
          src={info.embedUrl}
          title={title}
          loading="lazy"
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={load.markReady}
        />
      )}

      {mountPlayer && !load.ready && <Loader slow={load.slow} onRetry={load.retry} />}
    </div>
  );
}

function WeddingCard({ video, portrait }) {
  return (
    <article className="wd-card" aria-label={video.title || "Wedding video"}>
      <WeddingMedia video={video} portrait={portrait} />
    </article>
  );
}

export default function WeddingVideos() {
  const filmsState = useVideoCollection(LANDSCAPE_COLLECTION);
  const shortsState = useVideoCollection(PORTRAIT_COLLECTION);

  const films = filmsState.items;
  const shorts = shortsState.items;
  const errors = [filmsState.error, shortsState.error].filter(Boolean);
  const loading = filmsState.loading || shortsState.loading;

  // Keep the section hidden when no published videos exist. Show a useful
  // diagnostic only when Firestore reports an actual read/configuration error.
  if (!loading && films.length === 0 && shorts.length === 0 && errors.length === 0) {
    return null;
  }

  return (
    <section className="wd" id="weddings" aria-labelledby="weddingsTitle">
      <div className="wd-wrap">
        <div className="wd-head">
          <h2 id="weddingsTitle">Wedding video edits</h2>
          <p className="wd-sub">Highlights and films from the weddings I've edited.</p>
        </div>

        {errors.length > 0 && (
          <p className="wd-load-error" role="status">
            Wedding videos could not be loaded. Please check the Firestore rules and browser console.
          </p>
        )}

        {loading && films.length === 0 && shorts.length === 0 && (
          <p className="wd-sub" role="status">Loading wedding videos…</p>
        )}

        {films.length > 0 && (
          <div className="wd-block">
            <div className="wd-grid wd-grid--land">
              {films.map((video) => (
                <WeddingCard key={video.id} video={video} portrait={false} />
              ))}
            </div>
          </div>
        )}

        {shorts.length > 0 && (
          <div className="wd-block">
            <h3 className="wd-block-title">Short wedding videos</h3>
            <div className="wd-grid wd-grid--port">
              {shorts.map((video) => (
                <WeddingCard key={video.id} video={video} portrait />
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
