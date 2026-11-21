import { useCallback, useEffect, useState } from "react";

export const SLOW_AFTER_MS = 5000; // then a "Reload / Open" pill appears

/* ==========================================================================
   Connection and network helpers
   ========================================================================== */

/**
 * "fast" | "medium" | "slow", from the browser's connection report
 * (Chrome, Edge, Android). Safari does not report it and counts as fast.
 */
export function connectionLevel() {
  if (typeof navigator === "undefined") return "fast";
  const connection = navigator.connection;
  if (!connection) return "fast";
  if (connection.saveData === true || /(^|-)2g$/.test(connection.effectiveType)) return "slow";
  if (connection.effectiveType === "3g") return "medium";
  return "fast";
}

// Other servers a player talks to straight away, warmed up together.
const EXTRA_ORIGINS = {
  "https://www.youtube.com": ["https://i.ytimg.com", "https://www.google.com"],
};

const warmedOrigins = new Set();

/** Opens connections to a player before the viewer taps play. */
export function warmUp(href) {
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

/* ==========================================================================
   Hooks
   ========================================================================== */

/**
 * True while the element is close to the visible part of the scrolling row.
 * The row is the observer root, because rootMargin does not reach past a
 * scroll container when the root is the page.
 *   sticky: true  -> turns on once and stays on (images, warm-up)
 *   sticky: false -> follows the element in and out of view (preloading)
 */
export function useNearScreen(ref, rootRef, { margin = "0px 400px", sticky = true } = {}) {
  const [near, setNear] = useState(false);
  const done = sticky && near;

  useEffect(() => {
    const element = ref.current;
    if (!element || done) return undefined;

    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return undefined;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        setNear(entry.isIntersecting);
        if (sticky && entry.isIntersecting) observer.disconnect();
      },
      { root: rootRef?.current ?? null, rootMargin: margin }
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, rootRef, margin, sticky, done]);

  return near;
}

/**
 * Tracks one player after the viewer taps play.
 *   ready   the iframe / video has loaded
 *   slow    it has not finished after `slowAfter` ms
 * Normally "finished" means loaded. Pass `started` (true/false) to wait for
 * something later instead, such as the video really playing.
 * The player is never hidden for good, because embeds often work without
 * ever firing a load event.
 */
export function usePlayerLoad(enabled, slowAfter = SLOW_AFTER_MS, started) {
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [slow, setSlow] = useState(false);

  const done = started ?? ready;

  useEffect(() => {
    setSlow(false);
    if (!enabled || done) return undefined;
    const timer = setTimeout(() => setSlow(true), slowAfter);
    return () => clearTimeout(timer);
  }, [enabled, done, attempt, slowAfter]);

  const markReady = useCallback(() => setReady(true), []);
  const markStuck = useCallback(() => setSlow(true), []);
  const reset = useCallback(() => setReady(false), []);

  const retry = useCallback(() => {
    setReady(false);
    setSlow(false);
    setAttempt((value) => value + 1);
  }, []);

  return { attempt, ready, slow, markReady, markStuck, reset, retry };
}

/** Arrow-button state for the scrolling row. */
export function useRowScroll(rowRef, itemCount) {
  const [edges, setEdges] = useState({ start: true, end: true });

  const measure = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    const start = row.scrollLeft <= 2;
    const end = row.scrollLeft + row.clientWidth >= row.scrollWidth - 2;
    setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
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
  }, [rowRef, measure, itemCount]);

  const scrollBy = useCallback(
    (direction) => {
      const row = rowRef.current;
      if (!row) return;
      const card = row.querySelector(".reel");
      const gap = parseFloat(getComputedStyle(row).columnGap) || 16;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      row.scrollBy({
        left: direction * ((card?.offsetWidth ?? 280) + gap),
        behavior: reduce ? "auto" : "smooth",
      });
    },
    [rowRef]
  );

  return { ...edges, scrollBy };
}
