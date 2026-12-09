import { LazyMotion, MotionConfig, domAnimation } from "framer-motion";
import { useEffect, type ReactNode } from "react";
import { installMotionPause, installMotionPreferences, useReducedMotionSafe } from "./preferences";

/**
 * Root of all Framer Motion use. LazyMotion + `m.*` components keep the bundle to the
 * features we use. The animation features (domAnimation: animate, exit, hover/tap/focus,
 * in-view) load SYNCHRONOUSLY on purpose: until they arrive, `m.*` elements render their
 * *initial* variant (opacity 0), so an async chunk that loaded late -- or failed after a
 * redeploy -- would leave staggered content invisible. The layout / shared-layout and drag
 * features (domMax, about a third of Framer Motion) are only needed for the gauge hop between
 * /home and /result, so SharedElement.tsx loads them synchronously with those route chunks.
 * `strict` makes a stray `motion.*` component throw, so nothing bypasses this provider. MotionConfig applies the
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
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion={reduced ? "always" : "never"}>{children}</MotionConfig>
    </LazyMotion>
  );
}
