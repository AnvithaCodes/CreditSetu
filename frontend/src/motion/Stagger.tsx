import { m } from "framer-motion";
import { Children, type ElementType, type ReactNode } from "react";
import { fadeRise, staggerContainer } from "./presets";
import { useReducedMotionSafe } from "./preferences";

export interface StaggerProps {
  children: ReactNode;
  className?: string;
  /** Number of items (defaults to the direct children count) -- sets the delay so the
   *  whole sequence ends inside the 400ms UI budget. */
  count?: number;
  /** Start when the container scrolls into view (once) instead of on mount. */
  inView?: boolean;
  as?: "div" | "ol" | "ul";
}

/** Container whose <Stagger.Item> children fade + rise in one after another. */
export function Stagger({ children, className, count, inView = false, as = "div" }: StaggerProps) {
  const reduced = useReducedMotionSafe();
  const n = count ?? Children.count(children);
  const Component = m[as] as ElementType;
  const trigger = inView
    ? { whileInView: "shown", viewport: { once: true, amount: 0.25 } }
    : { animate: "shown" };
  return (
    <Component className={className} variants={staggerContainer(n)} initial={reduced ? false : "hidden"} {...trigger}>
      {children}
    </Component>
  );
}

function StaggerItem({
  children,
  className,
  as = "div",
  ...rest
}: { children?: ReactNode; className?: string; as?: "div" | "section" | "li" | "article" } & Record<string, unknown>) {
  const Component = m[as] as ElementType;
  return (
    <Component className={className} variants={fadeRise} {...rest}>
      {children}
    </Component>
  );
}

Stagger.Item = StaggerItem;
