import { useId } from "react";

export type LogoVariant = "light" | "dark";

export interface SetuMarkProps {
  /** Light tiles sit on `--surface`; dark tiles sit on `--bg`. */
  variant?: LogoVariant;
  /** Rendered width/height in px. */
  size?: number;
  /** Accessible name. Defaults to "CreditSetu". */
  title?: string;
  className?: string;
}

/**
 * CreditSetu logomark: "Setu" means bridge. A rounded violet→cyan tile carries
 * a thin white arch-bridge glyph. Colours come from tokens.css only.
 *
 * The two variants differ in gradient direction and ring treatment: the light
 * tile is for white surfaces, the dark tile for the night background.
 */
export function SetuMark({
  variant = "light",
  size = 40,
  title = "CreditSetu",
  className = "",
}: SetuMarkProps) {
  const rawId = useId();
  const gradientId = `setu-gradient-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const dark = variant === "dark";

  return (
    <svg
      className={["cs-logo", className].filter(Boolean).join(" ")}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      // An empty title marks the mark as decoration (e.g. inside a labelled card).
      role={title ? "img" : undefined}
      aria-label={title || undefined}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <defs>
        <linearGradient
          id={gradientId}
          x1={dark ? "0%" : "0%"}
          y1={dark ? "100%" : "0%"}
          x2="100%"
          y2={dark ? "0%" : "100%"}
        >
          <stop offset="0%" stopColor="var(--accent)" />
          <stop offset="100%" stopColor="var(--cyan)" />
        </linearGradient>
      </defs>

      <rect x="1" y="1" width="46" height="46" rx="13" fill={`url(#${gradientId})`} />
      {dark ? (
        <rect
          x="1.5"
          y="1.5"
          width="45"
          height="45"
          rx="12.5"
          fill="none"
          stroke="var(--logo-arch)"
          strokeOpacity="0.18"
          strokeWidth="1"
        />
      ) : null}

      <g
        fill="none"
        stroke="var(--logo-arch)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {/* Arch */}
        <path d="M13 31 Q24 17 35 31" />
        {/* Deck */}
        <path d="M10 31 H38" />
        {/* Piers */}
        <path d="M13.5 31 V37" />
        <path d="M34.5 31 V37" />
      </g>
    </svg>
  );
}
