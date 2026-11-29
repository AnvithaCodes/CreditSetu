export interface SkeletonProps {
  width?: number | string;
  height?: number | string;
  circle?: boolean;
  className?: string;
  label?: string;
}

export function Skeleton({ width = "100%", height = 16, circle = false, className = "", label }: SkeletonProps) {
  const classes = ["cs-skeleton", className].filter(Boolean).join(" ");
  return (
    <span
      className={classes}
      style={{
        display: "block",
        width,
        height,
        borderRadius: circle ? "50%" : undefined,
      }}
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
