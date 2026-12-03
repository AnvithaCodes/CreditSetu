import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

/** Layout effect in the browser; a plain effect in the build-time prerender (no warning). */
const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
import { Button, type ButtonSize, type ButtonVariant } from "./Button";

export interface PopoverProps {
  /** Trigger content. */
  label: ReactNode;
  /** Accessible name when the trigger is icon-only at narrow widths. */
  ariaLabel?: string;
  title: string;
  children: ReactNode | ((close: () => void) => ReactNode);
  triggerVariant?: ButtonVariant;
  triggerSize?: ButtonSize;
  className?: string;
}

/** Gap kept between the panel and every viewport edge (matches --space-4). */
const EDGE = 16;
/** Gap between trigger and panel (matches --space-2). */
const OFFSET = 8;

interface Placement {
  side: "bottom" | "top";
  /** Horizontal offset from the trigger's left edge, in px. */
  left: number;
}

/**
 * A small anchored dialog. Click the trigger, Escape or click-away to close.
 *
 * Collision-aware: the panel opens below the trigger, flips above when there
 * is not enough room below, and shifts sideways so it always keeps a 16px gap
 * from both viewport edges. Placement is re-measured on resize and scroll.
 */
export function Popover({
  label,
  ariaLabel,
  title,
  children,
  triggerVariant = "secondary",
  triggerSize = "md",
  className = "",
}: PopoverProps) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement>({ side: "bottom", left: 0 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  function closeAndRestore() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  const place = useCallback(() => {
    const trigger = triggerRef.current?.getBoundingClientRect();
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;

    const roomBelow = vh - trigger.bottom - OFFSET - EDGE;
    const roomAbove = trigger.top - OFFSET - EDGE;
    const side = height > roomBelow && roomAbove > roomBelow ? "top" : "bottom";

    // Start aligned to the trigger, then clamp inside [EDGE, vw - EDGE].
    let x = trigger.left;
    x = Math.min(x, vw - EDGE - width);
    x = Math.max(x, EDGE);
    setPlacement({ side, left: Math.round(x - trigger.left) });
  }, []);

  useClientLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus({ preventScroll: true });

    function onPointerDown(event: PointerEvent) {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, place]);

  return (
    <div className={["cs-popover", className].filter(Boolean).join(" ")} ref={wrapRef}>
      <Button
        ref={triggerRef}
        variant={triggerVariant}
        size={triggerSize}
        aria-label={ariaLabel}
        title={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? titleId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
      </Button>
      {open ? (
        <div
          ref={panelRef}
          id={titleId}
          className={`cs-popover__panel cs-popover__panel--${placement.side}`}
          data-placement={placement.side}
          style={{ left: placement.left }}
          role="dialog"
          aria-label={title}
          tabIndex={-1}
        >
          <p className="cs-popover__title">{title}</p>
          <div className="cs-popover__body">
            {typeof children === "function" ? children(closeAndRestore) : children}
          </div>
        </div>
      ) : null}
    </div>
  );
}
