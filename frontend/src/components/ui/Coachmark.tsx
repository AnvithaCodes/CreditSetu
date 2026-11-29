import { useState, type ReactNode } from "react";
import { X } from "lucide-react";

export type CoachmarkPlacement = "top" | "bottom" | "left" | "right";

export interface CoachmarkProps {
  title: string;
  children: ReactNode;
  /** The element the callout is anchored to. */
  anchor: ReactNode;
  placement?: CoachmarkPlacement;
  defaultOpen?: boolean;
  onDismiss?: () => void;
}

/**
 * An anchored, dismissible tip. It sits outside its anchor box, so in product
 * layouts it is placed beside the BandGauge rather than over it.
 */
export function Coachmark({
  title,
  children,
  anchor,
  placement = "bottom",
  defaultOpen = true,
  onDismiss,
}: CoachmarkProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="cs-coach">
      {anchor}
      {open ? (
        <aside
          className={`cs-coach__callout cs-coach__callout--${placement}`}
          role="note"
          aria-label={title}
        >
          <div className="cs-coach__head">
            <p className="cs-coach__title">{title}</p>
            <button
              className="cs-coach__close"
              type="button"
              aria-label="Dismiss tip"
              onClick={() => {
                setOpen(false);
                onDismiss?.();
              }}
            >
              <X aria-hidden="true" focusable="false" size={16} />
            </button>
          </div>
          <p className="cs-coach__text">{children}</p>
        </aside>
      ) : null}
    </div>
  );
}
