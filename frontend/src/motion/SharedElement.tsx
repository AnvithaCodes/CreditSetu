import { m, PresenceContext } from "framer-motion";
import { createContext, useContext, type ReactNode } from "react";
import * as presets from "./presets";
import { useReducedMotionSafe } from "./preferences";

/**
 * The page-level presence (from PageTransition's AnimatePresence), published separately so a
 * shared element can see its PAGE leaving even when it sits inside a nested AnimatePresence
 * (a Crossfade). Framer Motion snapshots a layoutId element's position when its nearest
 * presence context flips to "not present"; the nested Crossfade's presence never flips on a
 * route change, so without this the outgoing gauge was never measured and, in production,
 * the incoming one just appeared at its destination. (React StrictMode's double render in
 * dev happened to take the snapshot and hid the bug.)
 */
export const PagePresenceContext = createContext<React.ContextType<typeof PresenceContext>>(null);

export function PagePresenceScope({ children }: { children: ReactNode }) {
  const presence = useContext(PresenceContext);
  return <PagePresenceContext.Provider value={presence}>{children}</PagePresenceContext.Provider>;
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
    <m.div layout="position" layoutId={id} transition={presets.sharedLayout} className={className}>
      {children}
    </m.div>
  );
  return page ? <PresenceContext.Provider value={page}>{element}</PresenceContext.Provider> : element;
}
