// Works out what kind of video link you pasted.
// Videos stay on YouTube, Vimeo or any web address (free). Firebase only stores the link.

// Quiet player: no related videos, no annotations, minimal YouTube branding.
// (YouTube still draws its own title bar for a moment when a video starts.
//  It is part of their player and cannot be switched off from outside.)
const YT_QUIET = "rel=0&modestbranding=1&iv_load_policy=3&cc_load_policy=0&playsinline=1&fs=1&color=white";
// Vimeo can hide its title, author and portrait completely.
const VIMEO_QUIET = "title=0&byline=0&portrait=0&badge=0&dnt=1";
const FILE_RE = /^https:\/\/.+\.(mp4|webm|mov|m4v|ogv)(\?.*)?$/i;

function identify(url) {
  if (!url || !/^https:\/\//.test(url)) return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\./, "");

  let id = null;
  if (host === "youtu.be") {
    id = u.pathname.slice(1).split("/")[0];
  } else if (host === "youtube.com" || host === "m.youtube.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else {
      const m = u.pathname.match(/^\/(embed|shorts|live)\/([\w-]{6,})/);
      if (m) id = m[2];
    }
  }
  if (id && /^[\w-]{6,15}$/.test(id)) return { provider: "youtube", id };

  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const m = u.pathname.match(/(\d{6,})/);
    if (m) {
      const hash = u.pathname.match(/\/\d+\/([a-f0-9]+)/)?.[1] || u.searchParams.get("h");
      return { provider: "vimeo", id: m[1], hash };
    }
  }
  return null;
}

// For project films: starts when the visitor presses play, with sound.
export function parseVideo(url) {
  const v = identify(url);
  if (v?.provider === "youtube") {
    return {
      provider: "youtube",
      embed: `https://www.youtube-nocookie.com/embed/${v.id}?${YT_QUIET}&autoplay=1`,
      thumbs: [
        `https://i.ytimg.com/vi/${v.id}/maxresdefault.jpg`,
        `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`,
      ],
    };
  }
  if (v?.provider === "vimeo") {
    return {
      provider: "vimeo",
      embed: `https://player.vimeo.com/video/${v.id}?${VIMEO_QUIET}&autoplay=1${v.hash ? `&h=${v.hash}` : ""}`,
      thumbs: [], // Vimeo has no public thumbnail URL
    };
  }
  // A direct video file, for example https://example.com/film.mp4 (no branding at all)
  if (FILE_RE.test(url || "")) return { provider: "file", src: url, thumbs: [] };
  return null;
}

// For the hero showreel: starts by itself, muted, and loops.
export function parseReel(url) {
  const v = identify(url);
  if (v?.provider === "youtube") {
    return {
      provider: "youtube",
      embed: `https://www.youtube-nocookie.com/embed/${v.id}?${YT_QUIET}&autoplay=1&mute=1&loop=1&playlist=${v.id}`,
    };
  }
  if (v?.provider === "vimeo") {
    return {
      provider: "vimeo",
      embed: `https://player.vimeo.com/video/${v.id}?${VIMEO_QUIET}&autoplay=1&muted=1&loop=1&playsinline=1${v.hash ? `&h=${v.hash}` : ""}`,
    };
  }
  if (FILE_RE.test(url || "")) return { provider: "file", src: url };
  return null;
}