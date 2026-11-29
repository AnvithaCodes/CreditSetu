import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";

export interface AvatarMenuItem {
  label: string;
  onSelect: () => void;
  Icon?: LucideIcon;
}

export interface AvatarMenuProps {
  name: string;
  role: string;
  items: AvatarMenuItem[];
}

function initials(name: string): string {
  const parts = name.replace(/^Dr\.\s*/i, "").split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? "G") + (parts[1]?.[0] ?? "");
}

/** Avatar trigger + keyboard menu. Used for account actions, never for roles. */
export function AvatarMenu({ name, role, items }: AvatarMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const buttonId = useId();

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();

    function onPointerDown(event: PointerEvent) {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    }

    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function closeAndRestore() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeAndRestore();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const menuItems = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    if (menuItems.length === 0) return;
    event.preventDefault();
    const current = menuItems.indexOf(document.activeElement as HTMLElement);
    let next = current;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = menuItems.length - 1;
    else if (event.key === "ArrowDown") next = (current + 1 + menuItems.length) % menuItems.length;
    else next = (current - 1 + menuItems.length) % menuItems.length;
    menuItems[next]?.focus();
  }

  return (
    <div className="cs-avatar-menu" ref={wrapRef}>
      <button
        ref={triggerRef}
        id={buttonId}
        className="cs-user-btn"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="cs-avatar" aria-hidden="true">
          {initials(name)}
        </span>
        <span className="cs-user-btn__meta">
          <span className="cs-user-btn__name">{name}</span>
          <span className="cs-user-btn__role">{role}</span>
        </span>
        <ChevronDown aria-hidden="true" focusable="false" size={16} />
      </button>

      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          className="cs-menu"
          role="menu"
          aria-labelledby={buttonId}
          onKeyDown={onMenuKeyDown}
        >
          <div className="cs-menu__header">
            <p className="cs-menu__name">{name}</p>
            <p className="cs-menu__email">{role}</p>
          </div>
          {items.map(({ label, onSelect, Icon }) => (
            <button
              key={label}
              className="cs-menu__item"
              type="button"
              role="menuitem"
              onClick={() => {
                onSelect();
                closeAndRestore();
              }}
            >
              {Icon ? <Icon aria-hidden="true" focusable="false" size={18} /> : null}
              <span>{label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
