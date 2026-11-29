import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { pct } from "../../api";
import { binAt, binSentence, type Bin } from "../../lib/research";
import { useWidth } from "./useWidth";

const L = 52;
const R = 20;
const T = 16;
const B = 44;

/**
 * Reliability diagram with a "what does 70% mean?" scrubber. Drag along the chart (or focus
 * the handle and use the arrow keys): the scrubber snaps to a real bin of the served
 * calibrator on the held-out future and says, in words, how many of those applicants repaid.
 * The marker moves by transform only.
 */
export function ReliabilityScrubber({ bins, start = 0.7 }: { bins: Bin[]; start?: number }) {
  const [index, setIndex] = useState(() => {
    const bin = binAt(bins, start);
    return bin ? bins.indexOf(bin) : 0;
  });
  const svg = useRef<SVGSVGElement>(null);
  const [box, measured] = useWidth<HTMLDivElement>(560);
  const W = Math.max(280, Math.min(640, measured));
  const H = Math.round(Math.min(380, Math.max(260, W * 0.66)));
  const dragging = useRef(false);

  const { lo, hi, ticks } = useMemo(() => {
    const vals = bins.flatMap((b) => [b.predicted, b.observed]);
    const l = Math.floor((Math.min(...vals) - 0.02) * 20) / 20;
    const h = Math.ceil((Math.max(...vals) + 0.02) * 20) / 20;
    const t: number[] = [];
    for (let v = l; v <= h + 1e-9; v += 0.05) t.push(Number(v.toFixed(2)));
    return { lo: l, hi: h, ticks: t };
  }, [bins]);
  const tickEvery = W < 420 ? 2 : 1;
  const x = (v: number) => L + ((v - lo) / (hi - lo)) * (W - L - R);
  const y = (v: number) => H - B - ((v - lo) / (hi - lo)) * (H - T - B);

  const bin = bins[index];
  const path = bins.map((b, i) => `${i ? "L" : "M"}${x(b.predicted).toFixed(1)} ${y(b.observed).toFixed(1)}`).join(" ");
  const gap = bin ? bin.predicted - bin.observed : 0;

  function pick(clientX: number) {
    const el = svg.current;
    const ctm = el?.getScreenCTM();
    if (!el || !ctm) return;
    const point = new DOMPoint(clientX, 0).matrixTransform(ctm.inverse());
    const p = lo + ((point.x - L) / (W - L - R)) * (hi - lo);
    const next = binAt(bins, p);
    if (next) setIndex(bins.indexOf(next));
  }

  const onDown = (e: PointerEvent<SVGRectElement>) => {
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    pick(e.clientX);
  };
  const onMove = (e: PointerEvent<SVGRectElement>) => {
    if (dragging.current) pick(e.clientX);
  };
  const onUp = () => {
    dragging.current = false;
  };
  const onKey = (e: KeyboardEvent<SVGGElement>) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 };
    if (step[e.key]) {
      e.preventDefault();
      setIndex((i) => Math.max(0, Math.min(bins.length - 1, i + step[e.key])));
    } else if (e.key === "Home") {
      e.preventDefault();
      setIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setIndex(bins.length - 1);
    }
  };

  if (!bin) return null;
  return (
    <figure className="cs-scrub" data-chart-settled="true" data-bin={index}>
      <div ref={box} className="cs-scrub__box">
      <svg ref={svg} className="cs-scrub__svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-labelledby="scrub-title">
        <title id="scrub-title">Reliability of the served score: predicted against observed repayment, ten bins</title>
        {ticks.map((t, i) => (
          <g key={t} className={`cs-scrub__grid ${i % tickEvery ? "cs-scrub__grid--quiet" : ""}`.trim()} aria-hidden="true">
            <line x1={x(t)} x2={x(t)} y1={T} y2={H - B} />
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} />
            <text className="cs-scrub__tick" x={x(t)} y={H - B + 18} textAnchor="middle">
              {Math.round(t * 100)}%
            </text>
            <text className="cs-scrub__tick" x={L - 8} y={y(t) + 4} textAnchor="end">
              {Math.round(t * 100)}%
            </text>
          </g>
        ))}
        <text className="cs-scrub__axis" x={(L + W - R) / 2} y={H - 6} textAnchor="middle" aria-hidden="true">
          the model said (mean predicted P(repay))
        </text>
        <line className="cs-scrub__diag" x1={x(lo)} y1={y(lo)} x2={x(hi)} y2={y(hi)} aria-hidden="true" />
        <path className="cs-scrub__line" d={path} aria-hidden="true" />
        {bins.map((b, i) => (
          <circle key={b.predicted} className={`cs-scrub__dot ${i === index ? "cs-scrub__dot--on" : ""}`.trim()} cx={x(b.predicted)} cy={y(b.observed)} r={5} aria-hidden="true" />
        ))}

        {/* The scrubber: a vertical guide and a marker, moved by transform. */}
        <g className="cs-scrub__guide" style={{ transform: `translateX(${x(bin.predicted)}px)` }} aria-hidden="true">
          <line x1={0} x2={0} y1={T} y2={H - B} />
        </g>
        <g className="cs-scrub__marker" style={{ transform: `translate(${x(bin.predicted)}px, ${y(bin.observed)}px)` }} aria-hidden="true">
          <circle r={11} className="cs-scrub__halo" />
          <circle r={6} className="cs-scrub__core" />
        </g>
        <rect
          className="cs-scrub__hit"
          x={L}
          y={T}
          width={W - L - R}
          height={H - T - B}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          aria-hidden="true"
        />
        <g
          className="cs-scrub__handle"
          role="slider"
          tabIndex={0}
          aria-label="What does this percentage mean? Use the arrow keys to move between score bands"
          aria-valuemin={0}
          aria-valuemax={bins.length - 1}
          aria-valuenow={index}
          aria-valuetext={binSentence(bin)}
          onKeyDown={onKey}
          style={{ transform: `translateX(${x(bin.predicted)}px)` }}
        >
          <rect x={-14} y={H - B - 14} width={28} height={28} rx={14} />
          <path d={`M -4 ${H - B - 4} L -8 ${H - B} L -4 ${H - B + 4} M 4 ${H - B - 4} L 8 ${H - B} L 4 ${H - B + 4}`} />
        </g>
      </svg>
      </div>
      <div className="cs-scrub__readout" aria-live="polite">
        <p className="cs-scrub__big">
          <span>Said {pct(bin.predicted, 0)}</span>
          <span aria-hidden="true">→</span>
          <span>{pct(bin.observed)} repaid</span>
        </p>
        <p className="cs-scrub__sentence">{binSentence(bin)}</p>
        <p className={`cs-scrub__gap cs-scrub__gap--${Math.abs(gap) < 0.01 ? "ok" : gap > 0 ? "over" : "under"}`}>
          {Math.abs(gap) < 0.01
            ? "On the diagonal: the score kept its promise for this band."
            : gap > 0
              ? `Over-optimistic by ${(gap * 100).toFixed(1)} pts: fewer repaid than the score said.`
              : `Cautious by ${(-gap * 100).toFixed(1)} pts: more repaid than the score said.`}
        </p>
      </div>
      <figcaption className="cs-chart__caption">
        Drag across the chart or use the arrow keys. Points on the dashed diagonal mean the score kept its promise for that band.
      </figcaption>
    </figure>
  );
}
