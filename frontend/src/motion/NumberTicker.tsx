import { useEffect, useRef } from "react";
import { EASE, MOTION } from "./tokens";
import { useReducedMotionSafe } from "./preferences";

export interface NumberTickerProps {
  /** The value from the API. Only this final value is ever exposed to assistive tech. */
  value: number;
  format?: (value: number) => string;
  className?: string;
  /** Tween length (<= the 400ms UI budget). */
  durationMs?: number;
}

/**
 * Tweens a displayed number from its previous value to `value` (first render shows the
 * value directly -- no count-up from zero). Updates one text node without re-rendering
 * React each frame and always ends on the exact API value (< 400ms). Instant under reduced
 * motion. Officer-facing counts only: applicants never see an exact probability tick.
 */
export function NumberTicker({ value, format = (v) => String(Math.round(v)), className, durationMs = MOTION.slow - 50 }: NumberTickerProps) {
  const reduced = useReducedMotionSafe();
  const node = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);
  // `format` is often an inline function (a new one every render): keep the latest in a ref
  // so a parent re-render never restarts the tween.
  const formatRef = useRef(format);
  formatRef.current = format;

  useEffect(() => {
    const el = node.current;
    if (!el) return;
    const from = shown.current;
    if (reduced || from === value) {
      shown.current = value;
      el.textContent = formatRef.current(value);
      return;
    }
    // The tween engine is a separate chunk (framer-motion/dom), fetched on the first change:
    // the first render already shows the exact value, so nothing waits for it.
    let stopped = false;
    let controls: { stop: () => void } | undefined;
    void import("framer-motion/dom").then(({ animate }) => {
      if (stopped) return;
      controls = animate(from, value, {
        duration: Math.min(durationMs, MOTION.slow - 1) / 1000,
        ease: [...EASE.out],
        onUpdate: (latest: number) => {
          shown.current = latest;
          el.textContent = formatRef.current(latest);
        },
        onComplete: () => {
          shown.current = value;
          el.textContent = formatRef.current(value);
        },
      });
    }).catch(() => {
      shown.current = value;                 // chunk failed (e.g. after a redeploy): show the value
      el.textContent = formatRef.current(value);
    });
    return () => {
      stopped = true;
      controls?.stop();
    };
  }, [value, reduced, durationMs]);

  return (
    <span ref={node} className={["cs-ticker", className].filter(Boolean).join(" ")}>
      {format(value)}
    </span>
  );
}
