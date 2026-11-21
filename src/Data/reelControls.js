import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Both hooks return the same shape, so the controls bar does not care which
 * kind of player it is driving:
 *   { ready, playing, current, duration, toggle, seek }
 */

const IDLE = { playing: false, current: 0, duration: 0 };

const YOUTUBE_ORIGIN = "https://www.youtube.com";
const YT_PLAYING = 1;
const YT_BUFFERING = 3;

/**
 * Controls for a YouTube <iframe>. The player must have enablejsapi=1 in its
 * address (the link helper adds it). Talks to the player with postMessage, so
 * no extra script is loaded.
 *
 * Besides the shared shape it returns:
 *   start()  play with sound after the viewer taps the cover
 *   stop()   pause and go back to the first frame
 */
export function useYouTubeControls(iframeRef, enabled) {
  const [ready, setReady] = useState(false);
  const [state, setState] = useState(IDLE);
  const playingRef = useRef(false);
  playingRef.current = state.playing;

  const send = useCallback(
    (func, args = []) => {
      iframeRef.current?.contentWindow?.postMessage(
        JSON.stringify({ event: "command", func, args }),
        YOUTUBE_ORIGIN
      );
    },
    [iframeRef]
  );

  // Ask the player for updates and listen to its answers.
  useEffect(() => {
    const frame = iframeRef.current;
    if (!enabled || !frame) return undefined;

    let answered = false;
    let tries = 0;

    const onMessage = (event) => {
      if (event.source !== frame.contentWindow) return;

      let data;
      try {
        data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }

      const info = data?.info;
      if (!info) return;

      answered = true;
      setReady(true);
      setState((prev) => ({
        playing:
          info.playerState === undefined
            ? prev.playing
            : info.playerState === YT_PLAYING || info.playerState === YT_BUFFERING,
        current: info.currentTime ?? prev.current,
        duration: info.duration ?? prev.duration,
      }));
    };

    window.addEventListener("message", onMessage);

    // The player only starts reporting after this handshake, and it may not be
    // listening yet, so it is repeated until the first answer arrives.
    const handshake = () => {
      if (answered || tries >= 40) return;
      tries += 1;
      frame.contentWindow?.postMessage(
        JSON.stringify({ event: "listening", id: 1, channel: "widget" }),
        YOUTUBE_ORIGIN
      );
    };
    handshake();
    const timer = setInterval(handshake, 400);

    return () => {
      window.removeEventListener("message", onMessage);
      clearInterval(timer);
      setReady(false);
      setState(IDLE);
    };
  }, [iframeRef, enabled]);

  const start = useCallback(() => {
    send("unMute");
    send("seekTo", [0, true]);
    send("playVideo");
    // Some browsers refuse sound without a tap on the video itself:
    // if it has not started, play it muted instead.
    setTimeout(() => {
      if (!playingRef.current) {
        send("mute");
        send("playVideo");
      }
    }, 900);
  }, [send]);

  const stop = useCallback(() => {
    send("pauseVideo");
    send("seekTo", [0, true]);
  }, [send]);

  const toggle = useCallback(
    () => send(playingRef.current ? "pauseVideo" : "playVideo"),
    [send]
  );

  const seek = useCallback(
    (seconds) => {
      setState((prev) => ({ ...prev, current: seconds }));
      send("seekTo", [seconds, true]);
    },
    [send]
  );

  return { ready, ...state, start, stop, toggle, seek };
}

/** Controls for a direct video file (<video> element). */
export function useVideoControls(videoRef, enabled, resetKey = 0) {
  const [state, setState] = useState(IDLE);

  useEffect(() => {
    const video = videoRef.current;
    if (!enabled || !video) return undefined;

    const sync = () =>
      setState({
        playing: !video.paused && !video.ended,
        current: video.currentTime,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
      });

    const events = ["play", "pause", "ended", "timeupdate", "loadedmetadata", "durationchange"];
    events.forEach((name) => video.addEventListener(name, sync));
    sync();

    return () => events.forEach((name) => video.removeEventListener(name, sync));
  }, [videoRef, enabled, resetKey]);

  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }, [videoRef]);

  const seek = useCallback(
    (seconds) => {
      if (videoRef.current) videoRef.current.currentTime = seconds;
    },
    [videoRef]
  );

  return { ready: enabled, ...state, toggle, seek };
}
