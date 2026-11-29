import {
  cloneElement,
  isValidElement,
  useId,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";

export interface TooltipProps {
  content: ReactNode;
  children: ReactElement;
}

/**
 * Attaches a tooltip to a single focusable child. The child must be keyboard
 * reachable (a button or link); the tooltip opens on hover and focus.
 */
export function Tooltip({ content, children }: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);

  if (!isValidElement(children)) return <>{children}</>;

  const trigger = cloneElement(children as ReactElement<{ "aria-describedby"?: string }>, {
    "aria-describedby": open ? id : undefined,
  });

  function onKeyDown(event: KeyboardEvent<HTMLSpanElement>) {
    if (event.key === "Escape") setOpen(false);
  }

  return (
    <span
      className="cs-tooltip-wrap"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={onKeyDown}
    >
      {trigger}
      <span className="cs-tooltip" role="tooltip" id={id} hidden={!open}>
        {content}
      </span>
    </span>
  );
}
