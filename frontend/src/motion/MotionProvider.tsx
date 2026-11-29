import { LazyMotion, MotionConfig, domMax } from "framer-motion";
import { useEffect, type ReactNode } from "react";
import { installMotionPause, installMotionPreferences, useReducedMotionSafe } from "./preferences";

/**
 * Root of all Framer Motion use. LazyMotion + `m.*` components keep the bundle to the
 * features we use (domMax: animations, exit, layout / shared layout). The features load
 * SYNCHRONOUSLY on purpose: until they arrive, `m.*` elements render their *initial* variant
 * (opacity 0), so an async chunk that loaded late -- or failed after a redeploy -- left
 * staggered content invisible. 16 kB gzip is not worth that risk. `strict` makes a stray
 * `motion.*` component throw, so nothing bypasses this provider. MotionConfig applies the
 * combined reduced-motion answer to every animation: "always" turns transform animations
 * into instant changes.
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  const reduced = useReducedMotionSafe();
  useEffect(() => {
    const disposePrefs = installMotionPreferences();
    const disposePause = installMotionPause();
    return () => {
      disposePrefs();
      disposePause();
    };
  }, []);
  return (
    <LazyMotion features={domMax} strict>
      <MotionConfig reducedMotion={reduced ? "always" : "never"}>{children}</MotionConfig>
    </LazyMotion>
  );
}
