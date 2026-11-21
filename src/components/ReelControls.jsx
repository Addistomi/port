import { useRef, useState } from "react";

const KEY_STEP = 5; // seconds per arrow key press

function formatTime(seconds = 0) {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const rest = String(total % 60).padStart(2, "0");
  return `${minutes}:${rest}`;
}

/** Draggable progress bar. Drag, click or use the arrow keys to move through the video. */
function SeekBar({ current, duration, disabled, onSeek }) {
  const trackRef = useRef(null);
  const [dragValue, setDragValue] = useState(null);

  const shown = dragValue ?? current;
  const percent = duration ? Math.min(100, Math.max(0, (shown / duration) * 100)) : 0;

  const valueAt = (clientX) => {
    const rect = trackRef.current.getBoundingClientRect();
    const ratio = rect.width ? (clientX - rect.left) / rect.width : 0;
    return Math.min(1, Math.max(0, ratio)) * duration;
  };

  const handlePointerDown = (event) => {
    if (disabled || !duration) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragValue(valueAt(event.clientX));
  };

  const handlePointerMove = (event) => {
    if (dragValue !== null) setDragValue(valueAt(event.clientX));
  };

  const handlePointerUp = (event) => {
    if (dragValue === null) return;
    onSeek(valueAt(event.clientX));
    setDragValue(null);
  };

  const handleKeyDown = (event) => {
    const targets = {
      ArrowRight: current + KEY_STEP,
      ArrowUp: current + KEY_STEP,
      ArrowLeft: current - KEY_STEP,
      ArrowDown: current - KEY_STEP,
      Home: 0,
      End: duration,
    };
    if (!(event.key in targets) || !duration) return;
    event.preventDefault();
    onSeek(Math.min(duration, Math.max(0, targets[event.key])));
  };

  return (
    <div
      ref={trackRef}
      className="reel-seek"
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(shown)}
      aria-valuetext={formatTime(shown)}
      aria-disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => setDragValue(null)}
      onKeyDown={handleKeyDown}
    >
      <span className="reel-seek-fill" style={{ width: `${percent}%` }} />
      <span className="reel-seek-thumb" style={{ left: `${percent}%` }} />
    </div>
  );
}

/** Play / pause button, draggable progress bar and time. */
export default function ReelControls({ controls }) {
  const { ready, playing, current, duration, toggle, seek } = controls;

  return (
    <div className="reel-controls">
      <button
        type="button"
        className="reel-toggle"
        onClick={toggle}
        disabled={!ready}
        aria-label={playing ? "Pause" : "Play"}
      >
        <span className={`reel-toggle-icon${playing ? " is-pause" : ""}`} aria-hidden="true" />
      </button>

      <SeekBar current={current} duration={duration} disabled={!ready} onSeek={seek} />

      <span className="reel-time">
        {formatTime(current)} / {formatTime(duration)}
      </span>
    </div>
  );
}
