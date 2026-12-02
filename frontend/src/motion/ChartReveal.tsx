import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ease } from "./presets";
import { MOTION } from "./tokens";
import { useReducedMotionSafe } from "./preferences";

export const CHART_SETTLED = "cs:chart-settled";

export interface ChartRevealProps {
  children: ReactNode;
  /** Background the curtain must match (the card the chart sits on). */
  surface?: string;
  className?: string;
  /** Change to replay the draw-in. */
  replayKey?: unknown;
}

/**
 * Chart draw-in without animating chart geometry: a surface-coloured curtain over the plot
 * slides away (transform: scaleX, origin right) in --motion-chart (700ms, budget 800ms), so
 * the chart appears left to right. Works the same for Recharts (whose own animation tweens
 * SVG paths, so it stays off) and hand-drawn SVG.
 *
 * The curtain is driven imperatively (framer-motion `animate()`), and "settled" follows that
 * animation's promise. A declarative <m.div> + onAnimationComplete was skipped -- and never
 * settled -- when the chart mounted in a page's first render, because PageTransition's
 * AnimatePresence initial={false} turns first-render animations off for all descendants.
 *
 * When the reveal ends the wrapper gets data-chart-settled="true" and dispatches a bubbling
 * "cs:chart-settled" event -- tests and screenshots wait for it. Reduced motion: no curtain,
 * settled immediately.
 */
export function ChartReveal({ children, surface = "var(--surface)", className, replayKey }: ChartRevealProps) {
  const reduced = useReducedMotionSafe();
  const wrap = useRef<HTMLDivElement>(null);
  const curtain = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState(reduced);

  const settle = useCallback(() => {
    setSettled(true);
    wrap.current?.dispatchEvent(new CustomEvent(CHART_SETTLED, { bubbles: true }));
  }, []);

  useEffect(() => {
    if (reduced) {
      settle();
      return;
    }
    setSettled(false);
  }, [reduced, replayKey, settle]);

  useEffect(() => {
    const el = curtain.current;
    if (reduced || settled || !el) return;
    let live = true;
    let controls: { stop: () => void } | undefined;
    // The animation engine is a separate chunk (framer-motion/dom). If it cannot load, the chart
    // settles at once: a curtain must never stay over the data.
    void import("framer-motion/dom").then(({ animate }) => {
      if (!live) return;
      const running = animate(el, { scaleX: [1, 0] }, { duration: MOTION.chart / 1000, ease: ease.inOut });
      controls = running;
      void running.then(() => {
        if (live) settle();
      });
    }).catch(() => {
      if (live) settle();
    });
    return () => {
      live = false;
      controls?.stop();
    };
  }, [reduced, settled, replayKey, settle]);

  return (
    <div
      ref={wrap}
      className={["cs-chart-reveal", className].filter(Boolean).join(" ")}
      data-chart-settled={settled ? "true" : "false"}
    >
      {children}
      {!reduced && !settled ? (
        <div
          ref={curtain}
          className="cs-chart-reveal__curtain"
          aria-hidden="true"
          style={{ background: surface, transformOrigin: "right center" }}
        />
      ) : null}
    </div>
  );
}
