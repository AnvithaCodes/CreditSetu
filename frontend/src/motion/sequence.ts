import { useEffect, useState } from "react";
import { BUDGET, MOTION } from "./tokens";
import { usePageVisible, useReducedMotion } from "./preferences";

export type SequencePhase = "idle" | "running" | "done";

/**
 * Stagger for a sequential draw-in of `count` items, each lasting `duration`,
 * so the whole sequence still ends inside `budget` (default: the UI budget).
 */
export function staggerFor(count: number, duration: number = MOTION.fast, budget: number = BUDGET.ui - 20) {
  if (count <= 1) return 0;
  return Math.max(0, Math.min(MOTION.stagger, Math.floor((budget - duration) / (count - 1))));
}

export function sequenceLength(count: number, duration: number = MOTION.fast) {
  return count <= 0 ? 0 : duration + staggerFor(count, duration) * (count - 1);
}

/**
 * Drives a one-shot sequential reveal keyed on `key` (re-runs when it changes).
 * - reduced motion: jumps straight to "done" (instant state change)
 * - hidden tab: waits in "idle" until the tab is visible, so nothing plays unseen
 * The caller marks the end with `finish()` (e.g. on the last animationend);
 * a timer at the sequence length plus a margin is the fallback.
 */
export function useSequence(key: string, count: number, duration: number = MOTION.fast) {
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const [state, setState] = useState<{ key: string; phase: SequencePhase }>({
    key,
    phase: reduced ? "done" : "idle",
  });

  const phase: SequencePhase = reduced ? "done" : state.key === key ? state.phase : "idle";

  useEffect(() => {
    if (reduced) return;
    if (phase === "idle" && visible) {
      setState({ key, phase: "running" });
      return;
    }
    if (phase !== "running") return;
    const id = window.setTimeout(
      () => setState({ key, phase: "done" }),
      sequenceLength(count, duration) + MOTION.fast,
    );
    return () => window.clearTimeout(id);
  }, [reduced, phase, visible, key, count, duration]);

  return {
    phase,
    reduced,
    stagger: staggerFor(count, duration),
    duration,
    finish: () => setState({ key, phase: "done" }),
  };
}
