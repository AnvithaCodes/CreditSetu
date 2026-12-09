import { PresenceContext } from "framer-motion";
import { createContext, useContext, type ReactNode } from "react";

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
