import {
  Component,
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db, configured } from "../firebase.js";
import { extractSource, getVideoInfo, nextPoster, playerUrl, VIMEO_PLAYER } from "../data/videoLinks.js";

/* ==========================================================================
   Settings
   ========================================================================== */

const COLLECTION = "tiktoks";
const CACHE_KEY = "reels:list:v4"; // last good list, shown instantly on repeat visits
const ATTEMPTS = 3;                // tries per load, with a growing pause
const FETCH_TIMEOUT_MS = 8000;     // Firestore can hang on a bad connection
const REFRESH_AFTER_MS = 5 * 60 * 1000; // refresh when the tab comes back after this long
// How long a tapped video may stay silent before "Reload / Open" appears
const SLOW_AFTER_MS = { fast: 6000, medium: 10000, slow: 16000 };

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rank = (video) => (Number.isFinite(video.order) ? video.order : Number.MAX_SAFE_INTEGER);

/* ==========================================================================
   Connection
   "fast" | "medium" | "slow" from the browser's connection report (Chrome,
   Edge, Android). Safari does not report one, so it counts as fast.
   ========================================================================== */

const NetContext = createContext({ online: true, level: "fast" });

const getConnection = () => (typeof navigator === "undefined" ? undefined : navigator.connection);

function readLevel() {
  const connection = getConnection();
  if (!connection) return "fast";
  if (connection.saveData === true || /(^|-)2g$/.test(connection.effectiveType)) return "slow";
  if (connection.effectiveType === "3g") return "medium";
  return "fast";
}

function useNetworkState() {
  const [state, setState] = useState(() => ({
    online: typeof navigator === "undefined" ? true : navigator.onLine,
    level: readLevel(),
  }));

  useEffect(() => {
    const update = () =>
      setState((prev) => {
        const next = { online: navigator.onLine, level: readLevel() };
        return next.online === prev.online && next.level === prev.level ? prev : next;
      });

    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    const connection = getConnection();
    connection?.addEventListener?.("change", update);

    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      connection?.removeEventListener?.("change", update);
    };
  }, []);

  return state;
}

/* ==========================================================================
   Data
   ========================================================================== */

function readCache() {
  try {
    const list = JSON.parse(localStorage.getItem(CACHE_KEY));
    return Array.isArray(list) ? list.filter((v) => v && v.id && v.source) : [];
  } catch {
    return [];
  }
}

function writeCache(list) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(list));
  } catch {
    /* storage full or blocked: ignore */
  }
}

const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(Object.assign(new Error("Timed out"), { code: "timeout" })), ms)
    ),
  ]);

/**
 * Published videos. The query filters on `published` on the server, so it
 * works with rules that only allow reading published documents. Sorting is
 * done here, so no composite index is needed and documents without an
 * `order` field are kept.
 */
async function fetchVideos() {
  let lastError;

  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    try {
      const snapshot = await withTimeout(
        getDocs(query(collection(db, COLLECTION), where("published", "==", true))),
        FETCH_TIMEOUT_MS
      );

      return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .map((v) => ({ ...v, source: String(v.url || v.embedCode || "").trim() }))
        .filter((v) => v.source)
        .sort((a, b) => rank(a) - rank(b))
        .map((v) => ({
          id: v.id,
          source: v.source,
          title: String(v.title || ""),
          description: String(v.description || ""),
          poster: typeof v.poster === "string" ? v.poster : "",
        }));
    } catch (error) {
      lastError = error;
      if (error?.code === "permission-denied") break; // retrying cannot fix rules
      if (attempt < ATTEMPTS - 1) await wait(600 * 2 ** attempt);
    }
  }

  throw lastError;
}

/**
 * Cached list first, then fresh data. Loads again when the connection comes
 * back and when the visitor returns to a tab that has been idle for a while.
 * status: "off" | "loading" | "ready" | "error"
 */
function useReels(online) {
  const canLoad = Boolean(configured && db);
  const [items, setItems] = useState(() => (canLoad ? readCache() : []));
  const [status, setStatus] = useState(() => (!canLoad ? "off" : items.length ? "ready" : "loading"));
  const [reloadKey, setReloadKey] = useState(0);
  const fetchedAt = useRef(0);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    if (!canLoad) {
      console.warn("Reels: Firebase is not configured. Check your .env file.");
      return undefined;
    }

    // Offline: keep whatever is cached and try again when the connection returns.
    if (!online) {
      setStatus((s) => (s === "ready" ? s : "error"));
      return undefined;
    }

    let alive = true;
    setStatus((s) => (s === "ready" ? s : "loading"));

    fetchVideos()
      .then((list) => {
        if (!alive) return;
        fetchedAt.current = Date.now();
        setItems(list);
        setStatus("ready");
        writeCache(list);
      })
      .catch((error) => {
        console.error("Reels: loading failed.", error?.code || "", error);
        if (alive) setStatus((s) => (s === "ready" ? s : "error"));
      });

    return () => {
      alive = false;
    };
  }, [canLoad, online, reloadKey]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - fetchedAt.current > REFRESH_AFTER_MS) {
        reload();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  return { items, status, reload };
}

/* ==========================================================================
   Network and layout helpers
   ========================================================================== */

const warmedOrigins = new Set();
const EXTRA_ORIGINS = {
  "https://www.youtube.com": ["https://i.ytimg.com"],
  "https://player.vimeo.com": ["https://f.vimeocdn.com", "https://i.vimeocdn.com"],
};

/** Opens the connection to a player before the viewer taps play. */
function warmUp(href) {
  try {
    const { origin } = new URL(href);
    [origin, ...(EXTRA_ORIGINS[origin] || [])].forEach((target) => {
      if (warmedOrigins.has(target)) return;
      warmedOrigins.add(target);
      const link = document.createElement("link");
      link.rel = "preconnect";
      link.href = target;
      link.crossOrigin = "";
      document.head.appendChild(link);
    });
  } catch {
    /* ignore */
  }
}

const vimeoPosters = new Map();

/** Vimeo cover through oEmbed. Cached; resolves to "" on any failure. */
function vimeoPoster(embedUrl) {
  if (!vimeoPosters.has(embedUrl)) {
    vimeoPosters.set(
      embedUrl,
      fetch(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(embedUrl)}&width=960`)
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => data?.thumbnail_url || "")
        .catch(() => "")
    );
  }
  return vimeoPosters.get(embedUrl);
}

/** True (and stays true) once the element is within `margin` of the scrolling row. */
function useNearScreen(ref, rootRef, margin = "0px 400px") {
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
      { root: rootRef?.current ?? null, rootMargin: margin }
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, rootRef, near, margin]);

  return near;
}

/**
 * Cover image: given, automatic (YouTube) or Vimeo's (looked up once, fast
 * connections only). YouTube starts with its sharpest thumbnail and steps down
 * if that size does not exist. Slow connections get a small one.
 */
function usePoster(info, given, near, level) {
  const [found, setFound] = useState("");
  const [step, setStep] = useState("");
  const [failed, setFailed] = useState(false);
  const embedUrl = info?.type === "embed" ? info.embedUrl : "";
  const lookup = !given && !info?.poster && near && level === "fast" && VIMEO_PLAYER.test(embedUrl);

  useEffect(() => {
    if (!lookup) return undefined;
    let alive = true;
    vimeoPoster(embedUrl).then((url) => alive && setFound(url));
    return () => {
      alive = false;
    };
  }, [lookup, embedUrl]);

  const raw = given || info?.poster || found;
  const base = level === "slow" ? raw.replace("maxresdefault", "mqdefault") : raw;

  useEffect(() => {
    setStep("");
    setFailed(false);
  }, [base]);

  const url = step || base;

  const fallBack = () => {
    const smaller = nextPoster(url);
    if (smaller) setStep(smaller);
    else setFailed(true);
  };

  return {
    url: failed ? "" : url,
    onError: fallBack,
    // YouTube answers a missing size with a tiny grey placeholder, not an error.
    onLoad: (event) => {
      if (event.currentTarget.naturalWidth <= 120) fallBack();
    },
  };
}

/** Arrow-button state for the scrolling row. */
function useRowScroll(rowRef, count) {
  const [edge, setEdge] = useState({ start: true, end: true });

  const measure = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    const start = row.scrollLeft <= 2;
    const end = row.scrollLeft + row.clientWidth >= row.scrollWidth - 2;
    setEdge((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, [rowRef]);

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return undefined;
    measure();
    row.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      row.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [rowRef, measure, count]);

  const scrollBy = useCallback(
    (direction) => {
      const row = rowRef.current;
      if (!row) return;
      const card = row.querySelector(".reel");
      const gap = parseFloat(getComputedStyle(row).columnGap) || 16;
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      row.scrollBy({
        left: direction * ((card?.offsetWidth ?? 280) + gap),
        behavior: calm ? "auto" : "smooth",
      });
    },
    [rowRef]
  );

  return { ...edge, scrollBy };
}

/* ==========================================================================
   Components
   ========================================================================== */

/** A broken card or section hides itself instead of taking the page down. */
class Boundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    console.error("Reels: a component crashed and was hidden.", error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * One video. Shows a light cover; builds the real <iframe> or <video> only
 * when the viewer taps play. `active` is controlled by the section so only
 * one video plays at a time.
 */
function ReelPlayer({ source, title, poster, rootRef, active, onPlay }) {
  const { online, level } = useContext(NetContext);
  const info = useMemo(() => getVideoInfo(source), [source]);
  const href = useMemo(() => extractSource(source), [source]);

  const frameRef = useRef(null);
  const videoRef = useRef(null);
  const levelRef = useRef(level); // frozen while playing, so the player is not reloaded mid-video
  const wasOnline = useRef(online);
  const near = useNearScreen(frameRef, rootRef);

  const [load, setLoad] = useState({ ready: false, slow: false, attempt: 0 });
  const markReady = useCallback(() => setLoad((s) => ({ ...s, ready: true, slow: false })), []);
  const markStuck = useCallback(() => setLoad((s) => ({ ...s, slow: true })), []);
  const retry = useCallback(() => setLoad((s) => ({ ready: false, slow: false, attempt: s.attempt + 1 })), []);

  const cover = usePoster(info, poster, near, level);
  const target = info?.embedUrl || info?.fileUrl;
  const isFile = info?.type === "file";

  useEffect(() => {
    if (!active) levelRef.current = level;
  }, [active, level]);

  const src = useMemo(
    () => (info?.type === "embed" ? playerUrl(info, levelRef.current, { clean: true }) : ""),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [info, active]
  );

  // Open the connection early, unless the visitor is saving data.
  useEffect(() => {
    if (near && target && level !== "slow") warmUp(target);
  }, [near, target, level]);

  // The cover returns when another video starts.
  useEffect(() => {
    if (!active) setLoad((s) => (s.ready || s.slow ? { ...s, ready: false, slow: false } : s));
  }, [active]);

  // No "loaded" signal for a while: offer Reload / Open.
  useEffect(() => {
    if (!active || !online || load.ready) return undefined;
    const timer = setTimeout(markStuck, SLOW_AFTER_MS[level] || SLOW_AFTER_MS.fast);
    return () => clearTimeout(timer);
  }, [active, online, load.ready, load.attempt, level, markStuck]);

  // The connection came back while this video was waiting: try again by itself.
  useEffect(() => {
    if (online && !wasOnline.current && active && !load.ready) retry();
    wasOnline.current = online;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  const start = useCallback(() => {
    onPlay?.();
    // Inside the tap, so the browser allows sound.
    videoRef.current?.play?.().catch(() => {});
  }, [onPlay]);

  if (!info) {
    return (
      <div className="reel-frame reel-note">
        <p>Video unavailable</p>
      </div>
    );
  }

  if (info.type === "link") {
    return (
      <div className="reel-frame reel-note">
        <a href={href} target="_blank" rel="noopener noreferrer">
          Watch on {info.name}
        </a>
      </div>
    );
  }

  const showCover = !active || !online || !load.ready;
  const fileSrc = isFile
    ? level === "slow" || info.fileUrl.includes("#")
      ? info.fileUrl
      : `${info.fileUrl}#t=0.1` // first frame as the cover
    : "";

  return (
    <div className={`reel-frame${isFile ? " is-file" : ""}${info.name === "YouTube" ? " is-youtube" : ""}`} ref={frameRef}>
      {isFile && (
        <video
          key={load.attempt}
          ref={videoRef}
          src={fileSrc}
          title={title}
          controls={active}
          playsInline
          preload={level === "slow" ? "none" : "metadata"}
          onLoadedData={markReady}
          onError={markStuck}
        />
      )}

      {!isFile && active && online && (
        <iframe
          key={load.attempt}
          src={src}
          title={title}
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={markReady}
        />
      )}

      {showCover && (
        <div className={`reel-cover${active ? " is-busy" : ""}`}>
          {!isFile && !active && near && cover.url && (
            <img className="reel-poster" src={cover.url} alt="" decoding="async" draggable="false" onLoad={cover.onLoad} onError={cover.onError} />
          )}

          {!active ? (
            <button
              type="button"
              className="reel-play"
              aria-label={`Play ${title}`}
              onClick={start}
              onPointerEnter={() => target && level !== "slow" && warmUp(target)}
            >
              <span className="reel-icon" aria-hidden="true" />
            </button>
          ) : !online ? (
            <div className="reel-status" role="status">
              <p>No internet connection</p>
              <small>This video continues when you are back online.</small>
            </div>
          ) : load.slow ? (
            <div className="reel-status" role="status">
              <div className="reel-actions">
                <button type="button" onClick={retry}>Reload</button>
                <a href={href} target="_blank" rel="noopener noreferrer">Open</a>
              </div>
            </div>
          ) : (
            <span className="reel-spinner" role="status" aria-label="Loading video" />
          )}
        </div>
      )}
    </div>
  );
}

const ReelCard = memo(function ReelCard({ video, rootRef, playing, onPlay }) {
  const play = useCallback(() => onPlay(video.id), [onPlay, video.id]);

  return (
    <article className="reel">
      <ReelPlayer
        source={video.source}
        title={video.title || "Video"}
        poster={video.poster}
        rootRef={rootRef}
        active={playing}
        onPlay={play}
      />
    </article>
  );
});

/* ==========================================================================
   Section
   ========================================================================== */

function Reels() {
  const net = useNetworkState();
  const { items, status, reload } = useReels(net.online);
  const [playingId, setPlayingId] = useState(null); // one video at a time
  const rowRef = useRef(null);
  const row = useRowScroll(rowRef, items.length);

  const hasItems = items.length > 0;
  if (status === "off" || (status === "ready" && !hasItems)) return null;

  const showError = status === "error" && !hasItems;
  const showSkeleton = status === "loading" && !hasItems;

  return (
    <NetContext.Provider value={net}>
      <section className="reels" id="reels" aria-labelledby="reelsTitle" aria-busy={status === "loading"}>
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
            <p>{net.online ? "The videos could not be loaded." : "No internet connection. They will load when you are back online."}</p>
            {net.online && <button type="button" onClick={reload}>Try again</button>}
          </div>
        ) : (
          <div className="reels-row" ref={rowRef}>
            {showSkeleton &&
              [0, 1, 2].map((i) => (
                <div className="reel reel-skeleton" key={i} aria-hidden="true">
                  <span className="reel-spinner" />
                </div>
              ))}

            {items.map((video) => (
              <Boundary key={video.id}>
                <ReelCard video={video} rootRef={rowRef} playing={playingId === video.id} onPlay={setPlayingId} />
              </Boundary>
            ))}
          </div>
        )}
      </section>
    </NetContext.Provider>
  );
}

export default function TikTokReels() {
  return (
    <Boundary>
      <Reels />
    </Boundary>
  );
}
