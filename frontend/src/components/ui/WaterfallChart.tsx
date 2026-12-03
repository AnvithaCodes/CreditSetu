import { useEffect, useRef, type CSSProperties } from "react";
import { CHART_SETTLED, useSequence } from "../../motion";

export interface WaterfallContribution {
  /** Plain-English factor name, never a model key. */
  label: string;
  /** Signed contribution in the chart's units; positive raises the result. */
  points: number;
}

export interface WaterfallChartProps {
  contributions: WaterfallContribution[];
  /** Baseline the contributions are applied to (e.g. the model's average margin). */
  start?: number;
  caption?: string;
  /** Plain words for the baseline and final rows. */
  startLabel?: string;
  endLabel?: string;
  /** Formats every number the chart prints (defaults to two decimals). */
  format?: (value: number) => string;
  /** More factors than this are folded into one "Other factors" step. */
  maxSteps?: number;
  /** Words for translated pages. */
  words?: { raises: string; lowers: string; other: (count: number) => string };
}

type Step =
  | { kind: "total"; label: string; value: number }
  | { kind: "delta"; label: string; from: number; to: number; delta: number };

const defaultFormat = (value: number) => value.toFixed(2);
const defaultWords = { raises: "raises", lowers: "lowers", other: (count: number) => `Other factors (${count})` };

/** Ticks at round numbers across [lo, hi]. */
function niceTicks(lo: number, hi: number, target = 4): number[] {
  const span = hi - lo || 1;
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((m) => m >= raw) ?? raw;
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) ticks.push(Number(t.toFixed(10)));
  return ticks;
}

/**
 * A true waterfall: the baseline, one floating bar per signed contribution
 * (each starting where the previous one ended, joined by a connector), and
 * the final value. Labels are plain words ("raises 0.25", "lowers 0.16"),
 * never colour alone, and the whole chart is mirrored in a screen-reader list.
 *
 * Bars draw in one after another (transform + opacity only, inside the 400ms
 * UI budget via src/motion). `data-state` on the figure goes
 * "idle" → "running" → "ready" and `data-waterfall-ready="true"` marks the
 * settled chart, so tests and screenshots can wait for it. Reduced motion
 * renders the settled chart immediately; a hidden tab defers the draw-in.
 */
export function WaterfallChart({
  contributions,
  start = 0,
  caption = "What moved this score",
  startLabel = "Starting point (average applicant)",
  endLabel = "Final result (this applicant)",
  format = defaultFormat,
  maxSteps = 8,
  words = defaultWords,
}: WaterfallChartProps) {
  // Largest effects first; fold the long tail into one honest "Other" step.
  const sorted = [...contributions].sort((a, b) => Math.abs(b.points) - Math.abs(a.points));
  const shown = sorted.length > maxSteps ? sorted.slice(0, maxSteps - 1) : sorted;
  const rest = sorted.slice(shown.length);
  const items =
    rest.length > 0
      ? [
          ...shown,
          {
            label: words.other(rest.length),
            points: rest.reduce((sum, c) => sum + c.points, 0),
          },
        ]
      : shown;

  let running = start;
  const steps: Step[] = [{ kind: "total", label: startLabel, value: start }];
  for (const item of items) {
    const next = running + item.points;
    steps.push({ kind: "delta", label: item.label, from: running, to: next, delta: item.points });
    running = next;
  }
  steps.push({ kind: "total", label: endLabel, value: running });

  const values = steps.flatMap((s) => (s.kind === "total" ? [s.value] : [s.from, s.to]));
  const rawLo = Math.min(...values);
  const rawHi = Math.max(...values);
  const pad = (rawHi - rawLo || Math.abs(rawHi) || 1) * 0.08;
  const lo = rawLo - pad;
  const hi = rawHi + pad;
  const toPct = (v: number) => ((v - lo) / (hi - lo)) * 100;
  const ticks = niceTicks(lo, hi);

  const key = steps.map((s) => (s.kind === "total" ? s.value : s.delta)).join("|");
  const seq = useSequence(key, steps.length);
  const ready = seq.phase === "done";
  const figure = useRef<HTMLElement>(null);
  useEffect(() => {
    // Same contract as ChartReveal: a bubbling "cs:chart-settled" once the draw-in ends.
    if (ready) figure.current?.dispatchEvent(new CustomEvent(CHART_SETTLED, { bubbles: true }));
  }, [ready, key]);

  const describe = (step: Step) =>
    step.kind === "total"
      ? `${step.label}: ${format(step.value)}`
      : `${step.label}: ${step.delta >= 0 ? words.raises : words.lowers} ${format(Math.abs(step.delta))}, ${format(step.to)}`;

  return (
    <figure
      ref={figure}
      className="cs-waterfall"
      data-chart-settled={ready ? "true" : "false"}
      data-state={seq.phase === "done" ? "ready" : seq.phase}
      data-waterfall-ready={ready ? "true" : "false"}
      style={{ "--wf-stagger": `${seq.stagger}ms` } as CSSProperties}
    >
      <figcaption className="cs-waterfall__caption">{caption}</figcaption>

      <div className="cs-waterfall__plot" aria-hidden="true">
        <span className="cs-waterfall__axis">
          {ticks.map((t) => (
            <span
              key={t}
              className={[
                "cs-waterfall__tick",
                toPct(t) < 8 ? "cs-waterfall__tick--start" : "",
                toPct(t) > 92 ? "cs-waterfall__tick--end" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              style={{ left: `${toPct(t)}%` }}
            >
              {format(t)}
            </span>
          ))}
        </span>

        <ol className="cs-waterfall__rows">
          {steps.map((step, i) => {
            const isTotal = step.kind === "total";
            const up = !isTotal && step.delta >= 0;
            const left = isTotal ? toPct(step.value) : toPct(Math.min(step.from, step.to));
            const width = isTotal ? 0 : toPct(Math.max(step.from, step.to)) - left;
            const tone = isTotal ? "total" : up ? "up" : "down";
            return (
              <li key={`${i}-${step.label}`} className={`cs-waterfall__row cs-waterfall__row--${tone}`}>
                <span className="cs-waterfall__label">{step.label}</span>
                <span className="cs-waterfall__track">
                  {ticks.map((t) => (
                    <span key={t} className="cs-waterfall__grid" style={{ left: `${toPct(t)}%` }} />
                  ))}
                  {isTotal ? (
                    <span className="cs-waterfall__guide" style={{ left: `${left}%` }} />
                  ) : null}
                  {i > 0 ? (
                    <span
                      className="cs-waterfall__link"
                      style={{ left: `${toPct(isTotal ? step.value : step.from)}%` }}
                    />
                  ) : null}
                  <span
                    className={[
                      "cs-waterfall__bar",
                      `cs-waterfall__bar--${tone}`,
                      seq.phase === "idle" ? "cs-waterfall__bar--hidden" : "",
                      seq.phase === "running" ? "cs-waterfall__bar--draw" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={
                      {
                        left: `${left}%`,
                        width: isTotal ? undefined : `${width}%`,
                        "--i": i,
                      } as CSSProperties
                    }
                    onAnimationEnd={i === steps.length - 1 ? seq.finish : undefined}
                  />
                </span>
                <span className="cs-waterfall__value">
                  {isTotal ? (
                    format(step.value)
                  ) : (
                    <>
                      <span className="cs-waterfall__verb">{up ? words.raises : words.lowers}</span>{" "}
                      {format(Math.abs(step.delta))}
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      </div>

      <ul className="cs-sr-only">
        {steps.map((step, i) => (
          <li key={`${i}-${step.label}`}>{describe(step)}</li>
        ))}
      </ul>
    </figure>
  );
}
