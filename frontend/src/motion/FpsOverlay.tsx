import { useEffect, useRef, useState } from "react";
import { useTabVisible } from "./preferences";

/**
 * Dev-only frame-rate readout (bottom-left). Rendered only when import.meta.env.DEV and the
 * URL has ?fps=1 -- never in production builds (the import.meta.env.DEV branch is removed),
 * never in screenshots. Counts requestAnimationFrame callbacks per second and the worst
 * frame time; stops entirely while the tab is hidden.
 */
export function FpsOverlay() {
  const enabled =
    import.meta.env.DEV && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("fps") === "1";
  if (!enabled) return null;
  return <FpsMeter />;
}

function FpsMeter() {
  const visible = useTabVisible();
  const [stats, setStats] = useState({ fps: 0, worst: 0 });
  const frames = useRef<number[]>([]);

  useEffect(() => {
    if (!visible) return;
    let raf = 0;
    let last = performance.now();
    let windowStart = last;
    let worst = 0;
    const tick = (now: number) => {
      worst = Math.max(worst, now - last);
      last = now;
      frames.current.push(now);
      if (now - windowStart >= 1000) {
        setStats({ fps: frames.current.length, worst: Math.round(worst) });
        frames.current = [];
        windowStart = now;
        worst = 0;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [visible]);

  return (
    <div className="cs-fps" role="status" aria-label="Frames per second (development only)">
      {stats.fps} fps · worst {stats.worst} ms
    </div>
  );
}
