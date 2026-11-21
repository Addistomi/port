/**
 * Video link helpers. Pure functions only: no React, no network.
 * Accepts a plain URL or a pasted embed code and works out how to show it.
 */

const IFRAME_SRC = /<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/i;
const EMBED_LINK = /\b(?:cite|data-instgrm-permalink)\s*=\s*["']([^"']+)["']/i;
const TIKTOK_ID = /\bdata-video-id\s*=\s*["'](\d+)["']/i;
const FIRST_HREF = /\bhref\s*=\s*["'](https?:[^"']+)["']/i;
const VIDEO_FILE = /\.(mp4|webm|mov|m4v|ogv)$/i;

/* ==========================================================================
   Reading a link
   ========================================================================== */

/**
 * Returns the URL from a plain link or a pasted embed code:
 * an <iframe>, a TikTok <blockquote>, or an Instagram <blockquote>.
 */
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
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/* ==========================================================================
   Player addresses
   ========================================================================== */

/**
 * YouTube address that its player can be controlled through
 * (play, pause, seek): enablejsapi is on, and YouTube's own bar is off
 * because the reels draw their own.
 */
function youtubeEmbed(id) {
  const params = new URLSearchParams({
    playsinline: "1",
    rel: "0",
    modestbranding: "1",
    iv_load_policy: "3",
    controls: "0",
    disablekb: "1",
    fs: "0",
    enablejsapi: "1",
    loop: "1",
    playlist: id, // needed for loop; also means no "more videos" end screen
  });
  if (typeof window !== "undefined") params.set("origin", window.location.origin);
  return `https://www.youtube.com/embed/${encodeURIComponent(id)}?${params}`;
}

/** Adds autoplay (used when a player is created at the moment of the tap). */
export function withAutoplay(href) {
  try {
    const url = new URL(href);
    if (url.hostname.endsWith("youtube.com")) url.searchParams.set("autoplay", "1");
    return url.href;
  } catch {
    return href;
  }
}

/**
 * One entry per supported site.
 *   embed  -> player URL, or a falsy value when the link is not a video
 *   poster -> optional cover image that needs no network lookup
 */
const PROVIDERS = [
  {
    id: "tiktok",
    name: "TikTok",
    match: (host) => host.endsWith("tiktok.com"),
    embed: ({ path }) => {
      const id = path.match(/\/video\/(\d+)/)?.[1];
      return id && `https://www.tiktok.com/embed/v2/${id}`;
    },
  },
  {
    id: "youtube",
    name: "YouTube",
    match: (host) => host === "youtu.be" || host.endsWith("youtube.com"),
    embed: ({ url, host, path }) => {
      const id =
        host === "youtu.be"
          ? path.split("/")[1]
          : path === "/watch"
            ? url.searchParams.get("v")
            : path.match(/^\/(?:shorts|embed|live|v)\/([\w-]{6,})/)?.[1];
      return id && youtubeEmbed(id);
    },
    poster: (embedUrl) => {
      const id = new URL(embedUrl).pathname.split("/").pop();
      return `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;
    },
  },
  {
    id: "instagram",
    name: "Instagram",
    match: (host) => host.endsWith("instagram.com"),
    embed: ({ path }) => {
      const match = path.match(/\/(reel|reels|p|tv)\/([\w-]+)/);
      if (!match) return null;
      const kind = match[1] === "reels" ? "reel" : match[1];
      return `https://www.instagram.com/${kind}/${match[2]}/embed`;
    },
  },
  {
    id: "facebook",
    name: "Facebook",
    match: (host) => host.endsWith("facebook.com") || host === "fb.watch",
    embed: ({ url }) =>
      `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url.href)}&show_text=false`,
  },
  {
    id: "drive",
    name: "Google Drive",
    match: (host) => host === "drive.google.com" || host === "docs.google.com",
    embed: ({ url, path }) => {
      const id = path.match(/\/file\/d\/([^/]+)/)?.[1] || url.searchParams.get("id");
      return id && `https://drive.google.com/file/d/${encodeURIComponent(id)}/preview`;
    },
  },
];

/**
 * Works out how to show a link:
 *   { type: "embed", provider, name, embedUrl, poster? } -> <iframe>
 *   { type: "file",  name, fileUrl }                     -> <video>
 *   { type: "link",  name }                              -> plain link (not embeddable)
 *   null                                                 -> not a valid URL
 */
export function getVideoInfo(value = "") {
  const url = parseUrl(value);
  if (!url) return null;

  const host = url.hostname.replace(/^(www\.|m\.)/i, "").toLowerCase();
  const isYouTube = host === "youtu.be" || host.endsWith("youtube.com");

  // A pasted <iframe> from any site other than YouTube already holds the
  // exact player URL. (YouTube is rebuilt below so it can be controlled.)
  if (IFRAME_SRC.test(String(value)) && !isYouTube) {
    return { type: "embed", provider: "other", name: "Embedded video", embedUrl: url.href };
  }

  const context = { url, host, path: url.pathname };

  for (const provider of PROVIDERS) {
    if (!provider.match(host)) continue;
    const embedUrl = provider.embed(context);
    if (embedUrl) {
      return {
        type: "embed",
        provider: provider.id,
        name: provider.name,
        embedUrl,
        poster: provider.poster?.(embedUrl),
      };
    }
  }

  if (VIDEO_FILE.test(url.pathname)) {
    return { type: "file", name: "Video file", fileUrl: url.href };
  }

  return { type: "link", name: host };
}
