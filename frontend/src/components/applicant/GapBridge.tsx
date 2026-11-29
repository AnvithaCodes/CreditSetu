import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Thresholds } from "../../api";
import type { LadderStep } from "../../lib/dashboard";
import type { EstimateRange } from "../../lib/stats";
import { m, presets, useReducedMotionSafe } from "../../motion";

const W = 640;
const H = 192;
const AXIS_Y = 122;
const DOMAIN: [number, number] = [0.55, 0.95];

function x(p: number) {
  const v = Math.min(DOMAIN[1], Math.max(DOMAIN[0], p));
  return 24 + ((v - DOMAIN[0]) / (DOMAIN[1] - DOMAIN[0])) * (W - 48);
}

/**
 * Where an estimate would be "too close to call" for this applicant: any estimate whose range
 * (same widths below and above as now) would touch a policy line.
 */
export function tooCloseZone(range: EstimateRange, t: Thresholds): [number, number] {
  const below = range.estimate - range.low;
  const above = range.high - range.estimate;
  return [Math.min(t.refer, t.approve) - above, Math.max(t.refer, t.approve) + below];
}

/** Whole percentage points from the range's top to the approval line (0 when it is past it). */
export function gapPoints(range: EstimateRange, t: Thresholds): number {
  return Math.max(0, Math.round((t.approve - range.high) * 100));
}

export interface GapBridgeProps {
  range: EstimateRange;
  thresholds: Thresholds;
  whatIf?: EstimateRange | null;
  whatIfProb?: number | null;
  steps?: readonly LadderStep[];
}

/**
 * Bridge Builder: draws the gap to the approval threshold as a bridge across
 * the axis. Each recourse step lays down a plank that animates in, and moving
 * the what-if sliders walks a traveller across the span. Copy stays strictly
 * "would improve your estimate" — never a guarantee or promise.
 */
export function GapBridge({ range, thresholds, whatIf, whatIfProb, steps = [] }: GapBridgeProps) {
  const { t } = useTranslation();
  const reduced = useReducedMotionSafe();
  const [placedSteps, setPlacedSteps] = useState<Record<string, boolean>>({});
  const [zoneLo, zoneHi] = tooCloseZone(range, thresholds);
  const gap = gapPoints(range, thresholds);
  const state = range.low >= thresholds.approve ? "past" : gap === 0 ? "touching" : "gap";

  const startX = x(range.estimate);
  const endX = x(thresholds.approve);
  const hasSpan = endX > startX + 8;
  const spanLeft = Math.min(startX, endX);
  const spanRight = Math.max(startX, endX);
  const spanW = Math.max(24, spanRight - spanLeft);
  const deckY = AXIS_Y - 26;

  // Each recourse step is placed on the bridge by default (user can toggle planks to inspect the span).
  const activeSteps = steps.filter((s) => placedSteps[s.key] !== false);
  const plankCount = Math.max(steps.length, 0);
  const plankW = plankCount > 0 ? Math.max(12, (spanW - (plankCount + 1) * 4) / plankCount) : 0;

  // Traveller walks across the bridge deck as what-if sliders move.
  const travellerProb = whatIfProb ?? whatIf?.estimate ?? range.estimate;
  const travellerX = x(travellerProb);
  const travellerDeltaX = travellerX - startX;
  const hasWhatIfMoved = whatIf !== null && whatIf !== undefined;

  return (
    <figure className="cs-gapbridge" aria-label={t(`improve.gap.${state}`, { points: gap })}>
      <svg className="cs-gapbridge__svg" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
        <defs>
          <pattern id="cs-gap-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line className="cs-gapbridge__hatch" x1="0" y1="0" x2="0" y2="8" />
          </pattern>
        </defs>

        {/* Too-close-to-call zone */}
        <rect
          className="cs-gapbridge__zone"
          x={x(zoneLo)}
          y={AXIS_Y - 66}
          width={Math.max(0, x(zoneHi) - x(zoneLo))}
          height={86}
          fill="url(#cs-gap-hatch)"
        />
        <text className="cs-gapbridge__zone-label" x={(x(zoneLo) + x(zoneHi)) / 2} y={AXIS_Y - 74} textAnchor="middle">
          {t("improve.zone")}
        </text>

        {/* Bridge arch cables & piers spanning current estimate to approval line */}
        {hasSpan ? (
          <g className="cs-gapbridge__bridge" data-bridge-span="open">
            <rect className="cs-gapbridge__pier" x={spanLeft - 3} y={deckY - 12} width={6} height={38} rx={2} />
            <rect className="cs-gapbridge__pier" x={spanRight - 3} y={deckY - 12} width={6} height={38} rx={2} />
            <path
              className="cs-gapbridge__cable"
              d={`M ${spanLeft} ${deckY - 10} Q ${(spanLeft + spanRight) / 2} ${deckY - 48} ${spanRight} ${deckY - 10}`}
            />
            <line className="cs-gapbridge__rail" x1={spanLeft} x2={spanRight} y1={deckY + 7} y2={deckY + 7} />
          </g>
        ) : null}

        {/* Animated recourse planks laying down across the gap */}
        {steps.map((step, i) => {
          const isPlaced = placedSteps[step.key] !== false;
          const px = spanLeft + 4 + i * (plankW + 4);
          return (
            <m.g
              key={step.key}
              className={`cs-gapbridge__plank ${isPlaced ? "cs-gapbridge__plank--on" : "cs-gapbridge__plank--off"}`}
              data-plank={step.key}
              initial={reduced ? false : { opacity: 0, y: -14, scaleX: 0.7 }}
              animate={{ opacity: isPlaced ? 1 : 0.22, y: isPlaced ? 0 : -6, scaleX: isPlaced ? 1 : 0.85 }}
              transition={reduced ? { duration: 0 } : { delay: i * 0.11, duration: 0.32, ease: presets.ease.out }}
              style={{ transformOrigin: `${px + plankW / 2}px ${deckY}px` }}
            >
              <rect x={px} y={deckY} width={Math.max(8, plankW)} height={7} rx={3} />
              <text className="cs-gapbridge__plank-num" x={px + plankW / 2} y={deckY - 5} textAnchor="middle">
                {i + 1}
              </text>
            </m.g>
          );
        })}

        {/* Axis */}
        <line className="cs-gapbridge__axis" x1={24} x2={W - 24} y1={AXIS_Y} y2={AXIS_Y} />

        {/* Policy lines */}
        {[
          { v: thresholds.refer, label: t("improve.reviewLine") },
          { v: thresholds.approve, label: t("improve.approvalLine") },
        ].map((line, i) => (
          <g key={line.label}>
            <line className="cs-gapbridge__policy" x1={x(line.v)} x2={x(line.v)} y1={AXIS_Y - 54} y2={AXIS_Y + 26} />
            <text className="cs-gapbridge__policy-label" x={x(line.v)} y={AXIS_Y + 42 + i * 14} textAnchor="middle">
              {line.label} · {Math.round(line.v * 100)}%
            </text>
          </g>
        ))}

        {/* Current range */}
        <rect className="cs-gapbridge__range" x={x(range.low)} y={AXIS_Y - 9} width={Math.max(4, x(range.high) - x(range.low))} height={18} rx={9} />
        <circle className="cs-gapbridge__estimate" cx={x(range.estimate)} cy={AXIS_Y} r={4} />

        {/* What-if range */}
        {whatIf ? (
          <m.rect
            className="cs-gapbridge__whatif"
            y={AXIS_Y - 15}
            height={30}
            rx={15}
            width={Math.max(4, x(whatIf.high) - x(whatIf.low))}
            initial={false}
            animate={{ x: x(whatIf.low) }}
            transition={reduced ? { duration: 0 } : presets.sharedLayout}
            data-whatif-low={Math.round(whatIf.low * 100)}
          />
        ) : null}

        {/* Traveller walking across the bridge */}
        <m.g
          className={`cs-gapbridge__traveller ${hasWhatIfMoved ? "cs-gapbridge__traveller--moved" : ""}`.trim()}
          data-traveller-x={Math.round(travellerX)}
          initial={false}
          animate={{ x: travellerDeltaX }}
          transition={reduced ? { duration: 0 } : presets.sharedLayout}
        >
          <line className="cs-gapbridge__traveller-stem" x1={startX} x2={startX} y1={deckY - 1} y2={AXIS_Y - 9} />
          <circle className="cs-gapbridge__traveller-body" cx={startX} cy={deckY - 9} r={7} />
          <circle className="cs-gapbridge__traveller-head" cx={startX} cy={deckY - 19} r={3.5} />
        </m.g>
      </svg>

      {steps.length > 0 ? (
        <div className="cs-gapbridge__planks" role="group" aria-label={t("improve.bridgePlanksLabel")}>
          {steps.map((step, i) => {
            const placed = placedSteps[step.key] !== false;
            return (
              <button
                key={step.key}
                type="button"
                className={`cs-gapbridge__plank-chip ${placed ? "cs-gapbridge__plank-chip--on" : ""}`.trim()}
                aria-pressed={placed}
                title={step.sentence}
                onClick={() => setPlacedSteps((curr) => ({ ...curr, [step.key]: curr[step.key] === false }))}
              >
                <span className="cs-gapbridge__plank-badge">{i + 1}</span>
                <span>{step.title}</span>
              </button>
            );
          })}
          <span className="cs-gapbridge__plank-summary">
            {t("improve.planksCount", { n: activeSteps.length, total: steps.length })}
          </span>
        </div>
      ) : null}

      <figcaption className="cs-gapbridge__caption">
        <strong>{t(`improve.gap.${state}`, { points: gap })}</strong> {t("improve.gapNote")}
      </figcaption>
    </figure>
  );
}
