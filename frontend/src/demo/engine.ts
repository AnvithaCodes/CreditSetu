import type { Beat, DemoStep } from "./script";

/* Pure state of the 90-second demo: which step, how far into it, paused, notes shown. The
 * component advances `elapsed` while the step's page is ready, the tour is not paused and the
 * tab is visible; beats fire as `elapsed` passes their `at`. */

export interface TourState {
  running: boolean;
  index: number;
  /** ms into the current step. */
  elapsed: number;
  paused: boolean;
  notes: boolean;
  /** The close step has played to its end. */
  done: boolean;
}

export const IDLE: TourState = { running: false, index: 0, elapsed: 0, paused: false, notes: false, done: false };

export type TourEvent =
  | { type: "start" }
  | { type: "tick"; dt: number }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "toggle-pause" }
  | { type: "skip" }
  | { type: "back" }
  | { type: "restart" }
  | { type: "toggle-notes" }
  | { type: "exit" };

export function reduce(state: TourState, event: TourEvent, script: DemoStep[]): TourState {
  switch (event.type) {
    case "start":
    case "restart":
      return { ...IDLE, running: true, notes: state.notes };
    case "exit":
      return IDLE;
    case "pause":
      return { ...state, paused: true };
    case "resume":
      return { ...state, paused: false };
    case "toggle-pause":
      return state.done ? state : { ...state, paused: !state.paused };
    case "toggle-notes":
      return { ...state, notes: !state.notes };
    case "skip":
      return next(state, script);
    case "back":
      return { ...state, index: Math.max(0, state.index - 1), elapsed: 0, done: false };
    case "tick": {
      if (!state.running || state.paused || state.done) return state;
      const duration = script[state.index].duration;
      // A tick stops at the end of the step and the next one moves on, so the step's last
      // beats always fire: a long tick (a slow device, 6x speed) used to jump straight to the
      // next step and skip them.
      if (state.elapsed >= duration) return next(state, script);
      return { ...state, elapsed: Math.min(state.elapsed + event.dt, duration) };
    }
  }
}

function next(state: TourState, script: DemoStep[]): TourState {
  if (state.index >= script.length - 1) return { ...state, elapsed: script[script.length - 1].duration, done: true };
  return { ...state, index: state.index + 1, elapsed: 0, done: false };
}

/** Beats whose time falls in (from, to]; a beat at 0 fires when the step starts (from < 0). */
export function beatsDue(step: DemoStep, from: number, to: number): Beat[] {
  return step.beats.filter((b) => b.at > from && b.at <= to);
}

/** The caption on screen at `elapsed`: the latest beat caption so far, else the step's. */
export function captionAt(step: DemoStep, elapsed: number): string {
  let caption = step.caption;
  for (const b of step.beats) if (b.caption && b.at <= elapsed) caption = b.caption;
  return caption;
}

/** The spotlight target at `elapsed`: the latest beat that named one. */
export function spotlightAt(step: DemoStep, elapsed: number): string | null {
  let target: string | null = null;
  for (const b of step.beats) if (b.at <= elapsed && b.spotlight !== undefined) target = b.spotlight ?? null;
  return target;
}

/** Whole-demo progress, 0..1. */
export function progress(state: TourState, script: DemoStep[]): number {
  const total = script.reduce((s, x) => s + x.duration, 0);
  const before = script.slice(0, state.index).reduce((s, x) => s + x.duration, 0);
  return Math.min(1, (before + state.elapsed) / total);
}
