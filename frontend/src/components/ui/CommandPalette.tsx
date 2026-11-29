import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Search } from "lucide-react";
import { Button } from "./Button";

export interface CommandItem {
  id: string;
  label: string;
  hint?: string;
}

export interface CommandPaletteProps {
  items: CommandItem[];
  onSelect: (item: CommandItem) => void;
  /** Bind Ctrl/Cmd+K for this instance. Enable on one panel only. */
  shortcut?: boolean;
  triggerLabel?: string;
  placeholder?: string;
}

/**
 * Inline command palette. It renders inside its theme container (never in a
 * portal) so it inherits the panel's tokens. Ctrl/Cmd+K toggles it when
 * `shortcut` is set; arrows move, Enter runs, Escape closes.
 */
export function CommandPalette({
  items,
  onSelect,
  shortcut = false,
  triggerLabel = "Command palette",
  placeholder = "Search actions…",
}: CommandPaletteProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const inputId = useId();

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(needle) ||
        (item.hint ? item.hint.toLowerCase().includes(needle) : false),
    );
  }, [items, query]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();

    function onPointerDown(event: PointerEvent) {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!shortcut) return;
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [shortcut]);

  function closeAndRestore() {
    setOpen(false);
    setQuery("");
    triggerRef.current?.focus();
  }

  function choose(item: CommandItem) {
    onSelect(item);
    closeAndRestore();
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeAndRestore();
      return;
    }
    if (filtered.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => (index + 1) % filtered.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => (index - 1 + filtered.length) % filtered.length);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(filtered.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = filtered[active];
      if (item) choose(item);
    }
  }

  return (
    <div className="cs-cmd" ref={wrapRef}>
      <Button
        ref={triggerRef}
        variant="secondary"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Search aria-hidden="true" focusable="false" size={16} />
        {triggerLabel}
        <span className="cs-cmd__kbd">{shortcut ? "Ctrl K" : "/"}</span>
      </Button>

      {open ? (
        <div className="cs-cmd__panel" role="dialog" aria-label="Command palette">
          <input
            ref={inputRef}
            id={inputId}
            className="cs-cmd__input"
            type="text"
            role="combobox"
            aria-label="Search commands"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={filtered[active] ? `${listId}-${filtered[active].id}` : undefined}
            placeholder={placeholder}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
          />
          {filtered.length > 0 ? (
            <ul className="cs-cmd__list" id={listId} role="listbox" aria-label="Commands">
              {filtered.map((item, index) => (
                <li
                  key={item.id}
                  id={`${listId}-${item.id}`}
                  className="cs-cmd__item"
                  role="option"
                  aria-selected={index === active}
                  onMouseEnter={() => setActive(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(item)}
                >
                  <span>{item.label}</span>
                  {item.hint ? <span className="cs-cmd__hint">{item.hint}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="cs-cmd__empty">No actions match “{query}”.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
