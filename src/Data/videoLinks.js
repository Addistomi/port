/**
 * Video link helpers. Pure functions: no React, no network.
 * Accepts a plain URL or a pasted embed code and works out how to show it.
 *
 * getVideoInfo(value) returns one of:
 *   { type: "embed", name, embedUrl, poster?, aspect }  -> <iframe>
 *   { type: "file",  name, fileUrl, aspect }            -> <video>
 *   { type: "link",  name }                             -> plain link (cannot be embedded)
 *   null                                                -> not a valid URL
 */

const IFRAME_SRC = /<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i;
const EMBED_LINK = /\b(?:cite|data-instgrm-permalink)\s*=\s*["']([^"']+)["']/i;
const TIKTOK_ID = /\bdata-video-id\s*=\s*["'](\d+)["']/i;
const FIRST_HREF = /\bhref\s*=\s*["'](https?:[^"']+)["']/i;
const VIDEO_FILE = /\.(mp4|webm|mov|m4v|ogv)$/i;

export const VERTICAL = "9 / 16";
export const WIDE = "16 / 9";
export const VIMEO_PLAYER = /^https:\/\/player\.vimeo\.com\//;

/** The URL inside a plain link, an <iframe>, or a TikTok / Instagram <blockquote>. */
export function extractSource(value = "") {
  const input = String(value).trim();
  let found = input;

  if (input.startsWith("<")) {
    const tiktokId = input.match(TIKTOK_ID)?.[1];
    found =
      input.match(IFRAME_SRC)?.[1] ||
      input.match(EMBED_LINK)?.[1] ||
      (tiktokId && `https://www.tiktok.com/@_/video/${tiktokId}`) ||
      input.match(FIRST_HREF)?.[1] ||
      input;
  }

  return found.replace(/&amp;/g, "&").trim();
}

function parseUrl(value) {
  try {
    const url = new URL(extractSource(value));
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** Width and height attributes of a pasted <iframe>, as a CSS aspect-ratio. */
function snippetAspect(input) {
  const w = Number(input.match(/\bwidth\s*=\s*["']?(\d+)/i)?.[1]);
  const h = Number(input.match(/\bheight\s*=\s*["']?(\d+)/i)?.[1]);
  return w > 0 && h > 0 ? `${w} / ${h}` : null;
}

/** Hides the Vimeo title, author, avatar and badge, and avoids shared player ids. */
function cleanVimeo(href) {
  try {
    const url = new URL(href);
    if (url.hostname !== "player.vimeo.com") return href;
    ["title", "byline", "portrait", "badge"].forEach((k) => url.searchParams.set(k, "0"));
    url.searchParams.delete("player_id");
    url.searchParams.set("autopause", "1");
    url.searchParams.set("dnt", "1");
    return url.href;
  } catch {
    return href;
  }
}

/** Adds autoplay for players that honour it. Used after the viewer taps play. */
export function withAutoplay(href) {
  try {
    const url = new URL(href);
    if (url.hostname.endsWith("youtube.com") || url.hostname === "player.vimeo.com") {
      url.searchParams.set("autoplay", "1");
    }
    return url.href;
  } catch {
    return href;
  }
}

/**
 * The URL to load after the viewer taps play.
 *   level: "fast" | "medium" | "slow" (from the connection). Vimeo is asked for
 *          a lower quality on slower connections so it starts sooner.
 *   clean: true for a frame that has no room for YouTube's own bars. YouTube
 *          then hides its controls (tap the video to pause) and annotations.
 */
export function playerUrl(info, level = "fast", { clean = false } = {}) {
  try {
    const url = new URL(withAutoplay(info.embedUrl));
    if (url.hostname === "player.vimeo.com" && level !== "fast") {
      url.searchParams.set("quality", level === "slow" ? "360p" : "540p");
    }
    if (clean && url.hostname.endsWith("youtube.com")) {
      url.searchParams.set("controls", "0");
      url.searchParams.set("fs", "0");
      url.searchParams.set("disablekb", "1");
      url.searchParams.set("iv_load_policy", "3");
    }
    return url.href;
  } catch {
    return info.embedUrl;
  }
}

const POSTER_STEPS = ["maxresdefault", "sddefault", "hqdefault"];

/** The next smaller YouTube thumbnail, or null when there is none. */
export function nextPoster(url = "") {
  const step = POSTER_STEPS.findIndex((name) => url.includes(`/${name}.`));
  return step >= 0 && step < POSTER_STEPS.length - 1
    ? url.replace(POSTER_STEPS[step], POSTER_STEPS[step + 1])
    : null;
}

const youtubeId = ({ url, host, path }) =>
  host === "youtu.be"
    ? path.split("/")[1]
    : path === "/watch"
      ? url.searchParams.get("v")
      : path.match(/^\/(?:shorts|embed|live|v)\/([\w-]{6,})/)?.[1];

const PROVIDERS = [
  {
    name: "TikTok",
    match: (host) => host.endsWith("tiktok.com"),
    embed: ({ path }) => {
      const id = path.match(/\/video\/(\d+)/)?.[1];
      return id && `https://www.tiktok.com/embed/v2/${id}`;
    },
    aspect: () => VERTICAL,
  },
  {
    name: "YouTube",
    match: (host) => host === "youtu.be" || host.endsWith("youtube.com"),
    embed: (ctx) => {
      const id = youtubeId(ctx);
      return id && `https://www.youtube.com/embed/${encodeURIComponent(id)}?playsinline=1&rel=0&modestbranding=1`;
    },
    // Sharpest first. Not every video has the large sizes, so the player walks
    // down the list with nextPoster() until one loads.
    poster: (embedUrl) => `https://i.ytimg.com/vi/${new URL(embedUrl).pathname.split("/").pop()}/maxresdefault.jpg`,
    aspect: ({ path }) => (path.startsWith("/shorts/") ? VERTICAL : WIDE),
  },
  {
    name: "Instagram",
    match: (host) => host.endsWith("instagram.com"),
    embed: ({ path }) => {
      const m = path.match(/\/(reel|reels|p|tv)\/([\w-]+)/);
      return m && `https://www.instagram.com/${m[1] === "reels" ? "reel" : m[1]}/${m[2]}/embed`;
    },
    aspect: () => VERTICAL,
  },
  {
    name: "Vimeo",
    match: (host) => host.endsWith("vimeo.com"),
    embed: ({ url, host, path }) => {
      const id = path.match(/\/(?:video\/)?(\d+)/)?.[1];
      if (!id) return null;
      if (host === "player.vimeo.com" && path.startsWith("/video/")) return cleanVimeo(url.href);
      // Unlisted videos carry a hash: vimeo.com/123/abcdef or ?h=abcdef
      const hash = path.match(/\/\d+\/([a-f0-9]{8,})/i)?.[1] || url.searchParams.get("h");
      const out = new URL(`https://player.vimeo.com/video/${id}`);
      if (hash) out.searchParams.set("h", hash);
      return cleanVimeo(out.href);
    },
  },
  {
    name: "Facebook",
    match: (host) => host.endsWith("facebook.com") || host === "fb.watch",
    embed: ({ url }) =>
      `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url.href)}&show_text=false`,
  },
  {
    name: "Google Drive",
    match: (host) => host === "drive.google.com" || host === "docs.google.com",
    embed: ({ url, path }) => {
      const id = path.match(/\/file\/d\/([^/]+)/)?.[1] || url.searchParams.get("id");
      return id && `https://drive.google.com/file/d/${encodeURIComponent(id)}/preview`;
    },
  },
];

export function getVideoInfo(value = "") {
  const input = String(value);
  const url = parseUrl(input);
  if (!url) return null;

  const host = url.hostname.replace(/^(www\.|m\.)/i, "").toLowerCase();
  const ctx = { url, host, path: url.pathname };
  const provider = PROVIDERS.find((p) => p.match(host));

  // A pasted <iframe> already holds the exact player URL: trust it as it is.
  if (IFRAME_SRC.test(input)) {
    const embedUrl = cleanVimeo(url.href);
    return {
      type: "embed",
      name: provider?.name || "Embedded video",
      embedUrl,
      poster: provider?.poster?.(embedUrl),
      aspect: snippetAspect(input) || provider?.aspect?.(ctx) || WIDE,
    };
  }

  const embedUrl = provider?.embed(ctx);
  if (embedUrl) {
    return {
      type: "embed",
      name: provider.name,
      embedUrl,
      poster: provider.poster?.(embedUrl),
      aspect: provider.aspect?.(ctx) || WIDE,
    };
  }

  if (host.endsWith("dropbox.com") && VIDEO_FILE.test(url.pathname)) {
    const raw = new URL(url.href);
    raw.searchParams.delete("dl");
    raw.searchParams.set("raw", "1");
    return { type: "file", name: "Dropbox video", fileUrl: raw.href, aspect: WIDE };
  }

  if (VIDEO_FILE.test(url.pathname)) {
    return { type: "file", name: "Video file", fileUrl: url.href, aspect: WIDE };
  }

  return { type: "link", name: host };
}
