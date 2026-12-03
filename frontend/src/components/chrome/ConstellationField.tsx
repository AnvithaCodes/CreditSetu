import { useEffect, useRef } from "react";
import { isMotionReduced } from "../../motion/preferences";

/** One node per this many CSS pixels of viewport, capped so large screens stay cheap. */
const AREA_PER_NODE = 22000;
const MAX_NODES = 70;
const LINK = 130;
/** Redraw at ~30 fps: the drift is slow, so a faster loop would only burn battery. */
const FRAME_MS = 33;

/**
 * The drifting constellation behind a surface: decoration only (aria-hidden), drawn in the
 * --star token. It stops while the tab is hidden and draws one still frame under reduced motion.
 */
export function ConstellationField({ className = "cs-constellation" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext?.("2d");
    if (!canvas || !context) return;
    const still = isMotionReduced();
    let width = 0;
    let height = 0;
    let colour = "";
    let nodes: Array<{ x: number; y: number; vx: number; vy: number; r: number }> = [];
    let frame = 0;
    let last = 0;

    const draw = () => {
      context.clearRect(0, 0, width, height);
      context.fillStyle = colour;
      context.strokeStyle = colour;
      for (let i = 0; i < nodes.length; i += 1) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j += 1) {
          const b = nodes[j];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d > LINK) continue;
          context.globalAlpha = (1 - d / LINK) * 0.35;
          context.beginPath();
          context.moveTo(a.x, a.y);
          context.lineTo(b.x, b.y);
          context.stroke();
        }
        context.globalAlpha = 0.7;
        context.beginPath();
        context.arc(a.x, a.y, a.r, 0, Math.PI * 2);
        context.fill();
      }
      context.globalAlpha = 1;
    };

    const resize = () => {
      const box = canvas.getBoundingClientRect();
      width = box.width;
      height = box.height;
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const count = Math.min(MAX_NODES, Math.round((width * height) / AREA_PER_NODE));
      // Seeded positions: the same sky every visit, and stable screenshots.
      let seed = 2026;
      const next = () => {
        seed = (seed * 48271) % 2147483647;
        return seed / 2147483647;
      };
      nodes = Array.from({ length: count }, () => ({
        x: next() * width,
        y: next() * height,
        vx: (next() - 0.5) * 0.22,
        vy: (next() - 0.5) * 0.22,
        r: 0.9 + next() * 1.7,
      }));
      colour = getComputedStyle(canvas).getPropertyValue("--star").trim();
      draw();
    };

    const step = (time: number) => {
      frame = requestAnimationFrame(step);
      if (time - last < FRAME_MS) return;
      last = time;
      for (const node of nodes) {
        node.x = (node.x + node.vx + width) % width;
        node.y = (node.y + node.vy + height) % height;
      }
      draw();
    };

    resize();
    window.addEventListener("resize", resize);
    // The theme lives on <html>; recolour when it flips.
    const observer = new MutationObserver(() => {
      colour = getComputedStyle(canvas).getPropertyValue("--star").trim();
      draw();
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    if (!still) frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
