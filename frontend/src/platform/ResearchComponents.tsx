import { ReactNode, useEffect, useState } from "react";
import {
  Contribution, Decision, DECISION_TEXT, FeatureInfo, Features, FEATURE_KEYS, formatFeature, pct, Recourse, Thresholds,
} from "./researchApi";

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fn()
      .then((d) => alive && (setData(d), setError(null)))
      .catch((e: Error) => alive && setError(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, loading, setData };
}

export function DecisionBadge({ decision, large }: { decision: Decision; large?: boolean }) {
  return (
    <span className={`badge ${decision} ${large ? "badge-lg" : ""}`}>
      <span className="dot" aria-hidden />
      {DECISION_TEXT[decision]}
    </span>
  );
}

export function Stat({ label, value, ci, title }: { label: string; value: ReactNode; ci?: ReactNode; title?: string }) {
  return (
    <div className="stat" title={title}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
      {ci && <span className="ci">{ci}</span>}
    </div>
  );
}

/** Probability on a strip coloured by the policy's three zones, zoomed to the score range. */
export function ProbabilityBar({ p, thresholds, ghost }: { p: number; thresholds: Thresholds; ghost?: number | null }) {
  const lo = Math.min(0.55, p - 0.03, ghost ?? 1);
  const hi = Math.max(0.95, p + 0.03, ghost ?? 0);
  const pos = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const w = (a: number, b: number) => `${((b - a) / (hi - lo)) * 100}%`;
  return (
    <div className="pbar" role="img" aria-label={`Probability of repayment ${pct(p)}`}>
      <div className="pbar-track">
        <div className="pbar-zone REJECT" style={{ width: w(lo, thresholds.refer) }} />
        <div className="pbar-zone REFER" style={{ width: w(thresholds.refer, thresholds.approve) }} />
        <div className="pbar-zone APPROVE" style={{ flex: 1 }} />
      </div>
      <div className="pbar-tick left" style={{ left: pos(thresholds.refer) }}><span>refer ≥ {pct(thresholds.refer)}</span></div>
      <div className="pbar-tick right" style={{ left: pos(thresholds.approve) }}><span>approve ≥ {pct(thresholds.approve)}</span></div>
      {ghost !== undefined && ghost !== null && (
        <div className="pbar-marker ghost" style={{ left: pos(ghost) }}><span>{pct(ghost)}</span></div>
      )}
      <div className="pbar-marker" style={{ left: pos(p) }}><span>{pct(p)}</span></div>
    </div>
  );
}

/** Diverging SHAP bars around zero, in log-odds (units always labelled). */
export function Contributions({ items, units, compact }: { items: Contribution[]; units: string; compact?: boolean }) {
  const max = Math.max(...items.map((c) => Math.abs(c.shap)), 1e-6);
  return (
    <div>
      {items.map((c) => (
        <div className="contrib" key={c.feature} title={`${c.label}: ${c.shap >= 0 ? "+" : ""}${c.shap.toFixed(3)} ${units}`}>
          <div className="name">
            {c.label}
            {!compact && <small>{formatFeature(c.feature, c.value)}</small>}
          </div>
          <div className="bar-area">
            <div className="axis" />
            <div className={`bar ${c.effect}`} style={{ width: `${(Math.abs(c.shap) / max) * 50}%` }} />
          </div>
          <div className="val">{c.shap >= 0 ? "+" : "−"}{Math.abs(c.shap).toFixed(3)}</div>
        </div>
      ))}
      <div className="row faint" style={{ marginTop: 8, justifyContent: "space-between" }}>
        <span>◀ lowers repayment likelihood</span>
        <span>raises ▶</span>
      </div>
      <p className="faint" style={{ marginTop: 4 }}>Units: {units}. Signs and ranking carry over to P(repay); magnitudes are not probability points.</p>
    </div>
  );
}

export function RecourseSteps({ recourse, audience }: { recourse: Recourse; audience: "officer" | "applicant" }) {
  if (recourse.status === "not_applicable")
    return <p className="muted">{audience === "applicant" ? "No changes needed: this application meets the approval threshold." : "Approved: recourse not applicable."}</p>;
  if (recourse.status === "infeasible")
    return (
      <div className="callout warn">
        {audience === "applicant"
          ? "We couldn't find a realistic set of up to three changes that would lead to approval right now. A loan officer will review your application."
          : `No valid recourse within the realism caps (≤ ${recourse.max_features} features, improving direction only).`}
        {recourse.max_reachable_probability != null && audience === "officer" && (
          <> Best reachable with every actionable feature at its cap: {pct(recourse.max_reachable_probability)} (target {pct(recourse.target)}).</>
        )}
      </div>
    );
  return (
    <div className="stack" style={{ gap: 10 }}>
      {recourse.changes.map((c, i) => (
        <div className="step" key={c.feature}>
          <div className="step-num">{i + 1}</div>
          <div>
            <div style={{ fontWeight: 550 }}>{c.plain_text}</div>
            {audience === "officer" && (
              <div className="from-to">{c.feature}: {c.current.toFixed(3)} → {c.suggested.toFixed(3)} · cost {c.cost?.toFixed(3)}</div>
            )}
          </div>
        </div>
      ))}
      <p className="faint">
        Together these would move the estimate from {pct(recourse.current_probability)} to {pct(recourse.new_probability)}
        {audience === "officer" && <> (total cost {recourse.cost?.toFixed(3)}, independently validated)</>}. These are changes to measured
        behaviour, not guaranteed actions. Which real-world steps produce them is not modelled.
      </p>
    </div>
  );
}

export function FeatureForm({
  catalog, value, onChange,
}: { catalog: FeatureInfo[]; value: Features; onChange: (f: Features) => void }) {
  const info = (k: string) => catalog.find((c) => c.feature === k)!;
  const keys = [...FEATURE_KEYS, "age"] as const;
  return (
    <div>
      {keys.map((k) => {
        const f = info(k);
        if (!f) return null;
        const step = f.max - f.min > 1000 ? 500 : f.max - f.min > 20 ? 1 : 0.01;
        return (
          <div className="field" key={k}>
            <label htmlFor={k}>
              <span>{f.label}</span>
              <span className="unit">{f.unit}</span>
            </label>
            <input
              id={k} type="number" min={f.min} max={f.max} step={step}
              value={value[k as keyof Features] ?? ""}
              onChange={(e) => onChange({ ...value, [k]: e.target.value === "" ? (k === "age" ? null : NaN) : Number(e.target.value) })}
            />
            <span className="hint">
              {f.min.toLocaleString("en-IN")} – {f.max.toLocaleString("en-IN")}
              {!f.actionable && " · immutable"}
              {k === "age" && " · context only, not used by the model"}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function Loading({ what = "Loading" }: { what?: string }) {
  return <div className="skeleton">{what}…</div>;
}

export function ErrorBox({ error }: { error: string }) {
  return <div className="error">{error}</div>;
}
