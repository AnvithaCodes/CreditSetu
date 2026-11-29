import { useId } from "react";

export interface SparklineProps {
  points: number[];
  label: string;
  width?: number;
  height?: number;
}

export function Sparkline({ points, label, width = 180, height = 52 }: SparklineProps) {
  const rawId = useId();
  const gradientId = `spark-gradient-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const pad = 4;
  const min = points.length ? Math.min(...points) : 0;
  const max = points.length ? Math.max(...points) : 1;
  const span = max - min || 1;

  const coords = points.map((point, index) => {
    const x = points.length <= 1 ? pad : pad + (index / (points.length - 1)) * (width - pad * 2);
    const y = height - pad - ((point - min) / span) * (height - pad * 2);
    return [x, y] as const;
  });

  const path = coords.map(([x, y], index) => `${index === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`).join(" ");
  const last = coords[coords.length - 1];

  return (
    <svg
      className="cs-sparkline"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
    >
      <defs>
        <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="var(--accent)" />
          <stop offset="100%" stopColor="var(--cyan)" />
        </linearGradient>
      </defs>
      {path ? (
        <path
          d={path}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
      {last ? <circle cx={last[0]} cy={last[1]} r="3" fill="var(--accent)" /> : null}
    </svg>
  );
}
