import { useMemo, useState } from "react";
import Media from "./Media.jsx";
import { parseVideo } from "../lib/video.js";

export default function WorkGrid({ projects = [], onOpen, loading = false }) {
  const [filter, setFilter] = useState("All");

  const types = useMemo(
    () => ["All", ...new Set(projects.map((p) => p.type).filter(Boolean))],
    [projects]
  );

  // If the chosen type no longer exists (a project was hidden or deleted), fall back to All
  const active = types.includes(filter) ? filter : "All";
  const shown = active === "All" ? projects : projects.filter((p) => p.type === active);

  // Moving the mouse across a thumbnail pans it and moves a small playhead
  const scrub = (e) => {
    if (e.pointerType !== "mouse") return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    e.currentTarget.style.setProperty("--x", x);
  };
  const unscrub = (e) => e.currentTarget.style.removeProperty("--x");

  return (
    <section id="work">
      <div className="wrap">
        <div className="head">
          <div>
            <h2>Selected work</h2>
            <p className="sub">
              Recent projects from the last two years. Open any one for the brief and what I did on it.
            </p>
          </div>
          {types.length > 2 && (
            <div className="chips" role="group" aria-label="Filter projects">
              {types.map((t) => (
                <button key={t} className="chip" aria-pressed={t === active} onClick={() => setFilter(t)}>
                  {t}
                </button>
              ))}
            </div>
          )}
        </div>

        {loading && projects.length === 0 ? (
          <div className="grid" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <div key={i}>
                <div className="th-skel-img" />
                <div className="th-skel-line" />
                <div className="th-skel-line short" />
              </div>
            ))}
          </div>
        ) : shown.length === 0 ? (
          <p className="th-msg">No projects to show yet. Check back soon.</p>
        ) : (
          <div className="grid">
            {shown.map((p) => (
              <button key={p.id} className="work" onClick={() => onOpen?.(p)}>
                <div className="thumb" onPointerMove={scrub} onPointerLeave={unscrub}>
                  <div className="media"><Media p={p} /></div>
                  {parseVideo(p.videoUrl) && (
                    <span className="play-chip" aria-hidden="true">
                      <svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" /></svg>
                    </span>
                  )}
                  {p.len && <span className="len">{p.len}</span>}
                  <span className="scrub"><i /></span>
                </div>
                <h3>{p.title}</h3>
                <p>{[p.type, p.role].filter(Boolean).join(" · ")}</p>
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}