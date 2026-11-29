import { AnimatePresence, m, useIsPresent } from "framer-motion";
import { useEffect, useRef, type ReactNode } from "react";
import { crossfade } from "./presets";

/**
 * Crossfades between states of one view (skeleton -> content, content -> error ...).
 * Render it as the SAME root for every state and change `id`: the new state mounts AT ONCE
 * and fades in (250ms) while the old one is popped out of the layout and fades out (150ms).
 * Mounting immediately matters: effects that run when a page turns "ready" (focusing the
 * tour coachmark, scrolling a deep link to its section) need the new DOM to exist -- with
 * mode="wait" they ran before it was mounted.
 *
 * While it fades out, the old state is `inert` and `aria-hidden`: it can be seen for 150ms
 * but never focused, clicked or read. The first state appears without animation; reduced
 * motion (MotionConfig) makes both instant.
 */
export function Crossfade({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  // Leaving the loading skeleton swaps content IN PLACE (same element, no fade): mounting a
  // new keyed view there was scored by Chrome as a full-viewport layout shift (CLS 0.88 on
  // /home). Every other change of state still crossfades.
  const key = useRef(id);
  const prev = useRef(id);
  if (prev.current !== id) {
    if (prev.current !== "loading") key.current = id;
    prev.current = id;
  }
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <View key={key.current} id={id} className={className}>
        {children}
      </View>
    </AnimatePresence>
  );
}

function View({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  const present = useIsPresent();
  const node = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // React 18 has no `inert` prop typing; set the attribute directly.
    // A state that returns while it is fading out is reused by AnimatePresence: it must
    // become interactive again, so the attribute is removed as well as added.
    if (present) node.current?.removeAttribute("inert");
    else node.current?.setAttribute("inert", "");
  }, [present]);
  return (
    <m.div
      ref={node}
      className={className}
      data-view={id}
      data-leaving={present ? undefined : "true"}
      aria-hidden={present ? undefined : true}
      variants={crossfade}
      initial="hidden"
      animate="shown"
      exit="exit"
    >
      {children}
    </m.div>
  );
}
