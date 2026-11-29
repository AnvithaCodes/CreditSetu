import type { ReactNode } from "react";

const SEGMENTS = 40;
const R = 44;
const SIZE = 112;

/**
 * Refer-backlog progress as a ring of 40 segments: a segment lights (opacity only) as the
 * backlog clears, so the ring animates with opacity, never with stroke geometry.
 */
export function ProgressRing({
  done,
  total,
  label,
  segments = SEGMENTS,
  children,
}: {
  done: number;
  total: number;
  label: string;
  /** One segment per item (e.g. 34 claims) instead of 40 proportional segments. */
  segments?: number;
  /** Replaces the centre text. */
  children?: ReactNode;
}) {
  const frac = total > 0 ? Math.min(1, done / total) : 0;
  const lit = Math.round(frac * segments);
  const c = SIZE / 2;
  return (
    <figure className="cs-ring" role="img" aria-label={`${label}: ${done} of ${total}`} data-done={done} data-total={total}>
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true" focusable="false">
        {Array.from({ length: segments }, (_, i) => (
          <rect
            key={i}
            className={`cs-ring__seg ${i < lit ? "cs-ring__seg--on" : ""}`.trim()}
            x={c - 2}
            y={c - R - 6}
            width={4}
            height={12}
            rx={2}
            transform={`rotate(${(i * 360) / segments} ${c} ${c})`}
          />
        ))}
      </svg>
      <figcaption className="cs-ring__text">
        {children ?? (
          <>
            <span className="cs-ring__num">{done}</span>
            <span className="cs-ring__of">of {total}</span>
          </>
        )}
      </figcaption>
    </figure>
  );
}
