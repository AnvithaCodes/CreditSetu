import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Popover } from "./Popover";
import { MOTION, SPRING, springAt, useReducedMotionSafe } from "../../motion";

export interface BandThresholds {
  refer: number;
  approve: number;
}

export interface BandGaugeProps {
  /** Point estimate, 0–1. */
  value: number;
  /** Low end of the interval, 0–1. */
  low: number;
  /** High end of the interval, 0–1. */
  high: number;
  thresholds: BandThresholds;
  /** Domain shown on the arch. Defaults to [0.55, 0.95]. */
  domain?: [number, number];
  /** Optional previous score, drawn as a dashed marker. */
  ghost?: number;
  size?: "sm" | "md" | "lg";
  label?: string;
  /**
   * Draw the range as a Sora 64px readout under the arch instead of the small
   * numeral inside it, and caption the interval with its sample size.
   */
  largeNumeral?: boolean;
  /** Test cases behind the interval, quoted in the large-numeral caption. */
  sampleSize?: number;
  /** Show a "Why a range?" popover under the legend (applicant-facing). */
  explain?: boolean;
  /**
   * The page's hero animation: records performance marks "cs:hero-start" and
   * "cs:hero-settled" around the sweep, so the long-task trace test can measure it.
   */
  hero?: boolean;
  /** Play the sweep + count-up on mount (false when the gauge arrives as a shared element). */
  intro?: boolean;
}

const WIDTHS = { sm: 200, md: 260, lg: 400 } as const;
const VB_W = 260;
const VB_H = 160;
const CX = 130;
const CY = 130;
const R = 100;
// The sweep + count-up: a UI motion (< 400ms), well inside the 1.2s hero budget.
const ANIMATION_MS = MOTION.slow - 50;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

/**
 * Semicircular band gauge shaped like the CreditSetu bridge arch.
 * Zones, a translucent [low, high] band, a marker, an optional dashed ghost,
 * and threshold ticks. The numeral counts up to the interval and the caption
 * always reads as a range, never one exact percentage.
 */
export function BandGauge({
  value,
  low,
  high,
  thresholds,
  domain = [0.55, 0.95],
  ghost,
  size = "md",
  label,
  largeNumeral = false,
  sampleSize,
  explain = false,
  hero = false,
  intro = true,
}: BandGaugeProps) {
  const [min, max] = domain;
  const rawId = useId();
  const gradientId = `band-gradient-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const { t } = useTranslation();
  const reduced = useReducedMotionSafe();
  const [progress, setProgress] = useState(reduced || !intro ? 1 : 0);

  const safeValue = clamp(value, min, max);
  const safeLow = clamp(Math.min(low, high), min, max);
  const safeHigh = clamp(Math.max(low, high), min, max);
  const refer = clamp(thresholds.refer, min, max);
  const approve = clamp(thresholds.approve, min, max);
  const safeGhost = ghost === undefined ? undefined : clamp(ghost, min, max);

  useEffect(() => {
    const mark = (name: string) => {
      if (hero && typeof performance.mark === "function") performance.mark(name);
    };
    if (reduced || !intro) {
      setProgress(1);
      mark("cs:hero-start");
      mark("cs:hero-settled");
      return;
    }
    setProgress(0);
    mark("cs:hero-start");
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const next = Math.min(1, (now - start) / ANIMATION_MS);
      setProgress(next);
      if (next < 1) frame = requestAnimationFrame(tick);
      else mark("cs:hero-settled");
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [safeValue, safeLow, safeHigh, reduced, hero, intro]);

  const toProgress = (number: number) => (number - min) / (max - min || 1);

  const point = (number: number, radius: number): [number, number] => {
    const angle = Math.PI * (1 - toProgress(number));
    return [CX + radius * Math.cos(angle), CY - radius * Math.sin(angle)];
  };

  const arc = (from: number, to: number, radius: number): string | null => {
    if (to - from < 0.0001) return null;
    const [x1, y1] = point(from, radius);
    const [x2, y2] = point(to, radius);
    return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
  };

  const zone = (from: number, to: number) => arc(from, to, R);

  // The needle swings in on the snappy spring (a touch of overshoot, settled by the end of
  // the sweep); the range band grows outward from the estimate as the sweep runs.
  const needle = progress >= 1 ? 1 : springAt((progress * ANIMATION_MS) / 1000, SPRING.snappy);
  const markerAngle = toProgress(safeValue) * 180 * needle;
  // Each half of the band is static geometry, clipped to its own side of the estimate and
  // rotated in from the estimate (transform only): together they grow from a point.
  const grow = 1 - (1 - progress) ** 3;
  const degFor = (number: number) => toProgress(number) * 180;
  const lowTurn = (degFor(safeValue) - degFor(safeLow)) * (1 - grow);
  const highTurn = -(degFor(safeHigh) - degFor(safeValue)) * (1 - grow);
  /** A wedge from the gauge centre covering values `from`..`to`, well past the arc. */
  const wedge = (from: number, to: number) => {
    const pts: string[] = [`${CX},${CY}`];
    for (let i = 0; i <= 12; i += 1) {
      // Just past the band's outer edge (stroke 28 at radius R): enough to clip, no more.
      const [px, py] = point(from + ((to - from) * i) / 12, R + 20);
      pts.push(`${px.toFixed(1)},${py.toFixed(1)}`);
    }
    return pts.join(" ");
  };
  const clipLow = `${gradientId}-low`;
  const clipHigh = `${gradientId}-high`;
  const ghostAngle = safeGhost === undefined ? 0 : toProgress(safeGhost) * 180;
  const lowShown = Math.round(safeLow * 100 * progress);
  const highShown = Math.round(safeHigh * 100 * progress);

  const crosses = (threshold: number) => safeLow <= threshold && safeHigh >= threshold;
  const tooClose = crosses(refer) || crosses(approve);
  const rangeText = tooClose
    ? t("gauge.tooClose")
    : t("gauge.range", { low: Math.round(safeLow * 100), high: Math.round(safeHigh * 100) });
  const name = label ?? t("gauge.label");

  const width = WIDTHS[size];
  const height = Math.round((width * VB_H) / VB_W);

  // The two policy lines can sit within a fraction of a point of each other,
  // which prints their labels on top of one another. Push them apart instead.
  const LABEL_GAP = 34;
  const [rawReferX, referY] = point(refer, 122);
  const [rawApproveX, approveY] = point(approve, 122);
  const labelMid = (rawReferX + rawApproveX) / 2;
  const apart = Math.abs(rawApproveX - rawReferX) >= LABEL_GAP;
  const referX = apart ? rawReferX : labelMid - LABEL_GAP / 2;
  const approveX = apart ? rawApproveX : labelMid + LABEL_GAP / 2;

  return (
    <div className="cs-bandgauge" data-gauge-settled={progress >= 1 ? "true" : "false"}>
      <div className="cs-bandgauge__stage" style={{ width, height }}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        role="img"
        aria-label={t("gauge.aria", {
          label: name,
          range: rangeText,
          refer: Math.round(thresholds.refer * 100),
          approve: Math.round(thresholds.approve * 100),
        })}
      >
        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--accent)" />
            <stop offset="100%" stopColor="var(--cyan)" />
          </linearGradient>
        </defs>

        {/* Unlikely / Borderline / Likely: tinted arcs, labelled in the legend. */}
        <path d={zone(min, refer) ?? undefined} fill="none" stroke="var(--reject)" strokeWidth="18" strokeOpacity="0.24" />
        <path d={zone(refer, approve) ?? undefined} fill="none" stroke="var(--refer)" strokeWidth="18" strokeOpacity="0.24" />
        <path d={zone(approve, max) ?? undefined} fill="none" stroke="var(--approve)" strokeWidth="18" strokeOpacity="0.24" />

        {/* Translucent interval band: two clipped halves rotating out from the estimate. */}
        <clipPath id={clipLow}>
          <polygon points={wedge(min - 0.2, safeValue)} />
        </clipPath>
        <clipPath id={clipHigh}>
          <polygon points={wedge(safeValue, max + 0.2)} />
        </clipPath>
        <g clipPath={`url(#${clipLow})`}>
          <path
            d={arc(safeLow, safeValue, R) ?? undefined}
            transform={lowTurn ? `rotate(${lowTurn.toFixed(2)} ${CX} ${CY})` : undefined}
            fill="none"
            stroke="var(--ink)"
            strokeWidth="28"
            strokeOpacity="0.12"
          />
        </g>
        <g clipPath={`url(#${clipHigh})`}>
          <path
            d={arc(safeValue, safeHigh, R) ?? undefined}
            transform={highTurn ? `rotate(${highTurn.toFixed(2)} ${CX} ${CY})` : undefined}
            fill="none"
            stroke="var(--ink)"
            strokeWidth="28"
            strokeOpacity="0.12"
          />
        </g>

        {/* Threshold ticks + labels. */}
        <line
          x1={point(refer, 84)[0]}
          y1={point(refer, 84)[1]}
          x2={point(refer, 110)[0]}
          y2={point(refer, 110)[1]}
          stroke="var(--border-strong)"
          strokeWidth="2"
        />
        <line
          x1={point(approve, 84)[0]}
          y1={point(approve, 84)[1]}
          x2={point(approve, 110)[0]}
          y2={point(approve, 110)[1]}
          stroke="var(--border-strong)"
          strokeWidth="2"
        />
        <text
          x={referX}
          y={referY}
          textAnchor="middle"
          dominantBaseline="middle"
          fill="var(--ink-muted)"
          fontSize="12"
          fontFamily="var(--font-body)"
        >
          {Math.round(thresholds.refer * 100)}%
        </text>
        <text
          x={approveX}
          y={approveY}
          textAnchor="middle"
          dominantBaseline="middle"
          fill="var(--ink-muted)"
          fontSize="12"
          fontFamily="var(--font-body)"
        >
          {Math.round(thresholds.approve * 100)}%
        </text>

        {/* Dashed ghost marker for the previous score. */}
        {safeGhost !== undefined ? (
          <g transform={`rotate(${ghostAngle} ${CX} ${CY})`}>
            <line
              x1={CX - 44}
              y1={CY}
              x2={CX - 102}
              y2={CY}
              stroke="var(--ink-muted)"
              strokeWidth="2"
              strokeDasharray="4 4"
            />
            <circle cx={CX - 100} cy={CY} r="4" fill="none" stroke="var(--ink-muted)" strokeWidth="2" />
          </g>
        ) : null}

        {/* Marker, animated over 400ms (instantly final under reduced motion). */}
        <g transform={`rotate(${markerAngle} ${CX} ${CY})`}>
          <line x1={CX - 44} y1={CY} x2={CX - 104} y2={CY} stroke={`url(#${gradientId})`} strokeWidth="3" strokeLinecap="round" />
          <circle cx={CX - 100} cy={CY} r="6" fill="var(--accent)" stroke="var(--surface)" strokeWidth="2" />
        </g>

        <text
          x={CX}
          y={CY - 32}
          textAnchor="middle"
          fill="var(--ink)"
          fontFamily="var(--font-display)"
          fontSize="28"
          fontWeight="700"
          style={{ fontVariantNumeric: "tabular-nums", display: largeNumeral ? "none" : undefined }}
        >
          {lowShown}
          <tspan fill="var(--ink-muted)">–</tspan>
          {highShown}
          <tspan fontSize="16" fill="var(--ink-muted)">
            %
          </tspan>
        </text>
      </svg>

      {largeNumeral ? (
        <span className="cs-bandgauge__numeral" aria-hidden="true">
          {lowShown}
          <span className="cs-bandgauge__dash">–</span>
          {highShown}
          <span className="cs-bandgauge__unit">%</span>
        </span>
      ) : null}
      </div>

      <p className={["cs-bandgauge__range", tooClose ? "cs-bandgauge__range--close" : ""].filter(Boolean).join(" ")}>
        {largeNumeral
          ? tooClose
            ? rangeText
            : sampleSize
              ? t("gauge.sample", { n: sampleSize })
              : rangeText
          : rangeText}
      </p>

      <ul className="cs-bandgauge__legend">
        <li>
          <span className="cs-bandgauge__swatch cs-bandgauge__swatch--unlikely" aria-hidden="true" />
          {t("gauge.unlikely")}
        </li>
        <li>
          <span className="cs-bandgauge__swatch cs-bandgauge__swatch--borderline" aria-hidden="true" />
          {t("gauge.borderline")}
        </li>
        <li>
          <span className="cs-bandgauge__swatch cs-bandgauge__swatch--likely" aria-hidden="true" />
          {t("gauge.likely")}
        </li>
      </ul>

      {explain ? (
        <Popover
          className="cs-bandgauge__explain"
          label={t("gauge.why")}
          title={t("gauge.whyTitle")}
          triggerVariant="ghost"
          triggerSize="sm"
        >
          <p>
            {sampleSize
              ? t("gauge.why1Sample", { n: sampleSize.toLocaleString("en-IN") })
              : t("gauge.why1")}
          </p>
          <p>{t("gauge.why2")}</p>
        </Popover>
      ) : null}
    </div>
  );
}
