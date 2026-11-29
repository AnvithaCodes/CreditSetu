import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ACTION_LABEL, REASON_TEMPLATES, type OfficerAction } from "../../lib/officer";
import { Button } from "../ui";

/**
 * Every officer action needs a reason. Pick a template with its number key, the arrows and
 * Enter, or a click; Esc cancels. The chosen template is stored verbatim in the audit log.
 */
export function ReasonPicker({
  action,
  count = 1,
  onPick,
  onCancel,
}: {
  action: OfficerAction;
  count?: number;
  onPick: (reason: string) => void;
  onCancel: () => void;
}) {
  const templates = REASON_TEMPLATES[action];
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLButtonElement>(`[data-reason="${active}"]`)?.focus();
  }, [active]);

  function onKeyDown(event: KeyboardEvent) {
    const n = Number(event.key);
    if (Number.isInteger(n) && n >= 1 && n <= templates.length) {
      event.preventDefault();
      event.stopPropagation();
      onPick(templates[n - 1]);
    } else if (event.key === "ArrowDown" || event.key === "j") {
      event.preventDefault();
      event.stopPropagation();
      setActive((i) => Math.min(templates.length - 1, i + 1));
    } else if (event.key === "ArrowUp" || event.key === "k") {
      event.preventDefault();
      event.stopPropagation();
      setActive((i) => Math.max(0, i - 1));
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  }

  const title = `${ACTION_LABEL[action]}${count > 1 ? ` ${count} cases` : ""}: choose a reason`;
  return (
    <div className={`cs-reason cs-reason--${action}`} role="group" aria-label={title} onKeyDown={onKeyDown} ref={list}>
      <p className="cs-reason__title">{title}</p>
      <ol className="cs-reason__list">
        {templates.map((text, i) => (
          <li key={text}>
            <button type="button" className="cs-reason__item" data-reason={i} onClick={() => onPick(text)} onFocus={() => setActive(i)}>
              <kbd className="cs-kbd">{i + 1}</kbd>
              {text}
            </button>
          </li>
        ))}
      </ol>
      <div className="cs-reason__foot">
        <span className="cs-caption">Stored verbatim in the audit log · 10 s to undo</span>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel <kbd className="cs-kbd">Esc</kbd>
        </Button>
      </div>
    </div>
  );
}
