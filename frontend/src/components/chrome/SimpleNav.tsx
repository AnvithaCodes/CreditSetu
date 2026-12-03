import { Link, useLocation } from "react-router-dom";
import { activeEntry, type NavEntry } from "../../navModel";
import { RouteTabs } from "../ui";

/** aria-current for an entry: "page" on its own URL, "true" anywhere else inside its hub. */
function current(entry: NavEntry, active: NavEntry | undefined, pathname: string): "page" | "true" | undefined {
  if (active?.id !== entry.id) return undefined;
  return entry.to.split("?")[0] === pathname ? "page" : "true";
}

/** The sidebar (every role): one flat list of at most seven entries (no group headings). */
export function SimpleSidebarNav({ entries, onNavigate, variant = "sidebar" }: {
  entries: NavEntry[];
  onNavigate?: () => void;
  variant?: "sidebar" | "drawer";
}) {
  const { pathname } = useLocation();
  const active = activeEntry(entries, pathname);
  const linkClass = variant === "sidebar" ? "cs-sidebar__link" : "cs-drawer-nav__link";
  return (
    <nav className={variant === "sidebar" ? "cs-sidebar__nav cs-sidebar__nav--simple" : "cs-drawer-nav"} aria-label="Primary">
      <div className={variant === "sidebar" ? "cs-sidebar__group" : "cs-drawer-nav__group"}>
        {entries.map((entry) => {
          const { Icon } = entry;
          return (
            <Link
              key={entry.id}
              className={linkClass}
              to={entry.to}
              aria-current={current(entry, active, pathname)}
              title={entry.label}
              onClick={onNavigate}
              data-nav-entry={entry.id}
            >
              <Icon aria-hidden="true" focusable="false" size={variant === "sidebar" ? 18 : 20} />
              <span className="cs-sidebar__text">{entry.label}</span>
              {entry.readOnly ? <span className="cs-sidebar__tag">Read only</span> : null}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

/** The current hub's sections as route tabs, at the top of the page frame. */
export function HubTabs({ entries }: { entries: NavEntry[] }) {
  const { pathname } = useLocation();
  const entry = activeEntry(entries, pathname);
  if (!entry || entry.tabs.length < 2) return null;
  return <RouteTabs label={`${entry.label} sections`} tabs={entry.tabs} />;
}
