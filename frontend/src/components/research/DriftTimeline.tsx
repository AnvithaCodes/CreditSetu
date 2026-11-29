import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Pause, Play } from "lucide-react";
import { pct } from "../../api";
import type { Quarter } from "../../lib/research";
import { MOTION, useTabVisible } from "../../motion";
import { Button } from "../ui";
import { useWidth } from "./useWidth";

const L = 52;
const R = 16;
const TOP = 16;
const H1 = 200; // predicted / observed panel
const GAP_TOP = H1 + 40;
const H2 = 110; // gap bars panel
const H = GAP_TOP + H2 + 28;

/**
 * Calibration by quarter as a timeline you can play. Top: mean predicted vs observed
 * repayment. Bottom: the gap per quarter against the stated limit (bars past the limit are
 * drawn in the alert colour). Play steps a cursor one quarter per --motion-step and stops at
 * the end; it pauses while the tab is hidden. The cursor moves by transform; quarters ahead of
 * it are dimmed by opacity.
 */
export function DriftTimeline({ quarters, limit }: { quarters: Quarter[]; limit: number | null }) {
  const [index, setIndex] = useState(quarters.length - 1);
  const [playing, setPlaying] = useState(false);
  const visible = useTabVisible();
  const [box, measured] = useWidth<HTMLDivElement>(720);
  const W = Math.max(300, measured);

  useEffect(() => {
    if (!playing || !visible) return;
    if (index >= quarters.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setIndex((i) => i + 1), MOTION.step);
    return () => clearTimeout(timer);
  }, [playing, visible, index, quarters.length]);

  const toggle = () => {
    if (playing) return setPlaying(false);
    if (index >= quarters.length - 1) setIndex(0);
    setPlaying(true);
  };

  const scale = useMemo(() => {
    const vals = quarters.flatMap((q) => [q.predicted, q.observed]);
    const lo = Math.floor((Math.min(...vals) - 0.01) * 50) / 50;
    const hi = Math.ceil((Math.max(...vals) + 0.01) * 50) / 50;
    const gapMax = Math.max(limit ?? 0, ...quarters.map((q) => Math.abs(q.gap))) * 1.15 || 0.05;
    return { lo, hi, gapMax };
  }, [quarters, limit]);
  const every = Math.max(1, Math.ceil(52 / ((W - L - R) / Math.max(1, quarters.length))));
  const step = (W - L - R) / Math.max(1, quarters.length);
  const x = (i: number) => L + step * (i + 0.5);
  const y = (v: number) => TOP + (1 - (v - scale.lo) / (scale.hi - scale.lo)) * (H1 - TOP);
  const zero = GAP_TOP + H2 / 2;
  const gy = (g: number) => (g / scale.gapMax) * (H2 / 2);
  const line = (key: "predicted" | "observed") => quarters.map((q, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(q[key]).toFixed(1)}`).join(" ");

  const testStart = quarters.findIndex((q) => q.split === "test");
  const current = quarters[index];
  const over = quarters.filter((q) => q.alert);
  const ticks = [scale.lo, (scale.lo + scale.hi) / 2, scale.hi];

  if (!current) return null;
  return (
    <figure className="cs-drift" data-chart-settled="true" data-quarter={current.quarter} data-playing={playing ? "true" : "false"}>
      <div ref={box} className="cs-drift__box">
      <svg className="cs-drift__svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Calibration by quarter, ${quarters.length} quarters; ${over.length} over the stated limit`}>
        {testStart > 0 ? (
          <g aria-hidden="true">
            <rect className="cs-drift__future" x={x(testStart) - step / 2} y={TOP - 8} width={W - R - (x(testStart) - step / 2)} height={H - TOP - 20} />
            <text className="cs-drift__zone" x={x(testStart) - step / 2 + 6} y={TOP + 6}>
              held-out future
            </text>
            <text className="cs-drift__zone" x={L + 6} y={TOP + 6}>
              training window
            </text>
          </g>
        ) : null}
        {ticks.map((t) => (
          <g key={t} aria-hidden="true">
            <line className="cs-drift__grid" x1={L} x2={W - R} y1={y(t)} y2={y(t)} />
            <text className="cs-drift__tick" x={L - 8} y={y(t) + 4} textAnchor="end">
              {pct(t, 0)}
            </text>
          </g>
        ))}
        <path className="cs-drift__pred" d={line("predicted")} aria-hidden="true" />
        <path className="cs-drift__obs" d={line("observed")} aria-hidden="true" />
        {quarters.map((q, i) => (
          <g key={q.quarter} className={`cs-drift__q ${i > index ? "cs-drift__q--ahead" : ""}`.trim()} aria-hidden="true">
            <circle className="cs-drift__pt" cx={x(i)} cy={y(q.observed)} r={3.5} />
            <rect
              className={`cs-drift__bar ${q.alert ? "cs-drift__bar--alert" : ""}`.trim()}
              x={x(i) - step * 0.28}
              width={step * 0.56}
              y={q.gap >= 0 ? zero - gy(q.gap) : zero}
              height={Math.max(1, Math.abs(gy(q.gap)))}
              rx={2}
            />
            {i % every === 0 ? (
              <text className="cs-drift__tick" x={x(i)} y={H - 8} textAnchor="middle">
                {q.quarter.replace(/^20/, "’")}
              </text>
            ) : null}
          </g>
        ))}
        <line className="cs-drift__zero" x1={L} x2={W - R} y1={zero} y2={zero} aria-hidden="true" />
        {limit !== null ? (
          <g aria-hidden="true">
            <line className="cs-drift__limit" x1={L} x2={W - R} y1={zero - gy(limit)} y2={zero - gy(limit)} />
            <line className="cs-drift__limit" x1={L} x2={W - R} y1={zero + gy(limit)} y2={zero + gy(limit)} />
            <text className="cs-drift__tick" x={L - 8} y={zero - gy(limit) + 4} textAnchor="end">
              +{(limit * 100).toFixed(0)} pts
            </text>
            <text className="cs-drift__tick" x={L - 8} y={zero + gy(limit) + 4} textAnchor="end">
              −{(limit * 100).toFixed(0)} pts
            </text>
          </g>
        ) : null}
        <text className="cs-drift__axis" x={L} y={GAP_TOP - 10} aria-hidden="true">
          gap: predicted − observed
        </text>
        <g className="cs-drift__cursor" style={{ transform: `translateX(${x(index)}px)` }} aria-hidden="true">
          <line x1={0} x2={0} y1={TOP - 8} y2={H - 22} />
        </g>
      </svg>
      </div>

      <div className="cs-drift__controls">
        <Button variant="secondary" size="sm" onClick={toggle} aria-label={playing ? "Pause the timeline" : "Play the timeline"}>
          {playing ? <Pause aria-hidden="true" focusable="false" size={15} /> : <Play aria-hidden="true" focusable="false" size={15} />}
          {playing ? "Pause" : "Play"}
        </Button>
        <input
          className="cs-drift__range"
          type="range"
          min={0}
          max={quarters.length - 1}
          step={1}
          value={index}
          aria-label="Quarter"
          aria-valuetext={current.quarter}
          onChange={(e) => {
            setPlaying(false);
            setIndex(Number(e.target.value));
          }}
        />
        <span className="cs-drift__now">{current.quarter}</span>
      </div>

      <div className={`cs-drift__readout ${current.alert ? "cs-drift__readout--alert" : ""}`.trim()} role="status" data-alert={current.alert ? "true" : "false"}>
        {current.alert ? <AlertTriangle aria-hidden="true" focusable="false" size={16} /> : null}
        <span>
          <strong>{current.quarter}</strong> ({current.split}, n = {current.n.toLocaleString("en-IN")}): predicted {pct(current.predicted)}, observed{" "}
          {pct(current.observed)}, gap {current.gap >= 0 ? "+" : "−"}
          {(Math.abs(current.gap) * 100).toFixed(1)} pts.{" "}
          {limit === null
            ? "No alert limit is stated on this server."
            : current.alert
              ? `Over the stated ${(limit * 100).toFixed(0)}-pt limit: the model ${current.gap > 0 ? "over-predicts" : "under-predicts"} repayment this quarter.`
              : `Within the stated ${(limit * 100).toFixed(0)}-pt limit.`}
        </span>
      </div>
      <figcaption className="cs-chart__caption">
        Dashed: mean predicted P(repay). Solid: what actually happened.{" "}
        {limit !== null ? `${over.length} of ${quarters.length} quarters are over the ±${(limit * 100).toFixed(0)}-pt limit.` : ""}
      </figcaption>
    </figure>
  );
}
