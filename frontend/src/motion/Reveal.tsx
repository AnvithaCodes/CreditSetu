import { m } from "framer-motion";
import type { ReactNode } from "react";
import { fadeRise } from "./presets";
import { useReducedMotionSafe } from "./preferences";

export interface RevealProps {
  children: ReactNode;
  className?: string;
  as?: "div" | "header" | "section";
}

/** Fades content in with an 8px rise once, on mount. Instant under reduced motion. */
export function Reveal({ children, className, as = "div" }: RevealProps) {
  const reduced = useReducedMotionSafe();
  const Component = m[as];
  return (
    <Component
      className={className}
      variants={fadeRise}
      initial={reduced ? false : "hidden"}
      animate="shown"
    >
      {children}
    </Component>
  );
}
