import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatFeature, type ConstellationPoint, type Decision, type Neighbour } from "../../api";
import { featureLabel } from "../../lib/dashboard";
import { m, presets } from "../../motion";

const W = 600;
const H = 340;
const PAD = 24;

const BAND_CLASS: Record<Decision, string> = { APPROVE: "approve", REFER: "refer", REJECT: "reject" };

export interface ConstellationMapProps {
  points: ConstellationPoint[];
  /** The applicant's own place on the map (from /whatif or /score). */
  position: [number, number] | null;
  neighbours: Neighbour[] | null;
  /** Where the applicant was before a what-if change (dashed ghost). */
  previous?: [number, number] | null;
  className?: string;
  /** Officer wording (the default speaks to the applicant: "You", "you … · them …"). */
  wording?: {
    me: string;
    pair: (you: string, them: string) => string;
    /** Shown under the map; "" shows nothing. */
    hint: string;
    /** The similarity-map caveat under it; "" shows nothing (the page shows it itself). */
    note: string;
    neighbour: (n: number) => string;
    /** The map's accessible name (default: the applicant's own position and neighbours). */
    mapLabel?: (n: number) => string;
  };
}

/**
 * "People like you": the similarity map (GET /api/constellation) with the applicant's dot and
 * the 5 most similar sampled applicants. Hover or focus a neighbour to see how their inputs
 * differ. Neighbours never show a probability: only the band their application fell in and
 * the input differences. A similarity map, not a risk map: distance is not a score.
 */
export function ConstellationMap({ points, position, neighbours, previous, className, wording }: ConstellationMapProps) {
  const { t } = useTranslation();
  const words = wording ?? {
    me: t("people.you"),
    pair: (you: string, them: string) => t("people.youThem", { you, them }),
    hint: t("people.hint"),
    note: t("people.note"),
    neighbour: (n: number) => t("people.neighbour", { n }),
  };
  const [active, setActive] = useState<number | null>(null);

  const scale = useMemo(() => {
    const xs = points.map((p) => p.x).concat(position ? [position[0]] : []);
    const ys = points.map((p) => p.y).concat(position ? [position[1]] : []);
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
    const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
    return {
      x: (v: number) => PAD + ((v - x0) / (x1 - x0 || 1)) * (W - 2 * PAD),
      // The map's y axis points up; the screen's points down.
      y: (v: number) => H - PAD - ((v - y0) / (y1 - y0 || 1)) * (H - 2 * PAD),
    };
  }, [points, position]);

  const near = neighbours ?? [];
  const me = position ? { x: scale.x(position[0]), y: scale.y(position[1]) } : null;
  const ghost = previous && (previous[0] !== position?.[0] || previous[1] !== position?.[1])
    ? { x: scale.x(previous[0]), y: scale.y(previous[1]) }
    : null;
  const shown = active !== null ? near[active] : null;
  const deltas = shown
    ? [...shown.deltas].filter((d) => d.delta !== 0).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 3)
    : [];

  return (
    <div className={`cs-peoplemap ${className ?? ""}`.trim()}>
      <svg
        className="cs-peoplemap__svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={words.mapLabel ? words.mapLabel(points.length) : t("people.mapLabel", { n: points.length })}
      >
        <g className="cs-peoplemap__all" aria-hidden="true">
          {points.map((p) => (
            <circle key={p.id} className={`cs-peoplemap__pt cs-peoplemap__pt--${BAND_CLASS[p.band]}`} cx={scale.x(p.x)} cy={scale.y(p.y)} r={2.2} />
          ))}
        </g>
        {me
          ? near.map((n, i) => (
              <line
                key={`l-${n.id}`}
                className={`cs-peoplemap__link ${active === i ? "cs-peoplemap__link--on" : ""}`.trim()}
                x1={me.x}
                y1={me.y}
                x2={scale.x(n.x)}
                y2={scale.y(n.y)}
                aria-hidden="true"
              />
            ))
          : null}
        {near.map((n, i) => (
          <g
            key={n.id}
            className={`cs-peoplemap__nb ${active === i ? "cs-peoplemap__nb--on" : ""}`.trim()}
            transform={`translate(${scale.x(n.x)} ${scale.y(n.y)})`}
            onPointerEnter={() => setActive(i)}
            onPointerLeave={() => setActive(null)}
            aria-hidden="true"
          >
            <circle className={`cs-peoplemap__nbdot cs-peoplemap__pt--${BAND_CLASS[n.band]}`} r={7} />
            <text className="cs-peoplemap__nbnum" y={4}>
              {i + 1}
            </text>
          </g>
        ))}
        {ghost ? <circle className="cs-peoplemap__ghost" cx={ghost.x} cy={ghost.y} r={9} aria-hidden="true" /> : null}
        {me ? (
          <m.g
            className="cs-peoplemap__me"
            initial={false}
            animate={{ x: me.x, y: me.y }}
            transition={presets.sharedLayout}
            aria-hidden="true"
            data-me-x={me.x.toFixed(1)}
            data-me-y={me.y.toFixed(1)}
          >
            <circle className="cs-peoplemap__halo" r={16} />
            <circle className="cs-peoplemap__dot" r={8} />
            <text className="cs-peoplemap__you" y={-16}>
              {words.me}
            </text>
          </m.g>
        ) : null}
      </svg>

      {near.length || words.hint ? (
      <div className="cs-peoplemap__side">
        <ol className="cs-peoplemap__list" aria-label={t("people.listLabel")}>
          {near.map((n, i) => (
            <li key={n.id}>
              <button
                type="button"
                className="cs-peoplemap__item"
                aria-pressed={active === i}
                onPointerEnter={() => setActive(i)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                onClick={() => setActive(active === i ? null : i)}
              >
                <span className={`cs-peoplemap__badge cs-peoplemap__badge--${BAND_CLASS[n.band]}`} aria-hidden="true">
                  {i + 1}
                </span>
                {words.neighbour(i + 1)}
                <span className="cs-peoplemap__band">{t(`people.band.${BAND_CLASS[n.band]}`)}</span>
              </button>
            </li>
          ))}
        </ol>
        <div className="cs-peoplemap__deltas" role="status">
          {shown ? (
            <>
              <p className="cs-peoplemap__deltas-title">{t("people.differs", { n: (active ?? 0) + 1 })}</p>
              {deltas.length ? (
                <ul>
                  {deltas.map((d) => (
                    <li key={d.feature}>
                      <span className="cs-peoplemap__dlabel">{featureLabel(d.feature, d.label)}</span>
                      <span>
                        {words.pair(formatFeature(d.feature, d.applicant), formatFeature(d.feature, d.neighbour))}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{t("people.same")}</p>
              )}
            </>
          ) : (
            words.hint ? <p className="cs-peoplemap__hint">{words.hint}</p> : null
          )}
        </div>
      </div>
      ) : null}
      {words.note ? <p className="cs-peoplemap__note">{words.note}</p> : null}
    </div>
  );
}
