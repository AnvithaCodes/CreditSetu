import { useEffect, useRef } from "react";
import { isMotionReduced } from "../../motion/preferences";

type IdleWindow = Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };

/**
 * The drifting constellation behind a surface: decoration only (aria-hidden), drawn in the
 * --star token. It stops while the tab is hidden and draws one still frame under reduced motion
 * and on phone-width screens.
 * The canvas renders at once; its drawing loop (./constellationSky) loads when the page is idle,
 * so it costs nothing on the first paint. `data-painted` marks the first frame (visual tests).
 */
export function ConstellationField({ className = "cs-constellation" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext?.("2d");
    if (!canvas || !context) return;
    // Phones get one still frame too: under the blurred top and tab bars every frame of drift
    // re-blurs them (a large share of the mobile main-thread time on /home), for a decoration.
    const still = isMotionReduced() || window.matchMedia?.("(max-width: 760px)").matches === true;
    let alive = true;
    let dispose = () => {};
    const load = () => {
      void import("./constellationSky").then(({ paintSky }) => {
        if (alive) dispose = paintSky(canvas, context, still);
      }, () => undefined);
    };
    // Reduced motion paints its one still frame straight away; otherwise wait for idle.
    const w = window as IdleWindow;
    let idle = 0;
    let timer = 0;
    if (still) load();
    else if (w.requestIdleCallback) idle = w.requestIdleCallback(load, { timeout: 4000 });
    else timer = window.setTimeout(load, 1500);
    return () => {
      alive = false;
      if (idle) w.cancelIdleCallback?.(idle);
      window.clearTimeout(timer);
      dispose();
    };
  }, []);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
