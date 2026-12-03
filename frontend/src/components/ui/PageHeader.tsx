import type { ReactNode } from "react";

export interface PageHeaderProps {
  /** Short section name above the title (the navigation group the page belongs to). */
  eyebrow?: ReactNode;
  /** The page's only H1 (capped at 32px by the design system). */
  title: ReactNode;
  /** One sentence: what the page is for. */
  subtitle?: ReactNode;
  /** Page-level actions (buttons, links), aligned to the end of the header. */
  actions?: ReactNode;
  /** Extra content under the subtitle (status flags, provenance chips). */
  children?: ReactNode;
  id?: string;
}

/**
 * The header every routed page starts with: eyebrow, H1, a one-line subtitle and the page's
 * actions. Pair it with the `cs-page` container (max width, gutters, section spacing).
 */
export function PageHeader({ eyebrow, title, subtitle, actions, children, id }: PageHeaderProps) {
  return (
    <header className="cs-page__head">
      <div className="cs-page__heading">
        {eyebrow ? <p className="cs-eyebrow">{eyebrow}</p> : null}
        <h1 id={id}>{title}</h1>
        {subtitle ? <p className="cs-lede cs-page__subtitle">{subtitle}</p> : null}
        {children}
      </div>
      {actions ? <div className="cs-page__actions">{actions}</div> : null}
    </header>
  );
}
