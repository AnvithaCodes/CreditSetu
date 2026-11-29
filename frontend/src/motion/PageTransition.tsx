import { AnimatePresence, LayoutGroup, m, useIsPresent } from "framer-motion";
import { useEffect, useRef, type ReactNode } from "react";
import { useLocation, useOutlet } from "react-router-dom";
import { page } from "./presets";
import { useReducedMotionSafe } from "./preferences";
import { PagePresenceScope } from "./SharedElement";

/** The route the user was on before the current one (null on a fresh load). */
let previousPath: string | null = null;
let currentPath: string | null = null;
export function cameFrom(): string | null {
  return previousPath;
}

/**
 * Route transitions for the app shell: the incoming page fades in with an 8px rise (220ms),
 * the outgoing one fades out quickly. mode="popLayout" takes the outgoing page out of the
 * layout immediately, so both are mounted for a moment -- which is what lets an element
 * with the same layoutId (the applicant gauge on /home and /result) travel between them.
 * The outlet element is captured per route so the exiting page keeps its own content. The
 * LayoutGroup is what makes the hop happen: without a common group the two separately keyed
 * route children never shared their measurements and the gauge simply jumped into place.
 */
export function PageTransition() {
  const location = useLocation();
  const outlet = useOutlet();
  const reduced = useReducedMotionSafe();
  if (location.pathname !== currentPath) {
    previousPath = currentPath;
    currentPath = location.pathname;
  }
  return (
    <LayoutGroup id="pages">
      <AnimatePresence mode="popLayout" initial={false}>
        <m.div
          key={location.pathname}
          className="cs-page-transition"
          variants={page}
          initial={reduced ? false : "hidden"}
          animate="shown"
          exit="exit"
        >
          <LeavingGuard>
            <PagePresenceScope>{outlet}</PagePresenceScope>
          </LeavingGuard>
        </m.div>
      </AnimatePresence>
    </LayoutGroup>
  );
}

/** The outgoing page is visible for 150ms but inert and hidden from assistive tech. */
function LeavingGuard({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  const node = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (present) node.current?.removeAttribute("inert");
    else node.current?.setAttribute("inert", "");
  }, [present]);
  return (
    <div ref={node} className="cs-page-transition__view" data-leaving={present ? undefined : "true"} aria-hidden={present ? undefined : true}>
      {children}
    </div>
  );
}
