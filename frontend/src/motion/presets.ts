import type { Transition, Variants } from "framer-motion";
import { BUDGET, DISTANCE, EASE, MOTION, PRESS_SCALE, SCALE_FROM, SPRING } from "./tokens";

/**
 * Every Framer Motion preset in the app. Values come from tokens.ts (mirrored from
 * tokens.css). Only transform and opacity are animated. Reduced motion is global:
 * preferences.ts sets MotionGlobalConfig.skipAnimations, which makes EVERY Framer animation
 * (opacity included, and elements already on screen) an instant change -- MotionConfig's
 * reducedMotion only covered transforms. Presets do not branch on it themselves.
 */

const s = (ms: number) => ms / 1000;

export const ease = {
  standard: EASE.standard as unknown as [number, number, number, number],
  out: EASE.out as unknown as [number, number, number, number],
  inOut: EASE.inOut as unknown as [number, number, number, number],
};

export const springs: Record<"snappy" | "gentle", Transition> = {
  snappy: { type: "spring", ...SPRING.snappy },
  gentle: { type: "spring", ...SPRING.gentle },
};

/** Content entrance: fade + 8px rise. */
export const fadeRise: Variants = {
  hidden: { opacity: 0, y: DISTANCE.rise },
  shown: { opacity: 1, y: 0, transition: { duration: s(MOTION.page), ease: ease.out } },
};

/** Plain crossfade (skeleton -> content). */
export const crossfade: Variants = {
  hidden: { opacity: 0 },
  shown: { opacity: 1, transition: { duration: s(MOTION.base), ease: ease.standard } },
  exit: { opacity: 0, transition: { duration: s(MOTION.fast), ease: ease.standard } },
};

/** Scale-in for small surfaces (popovers, chips). */
export const scaleIn: Variants = {
  hidden: { opacity: 0, scale: SCALE_FROM },
  shown: { opacity: 1, scale: 1, transition: { duration: s(MOTION.fast), ease: ease.out } },
};

/** Route change: 220ms fade + 8px rise in; a quicker fade out. */
export const page: Variants = {
  hidden: { opacity: 0, y: DISTANCE.rise },
  shown: { opacity: 1, y: 0, transition: { duration: s(MOTION.page), ease: ease.out } },
  exit: { opacity: 0, transition: { duration: s(MOTION.fast), ease: ease.standard } },
};

/** Toast: springs up from below. */
export const toast: Variants = {
  hidden: { opacity: 0, y: DISTANCE.rise * 2, scale: SCALE_FROM },
  shown: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      ...springs.snappy,
      opacity: { duration: s(MOTION.fast), ease: ease.out },
      scale: { duration: s(MOTION.fast), ease: ease.out },
    },
  },
  exit: { opacity: 0, y: DISTANCE.rise, transition: { duration: s(MOTION.fast) } },
};

/**
 * Shared-element transitions (the gauge between /home and /result): a tween, not the gentle
 * spring -- the spring took ~630ms to settle, and a hop between pages is UI motion (< 400ms).
 */
export const sharedLayout: Transition = { duration: s(MOTION.shared), ease: ease.out };

/** Press feedback for Framer-driven controls (CSS controls use --motion-press). */
export const press = { scale: PRESS_SCALE };

/** Stagger container: siblings start `stagger` apart, total kept inside the UI budget. */
export function staggerContainer(count: number): Variants {
  return {
    hidden: {},
    shown: { transition: { staggerChildren: staggerDelay(count) / 1000 } },
  };
}

/** Delay between siblings so the LAST one finishes inside the 400ms UI budget. */
export function staggerDelay(count: number, itemMs: number = MOTION.page, budgetMs: number = BUDGET.ui - 20): number {
  if (count <= 1) return 0;
  return Math.max(0, Math.min(MOTION.stagger, Math.floor((budgetMs - itemMs) / (count - 1))));
}

/** The catalogue /design/motion renders (name, what it is for, the variants). */
export const PRESETS = [
  { name: "fadeRise", use: "content entrance", variants: fadeRise },
  { name: "crossfade", use: "skeleton to content", variants: crossfade },
  { name: "scaleIn", use: "small surfaces", variants: scaleIn },
  { name: "page", use: "route change (220ms + 8px)", variants: page },
  { name: "toast", use: "toast spring", variants: toast },
] as const;
