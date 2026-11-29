/**
 * Motion values mirrored from tokens.css (the only source of motion values) for code that
 * needs numbers: Framer Motion transitions, JS timers. motion.test.ts parses tokens.css and
 * fails if any value here drifts from it.
 */
export const MOTION = {
  fast: 150,
  base: 250,
  slow: 400,
  page: 220,
  shared: 360,
  stagger: 40,
  chart: 700,
  hero: 1200,
  shimmer: 1400,
  /** One slow drift cycle of the hero constellation (ambient; static under reduced motion). */
  drift: 24000,
  /** Cadence of a user-started replay (drift timeline, flag-rule replay): one step each. */
  step: 700,
} as const;

/** Every UI motion finishes in under 400ms; chart draw-in <= 800ms; hero <= 1.2s. */
export const BUDGET = {
  ui: 400,
  chart: 800,
  hero: 1200,
} as const;

/** Distances and scales (px / unitless), mirrored from --motion-rise / -lift / -press. */
export const DISTANCE = {
  rise: 8,
  lift: 2,
} as const;
export const PRESS_SCALE = 0.97;
/** --motion-scale-from: where scale-in entrances start. */
export const SCALE_FROM = 0.96;

/** Cubic-bezier control points of --ease, --ease-out, --ease-in-out. */
export const EASE = {
  standard: [0.2, 0.8, 0.2, 1],
  out: [0.16, 1, 0.3, 1],
  inOut: [0.65, 0, 0.35, 1],
} as const;

/** Springs of --spring-snappy-* and --spring-gentle-*. */
export const SPRING = {
  snappy: { stiffness: 520, damping: 34 },
  gentle: { stiffness: 260, damping: 30 },
} as const;
