import type { HTMLAttributes, ReactNode } from "react";

export interface CardProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  title?: ReactNode;
  flat?: boolean;
}

export function Card({ title, flat = false, className = "", children, ...rest }: CardProps) {
  const classes = ["cs-card", flat ? "cs-card--flat" : "", className].filter(Boolean).join(" ");
  return (
    <div className={classes} {...rest}>
      {title ? <h4 className="cs-card__title">{title}</h4> : null}
      {children ? <div className="cs-card__body">{children}</div> : null}
    </div>
  );
}
