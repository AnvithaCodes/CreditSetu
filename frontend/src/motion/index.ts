export { BUDGET, DISTANCE, EASE, MOTION, PRESS_SCALE, SCALE_FROM, SPRING } from "./tokens";
export {
  installMotionPause,
  installMotionPreferences,
  isMotionReduced,
  prefersReducedMotion,
  setAppReduceMotion,
  useAppReduceMotion,
  usePageVisible,
  useReducedMotion,
  useReducedMotionSafe,
  useTabVisible,
} from "./preferences";
export { sequenceLength, staggerFor, useSequence, type SequencePhase } from "./sequence";
export * as presets from "./presets";
export { PRESETS, staggerDelay } from "./presets";
export { MotionProvider } from "./MotionProvider";
// The only route to Framer Motion for the rest of the app (motion.test.ts enforces it).
export { AnimatePresence, LayoutGroup, m, useIsPresent, useMotionValue, useSpring, useTransform } from "framer-motion";
export { Crossfade } from "./Crossfade";
export { Reveal, type RevealProps } from "./Reveal";
export { Stagger } from "./Stagger";
export { NumberTicker, type NumberTickerProps } from "./NumberTicker";
export { CHART_SETTLED, ChartReveal, type ChartRevealProps } from "./ChartReveal";
export { cameFrom, PageTransition } from "./PageTransition";
export { PagePresenceScope } from "./pagePresence";
// SharedElement / LayoutFeatures: import from "./motion/SharedElement" (keeps domMax out of the entry).
export { FpsOverlay } from "./FpsOverlay";
export { springAt } from "./spring";
export { useLive, type LiveEvent, type LiveStatus, type UseLiveOptions } from "./useLive";
