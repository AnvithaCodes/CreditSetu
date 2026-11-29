import type { ReactNode } from "react";

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description: ReactNode;
  action?: ReactNode;
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="cs-empty">
      {icon ? (
        <span className="cs-empty__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <p className="cs-empty__title">{title}</p>
      <p className="cs-empty__text">{description}</p>
      {action ? <div className="cs-row">{action}</div> : null}
    </div>
  );
}
