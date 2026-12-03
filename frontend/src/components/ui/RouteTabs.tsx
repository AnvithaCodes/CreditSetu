import { NavLink, useLocation } from "react-router-dom";

export interface RouteTab {
  /** Route the tab opens (may carry a query string, e.g. `/officer/audit?tab=grievances`). */
  to: string;
  label: string;
  /** Other paths that belong to this tab (a tab whose page has its own sub-tabs). */
  also?: string[];
}

export interface RouteTabsProps {
  label: string;
  tabs: RouteTab[];
}

/** A tab is current when its path matches and, if it names a query, every named value matches. */
export function isRouteTabActive(tab: RouteTab, pathname: string, search: string): boolean {
  const [path, query = ""] = tab.to.split("?");
  if (tab.also?.includes(pathname)) return true;
  if (path !== pathname) return false;
  const want = new URLSearchParams(query);
  const have = new URLSearchParams(search);
  for (const [key, value] of want) if (have.get(key) !== value) return false;
  // A query-less tab is not current while a sibling tab's query is (same path, ?tab=…).
  if (!query && have.has("tab")) return false;
  return true;
}

/**
 * Tabs that are links: each tab is its own route, so tabs can be bookmarked, opened in a new
 * tab and reached with the back button. Styled like `Tabs`; the current tab carries
 * aria-current="page" (link navigation, not an ARIA tablist).
 */
export function RouteTabs({ label, tabs }: RouteTabsProps) {
  const { pathname, search } = useLocation();
  if (tabs.length < 2) return null;
  return (
    <nav className="cs-tabs cs-route-tabs" aria-label={label}>
      <div className="cs-tabs__list">
        {tabs.map((tab) => {
          const active = isRouteTabActive(tab, pathname, search);
          return (
            <NavLink
              key={tab.to}
              to={tab.to}
              className="cs-tab"
              aria-current={active ? "page" : undefined}
              data-active={active ? "true" : undefined}
              end
            >
              {tab.label}
            </NavLink>
          );
        })}
      </div>
    </nav>
  );
}
