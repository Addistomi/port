import { useCallback, useEffect, useRef, useState } from "react";
import Media from "./Media.jsx";
import { parseVideo } from "../lib/video.js";

/* ---------- YouTube IFrame API (loaded once) ---------- */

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

const fmtTime = (sec = 0) => {
  const t = Math.max(0, Math.floor(Number(sec) || 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

const getFullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;

function disableCaptions(player) {
  try {
    player.unloadModule("captions");
    player.unloadModule("cc");
  } catch {
    /* not loaded yet */
  }
}

/* ---------- YouTube with our own controls ---------- */

function YouTubeFilm({ id, title, poster }) {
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

  const poke = useCallback(() => {
    setShowUi(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setShowUi(false), 2800);
  }, []);

  const toggle = useCallback(() => {
    const p = playerRef.current;
    if (!p || typeof p.playVideo !== "function") return;

    const state = typeof p.getPlayerState === "function" ? p.getPlayerState() : -1;
    if (state === 1 || state === 3) {
      p.pauseVideo();
    } else {
      if (state === 0) p.seekTo(0, true);
      p.playVideo();

      // Some phones refuse to start with sound from a script: start muted instead.
      setTimeout(() => {
        const c = playerRef.current;
        if (!c || typeof c.getPlayerState !== "function") return;
        const st = c.getPlayerState();
        if (st !== 1 && st !== 3) {
          c.mute();
          setMuted(true);
          c.playVideo();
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

  /* create the player (the click on "Play film" counts as the user's tap) */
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

  /* never leave the viewer on an endless spinner */
  useEffect(() => {
    if (phase !== "loading") return undefined;
    const t = setTimeout(() => setPhase((p) => (p === "loading" ? "paused" : p)), 5000);
    return () => clearTimeout(t);
  }, [phase]);

  /* progress ticker */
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

  useEffect(() => {
    const onFs = () => setIsFull(Boolean(getFullscreenElement()));
    document.addEventListener("fullscreenchange", onFs);
    document.addEventListener("webkitfullscreenchange", onFs);
    poke();
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      document.removeEventListener("webkitfullscreenchange", onFs);
      clearTimeout(hideTimer.current);
    };
  }, [poke]);

  /* seek bar: drag forward or backward */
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

  const onKeyDown = (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "BUTTON") return;
    if (e.key === " " || e.key === "k") {
      e.preventDefault();
      toggle();
    } else if (e.key === "ArrowRight") skip(5);
    else if (e.key === "ArrowLeft") skip(-5);
  };

  const pct = duration ? Math.min(100, (time / duration) * 100) : 0;
  const cover = poster && /^https:\/\//.test(poster) ? poster : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

  return (
    <div
      className={`film is-${phase}${showUi ? " is-ui" : ""}${isFull ? " is-full" : ""}`}
      ref={rootRef}
      tabIndex={0}
      onMouseMove={poke}
      onTouchStart={poke}
      onKeyDown={onKeyDown}
      aria-label={`${title || "Film"} player`}
    >
      <div className="film-box" ref={hostRef} />

      {/* blocks YouTube's own hover UI; a tap only shows the time bar */}
      <button type="button" className="film-tap" onClick={poke} aria-label="Show video controls" />

      {/* hides YouTube's pause / end screens */}
      {phase !== "playing" && (
        <div className="film-cover" aria-hidden="true">
          <img src={cover} alt="" />
          {phase === "loading" && <span className="film-spin" />}
        </div>
      )}

      {failed && (
        <a
          className="film-fail"
          href={`https://www.youtube.com/watch?v=${id}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Could not load the player. Open film ↗
        </a>
      )}

      <div className="film-ctrl" onClick={(e) => e.stopPropagation()}>
        <input
          className="film-seek"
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
          style={{ "--pct": `${pct}%` }}
        />
        <div className="film-row">
          <button type="button" className="film-btn" onClick={toggle} aria-label={phase === "playing" ? "Pause" : "Play"}>
            {phase === "playing" ? (
              <svg viewBox="0 0 24 24" width="20" height="20"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" width="20" height="20"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>
            )}
          </button>
          <button type="button" className="film-btn film-btn--txt" onClick={() => skip(-10)} aria-label="Back 10 seconds">−10</button>
          <button type="button" className="film-btn film-btn--txt" onClick={() => skip(10)} aria-label="Forward 10 seconds">+10</button>
          <span className="film-time">{fmtTime(time)} / {fmtTime(duration)}</span>
          <span className="film-spacer" />
          <button type="button" className="film-btn" onClick={toggleMute} aria-label={muted ? "Unmute" : "Mute"}>
            {muted ? (
              <svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" /><path d="M16 9l5 6M21 9l-5 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" /><path d="M16 8.5a5 5 0 010 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" /></svg>
            )}
          </button>
          <button type="button" className="film-btn" onClick={toggleFullscreen} aria-label="Toggle full screen">
            <svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg>
          </button>
        </div>
      </div>
    </div>
  );
}


export default function ProjectDialog({ project, onClose }) {
  const ref = useRef(null);
  const [playing, setPlaying] = useState(false);

  // Open or close the native <dialog> when a project is picked
  useEffect(() => {
    const d = ref.current;
    if (project && !d.open) d.showModal();
    if (!project && d.open) d.close();
    setPlaying(false);
  }, [project]);

  const video = parseVideo(project?.videoUrl);
  // A link that cannot be played inside the page (for example a normal web page)
  const externalLink = !video && project?.videoUrl && /^https:\/\//.test(project.videoUrl);
  const title = project?.title || "this project";

  return (
    <dialog
      ref={ref}
      aria-labelledby="dTitle"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <button className="x" onClick={onClose} aria-label="Close project">×</button>
      {project && (
        <>
          <div className={"dlg-art" + (playing ? " is-playing" : "")}>
            {playing && video ? (
              video.provider === "youtube" ? (
                // Own player: no YouTube title / logo / suggestions, with a draggable time bar
                <YouTubeFilm
                  id={video.embed.match(/\/embed\/([\w-]+)/)?.[1]}
                  title={`${title} film`}
                  poster={project.thumbUrl}
                />
              ) : video.provider === "file" ? (
                <video src={video.src} controls autoPlay playsInline />
              ) : (
                <iframe
                  src={video.embed}
                  title={`${title} film`}
                  allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                  allowFullScreen
                />
              )
            ) : (
              <>
                <Media p={project} />
                {video && (
                  <button
                    className="play-badge"
                    onClick={() => setPlaying(true)}
                    aria-label={`Play ${title}`}
                    autoFocus
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>
                  </button>
                )}
              </>
            )}
          </div>

          <div className="dlg-body">
            <h3 id="dTitle">{project.title}</h3>
            <p>{project.blurb}</p>
            <dl>
              <div><dt>Type</dt><dd>{project.type}</dd></div>
              <div><dt>Length</dt><dd>{project.len}</dd></div>
              <div><dt>My role</dt><dd>{project.role}</dd></div>
              <div><dt>Tools</dt><dd>{project.tools}</dd></div>
            </dl>
            {externalLink && (
              <p className="dlg-link">
                <a className="btn ghost sm" href={project.videoUrl} target="_blank" rel="noreferrer noopener">
                  Open the link
                </a>
              </p>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}