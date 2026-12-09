import { domMax, LazyMotion, m, PresenceContext } from "framer-motion";
import { useContext, type ReactNode } from "react";
import { PagePresenceContext } from "./pagePresence";
import * as presets from "./presets";
import { useReducedMotionSafe } from "./preferences";

/*
 * Not exported from the motion barrel on purpose: only the /home and /result chunks (and the
 * motion design page) import this file, so the layout features ride along with them instead
 * of the initial bundle.
 */

/**
 * The layout / shared-layout and drag features (domMax). MotionProvider ships only
 * domAnimation; this registers the rest synchronously, before its children render, so an
 * element inside gets its projection node from the first render. (Features are global: once
 * registered they stay.) A projection node with no projecting ancestor hangs off Framer
 * Motion's document root, so a layoutId still matches across routes.
 */
export function LayoutFeatures({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={domMax} strict>
      {children}
    </LazyMotion>
  );
}

/**
 * An element that travels between routes (same `id` on both pages). Position only -- the
 * element keeps its own size, so text is never stretched -- in --motion-shared (360ms).
 * Reduced motion: a plain element, so not even a one-frame projection transform can appear
 * (MotionConfig alone still let the projection place it for a frame).
 */
export function SharedElement({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  const page = useContext(PagePresenceContext);
  const reduced = useReducedMotionSafe();
  if (reduced) return <div className={className}>{children}</div>;
  const element = (
    <LayoutFeatures>
      <m.div layout="position" layoutId={id} transition={presets.sharedLayout} className={className}>
        {children}
      </m.div>
    </LayoutFeatures>
  );
  return page ? <PresenceContext.Provider value={page}>{element}</PresenceContext.Provider> : element;
}
