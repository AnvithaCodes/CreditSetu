import { useMemo, useState } from "react";
import {
  CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis,
} from "recharts";
import { api, CI, ClaimRow, ModelCard, num, pct, Results } from "./researchApi";
import { ErrorBox, Loading, Stat, useAsync } from "./ResearchComponents";

const ciText = (c?: CI, d = 3) => (c ? `95% CI [${c.lo.toFixed(d)}, ${c.hi.toFixed(d)}]` : undefined);
const ms = (m?: { mean: number; sd: number }, d = 3) => (m ? `${m.mean.toFixed(d)} ± ${m.sd.toFixed(d)}` : "—");

export function ResearchPage({ card }: { card: ModelCard }) {
  const [tab, setTab] = useState<"model" | "experiments" | "real" | "claims" | "limits">("model");
  const results = useAsync(() => api.results(), []);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Model & research</h1>
          <p>What the served model is, how well it does on the held-out future, and every experiment from the five-strand protocol, all with uncertainty and all on synthetic data.</p>
        </div>
      </div>
      <div className="tabs" role="tablist">
        {([["model", "Served model"], ["experiments", "Experiments A–E"], ["real", "Real-data check"], ["claims", "Claims check"], ["limits", "Limitations"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === "model" && <ServedModel card={card} />}
      {tab === "experiments" && (results.loading ? <Loading what="Loading experiment results" /> : results.error ? <ErrorBox error={results.error} /> : <Experiments r={results.data} />)}
      {tab === "real" && (results.loading ? <Loading what="Loading results" /> : results.error ? <ErrorBox error={results.error} /> : <RealData r={results.data} />)}
      {tab === "claims" && <Claims />}
      {tab === "limits" && (
        <div className="card">
          <h2>What this prototype does not show</h2>
          <ul className="list-plain" style={{ marginTop: 10 }}>{card.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

function ServedModel({ card }: { card: ModelCard }) {
  const m = card.test_metrics;
  const ci = m.ci95_block_bootstrap;
  const rows = card.threshold_sensitivity;
  const servedIdx = useMemo(() => {
    let best = 0;
    rows.forEach((r, i) => { if (Math.abs(r.threshold - card.thresholds.approve) < Math.abs(rows[best].threshold - card.thresholds.approve)) best = i; });
    return best;
  }, [rows, card.thresholds.approve]);
  const [idx, setIdx] = useState(servedIdx);
  const sel = rows[idx];
  const reliability = card.reliability.bins.map((b) => ({ x: b.mean_predicted, y: b.observed, n: b.n }));
  const lo = Math.min(...reliability.map((r) => Math.min(r.x, r.y))) - 0.02;
  const hi = Math.max(...reliability.map((r) => Math.max(r.x, r.y))) + 0.02;

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head">
          <h2>Held-out future performance</h2>
          <span className="sub">test period {m.test_period[0]} → {m.test_period[1]} · n = {m.n_test.toLocaleString()} · moving-block bootstrap</span>
        </div>
        <div className="grid grid-4">
          <Stat label="AUC" value={num(m.point.auc)} ci={`${ciText(ci.auc)} · ceiling ${num(m.ceiling_auc)}`} />
          <Stat label="Brier skill" value={`${(m.point.brier_skill * 100).toFixed(1)}%`} ci={ciText(ci.brier_skill, 4)} title="Improvement in Brier score over always predicting the training base rate" />
          <Stat label="Calibration slope" value={num(m.point.cal_slope, 2)} ci={`${ciText(ci.cal_slope, 2)} · ideal 1`} />
          <Stat label="Calibration-in-the-large" value={num(m.point.cal_intercept, 2)} ci={`${ciText(ci.cal_intercept, 2)} · ideal 0`} title="Negative: the model over-predicts repayment on later applicants (temporal drift)" />
        </div>
        <p className="faint" style={{ marginTop: 12 }}>
          {card.model.family}; {card.model.calibration}. Trained on {m.n_train.toLocaleString()} embargoed applications;
          base repayment {pct(m.train_base_repay_rate)} in training vs {pct(m.test_repay_rate)} in the test period. The negative intercept is the drift finding:
          conditions worsen over time and a calibrator fit on the past over-predicts the future.
        </p>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <h2>Decision policy sensitivity</h2>
            <span className="sub">illustrative thresholds, not optimal ones</span>
          </div>
          <div className="field">
            <label htmlFor="thr"><span>Approve threshold</span><span className="mono">{pct(sel.threshold, 2)}{idx === servedIdx ? " (≈ served)" : ""}</span></label>
            <input id="thr" type="range" min={0} max={rows.length - 1} step={1} value={idx} onChange={(e) => setIdx(Number(e.target.value))} />
          </div>
          <div className="grid grid-3" style={{ marginBottom: 12 }}>
            <Stat label="Approved" value={pct(sel.approval_rate)} />
            <Stat label="Default among approved" value={pct(sel.default_rate_approved)} />
            <Stat label="Good payers declined" value={pct(sel.good_payers_declined)} />
          </div>
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={rows} margin={{ top: 8, right: 12, bottom: 4, left: -8 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="threshold" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(v) => pct(v, 0)} />
              <YAxis domain={[0, 1]} tickFormatter={(v) => pct(v, 0)} />
              <Tooltip formatter={(v: number) => pct(v)} labelFormatter={(v: number) => `threshold ${pct(v, 2)}`} />
              <Legend />
              <ReferenceLine x={sel.threshold} stroke="var(--text-3)" strokeDasharray="4 3" />
              <Line isAnimationActive={false} type="monotone" dataKey="approval_rate" name="Approved" stroke="var(--chart-1)" dot={false} strokeWidth={2} />
              <Line isAnimationActive={false} type="monotone" dataKey="default_rate_approved" name="Default among approved" stroke="var(--chart-2)" dot={false} strokeWidth={2} />
              <Line isAnimationActive={false} type="monotone" dataKey="good_payers_declined" name="Good payers declined" stroke="var(--chart-3)" dot={false} strokeWidth={2} />
            </LineChart>
          </ResponsiveContainer>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>Reliability on the held-out future</h2>
            <span className="sub">decile bins of the served score</span>
          </div>
          <ResponsiveContainer width="100%" height={300}>
            <ScatterChart margin={{ top: 8, right: 12, bottom: 16, left: -8 }}>
              <CartesianGrid />
              <XAxis type="number" dataKey="x" name="Mean predicted" domain={[lo, hi]} tickFormatter={(v) => pct(v, 0)}
                label={{ value: "mean predicted P(repay)", position: "insideBottom", offset: -8, fontSize: 12 }} />
              <YAxis type="number" dataKey="y" name="Observed" domain={[lo, hi]} tickFormatter={(v) => pct(v, 0)} />
              <ZAxis dataKey="n" range={[60, 60]} name="Applicants" />
              <Tooltip formatter={(v: number, name: string) => (name === "Applicants" ? v : pct(v))} />
              <ReferenceLine segment={[{ x: lo, y: lo }, { x: hi, y: hi }]} stroke="var(--text-3)" strokeDasharray="4 4" />
              <Scatter isAnimationActive={false} data={reliability} fill="var(--chart-1)" line={{ stroke: "var(--chart-1)", strokeWidth: 2 }} name="Served model" />
            </ScatterChart>
          </ResponsiveContainer>
          <p className="faint">Points below the dashed diagonal mean the model predicted more repayment than happened.</p>
        </div>
      </div>

      <div className="card">
        <h2 style={{ marginBottom: 10 }}>Model card</h2>
        <div className="table-wrap">
          <table>
            <tbody>
              <tr><td>Version</td><td className="mono">{card.model_version}</td></tr>
              <tr><td>Trained</td><td>{new Date(card.trained_at).toLocaleString()}</td></tr>
              <tr><td>Decision rule</td><td>{card.decision_policy.rule}</td></tr>
              <tr><td>Threshold derivation</td><td style={{ whiteSpace: "normal" }}>{card.decision_policy.derivation}</td></tr>
              <tr><td>Hyperparameters</td><td className="mono" style={{ whiteSpace: "normal" }}>{JSON.stringify(card.model.hyperparameters)}</td></tr>
              <tr><td>Tuning</td><td>{card.model.tuning}</td></tr>
              <tr><td>Synthetic world</td><td className="mono" style={{ whiteSpace: "normal" }}>{JSON.stringify(card.generation_params)}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function Experiments({ r }: { r: Results }) {
  const signals = ["weak", "medium", "strong"];
  return (
    <div className="stack">
      {r.meta?.quick && <div className="callout warn">These are QUICK-mode results (fewer seeds). Run <code>python -m src.experiments</code> for the full protocol.</div>}

      <div className="card">
        <div className="card-head"><h2>A · Model family (ranking)</h2><span className="sub">held-out AUC, mean ± sd over seeds</span></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Model</th><th className="num">AUC</th><th className="num">KS</th><th className="num">AUC − LR</th><th className="num">Beats LR</th></tr></thead>
          <tbody>{Object.entries(r.A).map(([k, v]: [string, any]) => (
            <tr key={k} className={k.includes("served") ? "highlight" : ""}><td>{k}</td><td className="num">{ms(v.auc)}</td><td className="num">{ms(v.ks)}</td>
              <td className="num">{v.auc_minus_lr.mean >= 0 ? "+" : ""}{v.auc_minus_lr.mean.toFixed(4)}</td><td className="num">{v.auc_minus_lr.wins_vs_lr}/{v.auc_minus_lr.n}</td></tr>
          ))}</tbody>
        </table></div>
        <p className="faint" style={{ marginTop: 8 }}>The synthetic outcome is near-linear, so logistic regression sits at the ceiling. That is reported as found. Model choice rests on the real-data literature.</p>
      </div>

      <div className="card">
        <div className="card-head"><h2>B · Calibration × signal strength (RQ1, RQ2)</h2><span className="sub">mean ± sd over seeds</span></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Signal</th><th>Method</th><th className="num">AUC</th><th className="num">Brier skill</th><th className="num">ECE</th><th className="num">Slope</th><th className="num">Intercept</th></tr></thead>
          <tbody>{signals.flatMap((s) => Object.entries(r.B.by_signal[s]).map(([k, v]: [string, any]) => (
            <tr key={s + k} className={k.includes("[served]") ? "highlight" : ""}><td>{s}</td><td>{k}</td><td className="num">{ms(v.auc)}</td><td className="num">{ms(v.brier_skill, 4)}</td>
              <td className="num">{ms(v.ece)}</td><td className="num">{ms(v.cal_slope, 2)}</td><td className="num">{ms(v.cal_intercept, 2)}</td></tr>
          )))}</tbody>
        </table></div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>Leakage check: chronological vs random split</h2>
          <table>
            <thead><tr><th>Split</th><th className="num">AUC</th><th className="num">Cal. intercept</th></tr></thead>
            <tbody>{["chronological", "random"].map((k) => (
              <tr key={k}><td>{k}</td><td className="num">{ms(r.F11[k].auc)}</td><td className="num">{ms(r.F11[k].cal_intercept, 2)}</td></tr>
            ))}</tbody>
          </table>
          <p className="faint" style={{ marginTop: 8 }}>With temporal drift, a shuffled split hides how the model behaves on the future (intercept gap {ms(r.F11.cal_intercept_gap, 2)}).</p>
        </div>
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>Cross-regime test (train A → test B)</h2>
          <table>
            <thead><tr><th>Test set</th><th className="num">AUC</th><th className="num">Cal. intercept</th><th className="num">Approved</th></tr></thead>
            <tbody>{Object.entries(r.X).map(([k, v]: [string, any]) => (
              <tr key={k}><td>{k}</td><td className="num">{v.point.auc.toFixed(3)}</td><td className="num">{v.point.cal_intercept.toFixed(2)}</td><td className="num">{pct(v.approval_rate)}</td></tr>
            ))}</tbody>
          </table>
          <p className="faint" style={{ marginTop: 8 }}>Ranking survives the shift. Calibration and the policy do not, so generalisation is not claimed.</p>
        </div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>E · Explanation stability</h2>
          <table>
            <thead><tr><th className="num">k</th><th className="num">Perturbation</th><th className="num">Top-k overlap</th><th className="num">95% CI</th></tr></thead>
            <tbody>{r.E.stability.map((s: any) => (
              <tr key={`${s.k}-${s.noise_level}`}><td className="num">{s.k}</td><td className="num">±{(s.noise_level * 100).toFixed(0)}%</td><td className="num">{s.mean.toFixed(3)}</td><td className="num">[{s.lo.toFixed(3)}, {s.hi.toFixed(3)}]</td></tr>
            ))}</tbody>
          </table>
        </div>
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>E · Negative controls</h2>
          <table>
            <thead><tr><th>Config</th><th className="num">Noise share</th><th className="num">In top-3</th><th className="num">Chance</th></tr></thead>
            <tbody>{Object.entries(r.E.negative_controls).map(([k, v]: [string, any]) => (
              <tr key={k}><td>{k}</td><td className="num">{pct(v.control_share_of_importance)}</td><td className="num">{pct(v.control_in_topk_rate)}</td><td className="num">{pct(v.control_in_topk_chance)}</td></tr>
            ))}</tbody>
          </table>
          <p className="faint" style={{ marginTop: 8 }}>Two pure-noise columns, added only for this test. v1 gave them 18–19% of importance.</p>
        </div>
      </div>
    </div>
  );
}

function Claims() {
  const { data, error, loading } = useAsync<ClaimRow[]>(() => api.claims(), []);
  if (loading) return <Loading what="Re-checking every claim" />;
  if (error) return <ErrorBox error={error} />;
  const rows = data!;
  const pass = rows.filter((r) => r.status === "PASS").length;
  return (
    <div className="card">
      <div className="card-head">
        <h2>Every published claim, re-checked against the numbers</h2>
        <span className={`tag ${pass === rows.length ? "ok" : "bad"}`}>{pass}/{rows.length} pass</span>
      </div>
      <p className="faint" style={{ marginBottom: 12 }}>
        Each statement used in the README, report or viva is registered in <code>src/claims.py</code> with an executable check.
        Comparisons pass only if the paired 95% interval over seeds excludes zero in the claimed direction.
      </p>
      <div className="table-wrap"><table>
        <thead><tr><th>ID</th><th>Claim</th><th>Status</th><th>Evidence</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id}>
            <td className="mono">{r.id}</td>
            <td style={{ whiteSpace: "normal", minWidth: 260 }}>{r.statement}</td>
            <td><span className={`tag ${r.status === "PASS" ? "ok" : "bad"}`}>{r.status}</span></td>
            <td className="mono" style={{ whiteSpace: "normal", minWidth: 280, fontSize: "0.78rem" }}>{r.evidence}</td>
          </tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

export function RealData({ r }: { r: Results }) {
  const R = r.R;
  if (!R) return <p className="muted">No real-data results yet. Run <code>python -m src.experiments</code>.</p>;
  const ci = (d: any, k = 3) => (d ? `${d.mean_diff >= 0 ? "+" : ""}${d.mean_diff.toFixed(k)} [${d.lo.toFixed(k)}, ${d.hi.toFixed(k)}]` : "");
  return (
    <div className="stack">
      <div className="callout warn">
        Portability check on public, non-Indian, non-MSME datasets. It tests whether the <em>method</em> transfers to real data,
        not whether the synthetic assumptions hold. Protected attributes are never model inputs.
      </div>
      {(["taiwan", "german"] as const).map((ds) => {
        const D = R[ds], info = R.datasets[ds];
        return (
          <div className="card" key={ds}>
            <div className="card-head">
              <h2>{ds === "taiwan" ? "Taiwan credit-card default" : "German credit"}</h2>
              <span className="sub">{info.source} · n = {info.n.toLocaleString()} · repay {pct(info.repay_rate)} · {R.seeds.length} split seeds</span>
            </div>
            <div className="grid grid-2">
              <div className="table-wrap"><table>
                <thead><tr><th>Model</th><th className="num">AUC</th><th className="num">vs LR (paired)</th></tr></thead>
                <tbody>{Object.entries(D.model_family).map(([k, v]: [string, any]) => (
                  <tr key={k} className={k.includes("served") ? "highlight" : ""}><td>{k}</td><td className="num">{ms(v.auc)}</td><td className="num">{ci(v.auc_vs_lr)}</td></tr>
                ))}</tbody>
              </table></div>
              <div className="table-wrap"><table>
                <thead><tr><th>Calibration</th><th className="num">Brier skill</th><th className="num">ECE</th><th className="num">Slope</th></tr></thead>
                <tbody>{Object.entries(D.calibration).filter(([k]) => !k.startsWith("paired")).map(([k, v]: [string, any]) => (
                  <tr key={k} className={k.includes("served") ? "highlight" : ""}><td>{k}</td><td className="num">{v.brier_skill.mean.toFixed(4)}</td><td className="num">{v.ece.mean.toFixed(4)}</td><td className="num">{v.cal_slope.mean.toFixed(2)}</td></tr>
                ))}</tbody>
              </table></div>
            </div>
            <h3 style={{ margin: "14px 0 6px" }}>Audit on real protected attributes (frozen rule)</h3>
            <div className="table-wrap"><table>
              <thead><tr><th>Attribute</th><th>Protected</th><th className="num">DP</th><th className="num">EOD</th><th className="num">Cal. gap</th><th>Verdicts</th></tr></thead>
              <tbody>{Object.entries(D.audit).map(([g, v]: [string, any]) => (
                <tr key={g}><td>{g}</td><td>{v.protected}</td><td className="num">{ms(v.dp)}</td><td className="num">{v.eod.mean.toFixed(3)}</td><td className="num">{v.cal_gap.mean.toFixed(4)}</td><td className="faint">{v.verdicts.join(" · ")}</td></tr>
              ))}</tbody>
            </table></div>
          </div>
        );
      })}
      <div className="card">
        <h2 style={{ marginBottom: 10 }}>Taiwan: fidelity, stability, recourse</h2>
        <p className="muted">
          SHAP fidelity error {R.taiwan_primary.shap_fidelity_max_abs_error.toExponential(1)} · recourse (actionable: last three monthly repayments)
          validity {pct(R.taiwan_primary.recourse.overall.validity_rate, 0)}, coverage {pct(R.taiwan_primary.recourse.overall.coverage)},
          immutable violations {R.taiwan_primary.recourse.overall.immutable_violations}
        </p>
      </div>
    </div>
  );
}
