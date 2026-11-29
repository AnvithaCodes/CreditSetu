import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeftRight, GitCompareArrows } from "lucide-react";
import {
  api,
  formatFeature,
  num,
  pct,
  type ApplicantDetail,
  type ApplicantSummary,
  type Decision,
  type FeatureInfo,
  type ScoreResponse,
} from "../../api";
import { Badge, Button, EmptyState, Select, Skeleton } from "../../components/ui";
import { featureDiffs, whyDiffer, type CompareSide, type FeatureDiff } from "../../lib/officer";
import { Crossfade } from "../../motion";
import { caseLabel, parseApplicantId } from "../../lib/ids";

const TONE: Record<Decision, "approve" | "refer" | "reject"> = { APPROVE: "approve", REFER: "refer", REJECT: "reject" };

function caseName(row: { reference: string | null; applicant_id: string }): string {
  return caseLabel(row.reference, row.applicant_id);
}

function latestOf(detail: ApplicantDetail | null): ScoreResponse | null {
  const history = detail?.history ?? [];
  return history.length ? history[history.length - 1] : null;
}

function side(detail: ApplicantDetail, latest: ScoreResponse): CompareSide {
  return {
    name: caseName(detail),
    decision: latest.decision,
    contributions: latest.explanation.contributions.map((c) => ({ feature: c.feature, label: c.label, value: c.value, shap: c.shap })),
  };
}

/** Both cases' inputs on each feature's own range, as two bars that slide (scaleX) on change. */
function FeatureDiffTable({ diffs, ranges, names }: { diffs: FeatureDiff[]; ranges: Map<string, FeatureInfo>; names: [string, string] }) {
  const share = (feature: string, v: number | null, other: number | null) => {
    if (v === null) return 0;
    const info = ranges.get(feature);
    const lo = info ? info.min : Math.min(0, v, other ?? v);
    const hi = info ? info.max : Math.max(v, other ?? v, 1e-9);
    return Math.max(0.02, Math.min(1, (v - lo) / (hi - lo || 1)));
  };
  return (
    <div className="cs-fdiff-wrap" role="region" aria-label="Feature diff" tabIndex={0}>
    <table className="cs-fdiff">
      <caption className="cs-sr-only">Inputs of both cases, feature by feature</caption>
      <thead>
        <tr>
          <th scope="col">Feature</th>
          <th scope="col">{names[0]}</th>
          <th scope="col">{names[1]}</th>
          <th scope="col" className="cs-fdiff__delta-h">
            Effect gap
          </th>
        </tr>
      </thead>
      <tbody>
        {diffs.map((d) => (
          <tr key={d.feature} data-feature={d.feature}>
            <th scope="row">{d.label}</th>
            {([d.a, d.b] as const).map((value, i) => (
              <td key={i} className={`cs-fdiff__cell cs-fdiff__cell--${i ? "b" : "a"}`}>
                <span className="cs-fdiff__value">{value === null ? "—" : formatFeature(d.feature, value)}</span>
                <span className="cs-fdiff__track" aria-hidden="true">
                  <span className="cs-fdiff__bar" style={{ transform: `scaleX(${share(d.feature, value, i ? d.a : d.b)})` }} />
                </span>
              </td>
            ))}
            <td className={`cs-fdiff__delta ${d.delta >= 0 ? "cs-fdiff__delta--b" : "cs-fdiff__delta--a"}`}>
              {d.delta >= 0 ? "+" : "−"}
              {Math.abs(d.delta).toFixed(2)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

const ROW = 30;
const LEFT = 236;
const WIDTH = 900;
const RIGHT = 56;

/**
 * Both SHAP waterfalls on one axis: each row is a factor (same order as the diff), A a
 * filled step and B an outlined step on top of it, both starting from the shared base
 * margin. Steps grow from their start (scaleX); the last row shows each final margin.
 */
function OverlaidWaterfall({
  a,
  b,
  base,
  names,
  order,
}: {
  a: ScoreResponse;
  b: ScoreResponse;
  base: number;
  names: [string, string];
  order: FeatureDiff[];
}) {
  const steps = (r: ScoreResponse) => {
    const by = new Map<string, number>(r.explanation.contributions.map((c) => [c.feature, c.shap]));
    let run = base;
    return order.map((d) => {
      const from = run;
      run += by.get(d.feature) ?? 0;
      return { from, to: run };
    });
  };
  const sa = steps(a);
  const sb = steps(b);
  const ends = [a.explanation.margin, b.explanation.margin];
  const values = [base, ...sa.flatMap((s) => [s.from, s.to]), ...sb.flatMap((s) => [s.from, s.to]), ...ends];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = (hi - lo || 1) * 0.06;
  const x = (v: number) => LEFT + ((v - (lo - pad)) / (hi - lo + 2 * pad)) * (WIDTH - LEFT - RIGHT);
  const height = (order.length + 2) * ROW + 8;

  const bar = (s: { from: number; to: number }, row: number, which: "a" | "b") => {
    const x0 = Math.min(x(s.from), x(s.to));
    const w = Math.max(1, Math.abs(x(s.to) - x(s.from)));
    const y = row * ROW + (which === "a" ? 6 : 13);
    return (
      <rect
        key={`${which}-${row}`}
        className={`cs-owf__bar cs-owf__bar--${which} ${s.to >= s.from ? "cs-owf__bar--up" : "cs-owf__bar--down"}`}
        x={x0}
        y={y}
        width={w}
        height={which === "a" ? 14 : 10}
        rx={2}
      />
    );
  };

  return (
    <figure className="cs-owf">
      <svg viewBox={`0 0 ${WIDTH} ${height}`} role="img" aria-label={`Overlaid SHAP waterfalls for ${names[0]} and ${names[1]}`}>
        <line className="cs-owf__base" x1={x(base)} x2={x(base)} y1={0} y2={height} />
        <text className="cs-owf__label" x={LEFT - 10} y={ROW * 0.65}>
          Base margin {num(base, 2)}
        </text>
        {order.map((d, i) => (
          <g key={d.feature} data-feature={d.feature}>
            <text className="cs-owf__label" x={LEFT - 10} y={(i + 1) * ROW + ROW * 0.65}>
              {d.label}
            </text>
            {bar(sa[i], i + 1, "a")}
            {bar(sb[i], i + 1, "b")}
          </g>
        ))}
        <text className="cs-owf__label cs-owf__label--end" x={LEFT - 10} y={(order.length + 1) * ROW + ROW * 0.65}>
          Final margin
        </text>
        {ends.map((v, i) => {
          // The smaller margin is labelled on its left, the larger on its right: never overlapping.
          const left = v < ends[1 - i] || (v === ends[1 - i] && i === 0);
          return (
            <g key={i} className={`cs-owf__end cs-owf__end--${i ? "b" : "a"}`} transform={`translate(${x(v)} ${(order.length + 1) * ROW + 4})`}>
              <circle r={6} cy={10} />
              <text x={left ? -12 : 12} y={14} className="cs-owf__endtext" textAnchor={left ? "end" : "start"}>
                {num(v, 2)}
              </text>
            </g>
          );
        })}
      </svg>
      <figcaption className="cs-owf__legend">
        <span className="cs-owf__key cs-owf__key--a">{names[0]}</span>
        <span className="cs-owf__key cs-owf__key--b">{names[1]}</span>
        <span className="cs-caption">Contributions in log-odds of the margin, from the same base.</span>
      </figcaption>
    </figure>
  );
}

/**
 * /officer/compare: two cases side by side. Pick them (or arrive with ?a=&b=), then read the
 * feature diff, both waterfalls on one axis, and one sentence on why the decisions differ,
 * all from the two stored explanations.
 */
export function ComparePage() {
  const [params, setParams] = useSearchParams();
  const [rows, setRows] = useState<ApplicantSummary[]>([]);
  const [ranges, setRanges] = useState<Map<string, FeatureInfo>>(new Map());
  const [listState, setListState] = useState<"loading" | "ready" | "error">("loading");
  const [details, setDetails] = useState<Record<string, ApplicantDetail | "error">>({});

  useEffect(() => {
    let alive = true;
    Promise.allSettled([api.applicants(500), api.modelCard()]).then(([list, card]) => {
      if (!alive) return;
      if (list.status === "rejected") return setListState("error");
      setRows(list.value.filter((r) => r.latest));
      if (card.status === "fulfilled") setRanges(new Map(card.value.features.map((f) => [f.feature, f])));
      setListState("ready");
    });
    return () => {
      alive = false;
    };
  }, []);

  const read = (key: "a" | "b") => {
    const v = params.get(key);
    return parseApplicantId(v);
  };
  // Default pair: the first refer next to the first approve (two different outcomes).
  const fallback = useMemo(() => {
    const refer = rows.find((r) => r.latest?.decision === "REFER") ?? rows[0];
    const other = rows.find((r) => r.latest?.decision !== refer?.latest?.decision) ?? rows.find((r) => r !== refer);
    return [refer?.applicant_id ?? null, other?.applicant_id ?? null] as const;
  }, [rows]);
  const aId = read("a") ?? fallback[0];
  const bId = read("b") ?? fallback[1];

  useEffect(() => {
    for (const id of [aId, bId]) {
      if (id === null || details[id]) continue;
      api.applicant(id).then(
        (d) => setDetails((all) => ({ ...all, [id]: d })),
        () => setDetails((all) => ({ ...all, [id]: "error" })),
      );
    }
  }, [aId, bId, details]);

  const choose = (key: "a" | "b", id: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set(key, id);
        const other = key === "a" ? "b" : "a";
        if (!next.get(other) && (key === "a" ? bId : aId) !== null) next.set(other, String(key === "a" ? bId : aId));
        return next;
      },
      { replace: true },
    );
  const swap = () =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (aId !== null && bId !== null) {
          next.set("a", String(bId));
          next.set("b", String(aId));
        }
        return next;
      },
      { replace: true },
    );

  const da = aId !== null ? details[aId] : undefined;
  const db = bId !== null ? details[bId] : undefined;
  const ready = da && db && da !== "error" && db !== "error" ? ([da, db] as const) : null;
  const la = ready ? latestOf(ready[0]) : null;
  const lb = ready ? latestOf(ready[1]) : null;
  const names: [string, string] = ready ? [caseName(ready[0]), caseName(ready[1])] : ["A", "B"];
  const sides = ready && la && lb ? ([side(ready[0], la), side(ready[1], lb)] as const) : null;
  const diffs = sides ? featureDiffs(sides[0], sides[1]) : [];
  const options = rows.map((r) => ({
    value: String(r.applicant_id),
    label: `${caseName(r)} · ${r.latest?.decision ?? ""} · ${pct(r.latest?.probability)}`,
  }));

  return (
    <div className="cs-page cs-compare">
      <header className="cs-page__head">
        <div>
          <p className="cs-eyebrow">Officer · Workspace</p>
          <h1>Compare cases</h1>
          <p className="cs-lede">Two applications side by side: their inputs, both waterfalls on one axis and why the model treated them differently.</p>
        </div>
      </header>

      {listState === "error" ? (
        <EmptyState icon={<GitCompareArrows aria-hidden="true" focusable="false" />} title="Cases did not load" description="The applicant list is unavailable." />
      ) : listState === "loading" ? (
        <Skeleton height={64} />
      ) : rows.length < 2 ? (
        <EmptyState
          icon={<GitCompareArrows aria-hidden="true" focusable="false" />}
          title="Two scored cases needed"
          description="Score at least two applications to compare them."
        />
      ) : (
        <>
          <section className="cs-card cs-compare__pick" aria-label="Pick two cases">
            <Select label="Case A" value={aId === null ? "" : String(aId)} options={options} onChange={(e) => choose("a", e.target.value)} />
            <Button variant="ghost" onClick={swap} aria-label="Swap A and B">
              <ArrowLeftRight aria-hidden="true" focusable="false" size={16} />
            </Button>
            <Select label="Case B" value={bId === null ? "" : String(bId)} options={options} onChange={(e) => choose("b", e.target.value)} />
          </section>

          <Crossfade id={sides ? `ready-${aId}-${bId}` : da === "error" || db === "error" ? "error" : "loading"}>
            {sides && la && lb ? (
              <div className="cs-compare__body">
                <p className="cs-compare__why" data-testid="why-differ">
                  {whyDiffer(sides[0], sides[1])}
                </p>
                <div className="cs-compare__heads">
                  {([[la, ready![0]], [lb, ready![1]]] as const).map(([latest, detail], i) => (
                    <div key={i} className={`cs-card cs-compare__head cs-compare__head--${i ? "b" : "a"}`}>
                      <span className={`cs-owf__key cs-owf__key--${i ? "b" : "a"}`}>{i ? "B" : "A"}</span>
                      <Link className="cs-compare__ref" to={`/officer/queue?case=${detail.applicant_id}`}>
                        {caseName(detail)}
                      </Link>
                      <Badge status={TONE[latest.decision]} />
                      <span className="cs-caption">
                        P(repay) {pct(latest.probability)} · margin {num(latest.explanation.margin, 2)}
                      </span>
                    </div>
                  ))}
                </div>
                <section className="cs-card" aria-labelledby="cmp-diff">
                  <h2 className="cs-tile__title" id="cmp-diff">
                    Feature diff
                  </h2>
                  <FeatureDiffTable diffs={diffs} ranges={ranges} names={names} />
                </section>
                <section className="cs-card" aria-labelledby="cmp-wf">
                  <h2 className="cs-tile__title" id="cmp-wf">
                    Overlaid SHAP waterfalls
                  </h2>
                  <OverlaidWaterfall a={la} b={lb} base={la.explanation.base_value} names={names} order={diffs} />
                </section>
              </div>
            ) : da === "error" || db === "error" ? (
              <EmptyState icon={<GitCompareArrows aria-hidden="true" focusable="false" />} title="A case did not load" description="Pick another case." />
            ) : (
              <div role="status" aria-label="Loading both cases" className="cs-compare__skeleton">
                <Skeleton height={48} />
                <Skeleton height={260} />
              </div>
            )}
          </Crossfade>
        </>
      )}
    </div>
  );
}
