import { useCallback, useEffect, useRef, useState } from "react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db, configured } from "../firebase.js";

const COLLECTION = "tiktoks";
const CACHE_KEY = "reels:list:v3"; // last good list, shown instantly on repeat visits
const FETCH_ATTEMPTS = 3;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rank = (video) => (Number.isFinite(video.order) ? video.order : Number.MAX_SAFE_INTEGER);

/* ---------- Cache ---------- */

function readCache() {
  try {
    const list = JSON.parse(localStorage.getItem(CACHE_KEY));
    return Array.isArray(list) ? list : [];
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

/* ---------- Firestore ---------- */

/**
 * Loads published videos, retrying with a growing pause.
 *
 * Filtering on `published` happens on the server, so this also works when the
 * security rules only allow reading published documents. Sorting happens here,
 * which needs no index and keeps documents that have no `order` field.
 */
async function fetchVideos() {
  let lastError;

  for (let attempt = 0; attempt < FETCH_ATTEMPTS; attempt += 1) {
    try {
      const snapshot = await getDocs(
        query(collection(db, COLLECTION), where("published", "==", true))
      );

      return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .filter((video) => video.url || video.embedCode)
        .sort((a, b) => rank(a) - rank(b))
        .map(({ id, url, embedCode, poster }) => ({ id, url, embedCode, poster }));
    } catch (error) {
      lastError = error;
      if (attempt < FETCH_ATTEMPTS - 1) await wait(700 * 2 ** attempt);
    }
  }

  throw lastError;
}

/* ---------- Hooks ---------- */

function useOnline() {
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine
  );

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  return online;
}

/**
 * The video list: cached copy first, then fresh data. Reloads by itself when
 * the connection comes back.
 * status: "off" | "loading" | "ready" | "error"
 */
export function useReels() {
  const canLoad = Boolean(configured && db);
  const online = useOnline();

  const [items, setItems] = useState(() => (canLoad ? readCache() : []));
  const [status, setStatus] = useState(() =>
    !canLoad ? "off" : items.length ? "ready" : "loading"
  );
  const [reloadKey, setReloadKey] = useState(0);
  const wasOffline = useRef(false);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    if (!canLoad) {
      console.warn("Reels: Firebase is not configured. Check your .env file.");
      return undefined;
    }

    let alive = true;
    setStatus((current) => (current === "ready" ? current : "loading"));

    fetchVideos()
      .then((videos) => {
        if (!alive) return;
        setItems(videos);
        setStatus("ready");
        writeCache(videos);
      })
      .catch((error) => {
        console.error("Reels: loading failed.", error?.code || "", error);
        if (alive) setStatus("error");
      });

    return () => { alive = false; };
  }, [canLoad, reloadKey]);

  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
    } else if (wasOffline.current) {
      wasOffline.current = false;
      reload();
    }
  }, [online, reload]);

  return { items, status, online, reload };
}
