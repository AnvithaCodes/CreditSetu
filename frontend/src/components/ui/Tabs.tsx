import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export interface TabItem {
  id: string;
  label: string;
  content: ReactNode;
}

export interface TabsProps {
  items: TabItem[];
  label: string;
  defaultId?: string;
  /** Controlled mode: the selected tab id (with `onChange`). */
  value?: string;
  onChange?: (id: string) => void;
}

/** Tab ids may be display names ("Latest updates", "Grievances & Policies"): DOM ids and
 *  aria-controls references must not contain spaces, so they are slugged. */
function slug(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]+/g, "-");
}

export function Tabs({ items, label, defaultId, value, onChange }: TabsProps) {
  const base = useId();
  const [internal, setInternal] = useState(defaultId ?? items[0]?.id);
  const active = value ?? internal;
  const setActive = (id: string) => {
    if (value === undefined) setInternal(id);
    onChange?.(id);
  };
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  if (items.length === 0) return null;

  const activeIndex = Math.max(
    0,
    items.findIndex((item) => item.id === active),
  );

  function focusTab(index: number) {
    const next = (index + items.length) % items.length;
    setActive(items[next].id);
    buttons.current[next]?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      focusTab(activeIndex + 1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusTab(activeIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusTab(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusTab(items.length - 1);
    }
  }

  return (
    <div className="cs-tabs">
      <div className="cs-tabs__list" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
        {items.map((item, index) => {
          const selected = item.id === items[activeIndex].id;
          return (
            <button
              key={item.id}
              ref={(node) => {
                buttons.current[index] = node;
              }}
              id={`${base}-tab-${slug(item.id)}`}
              className="cs-tab"
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`${base}-panel-${slug(item.id)}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(item.id)}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <div
        className="cs-tabs__panel"
        id={`${base}-panel-${slug(items[activeIndex].id)}`}
        role="tabpanel"
        aria-labelledby={`${base}-tab-${slug(items[activeIndex].id)}`}
        tabIndex={0}
      >
        {items[activeIndex].content}
      </div>
    </div>
  );
}
