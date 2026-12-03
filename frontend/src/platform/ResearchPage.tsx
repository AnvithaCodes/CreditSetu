import { GridTable, Panel } from "./client";
import { pct, Results } from "./researchApi";

const ms = (m?: { mean: number; sd: number }, d = 3) => (m ? `${m.mean.toFixed(d)} ± ${m.sd.toFixed(d)}` : "—");
const signed = (n: number, d = 4) => `${n >= 0 ? "+" : ""}${n.toFixed(d)}`;

/* eslint-disable @typescript-eslint/no-explicit-any -- the results JSON is untyped */

/** Experiments A–E (researcher Model page): every table is a design-system DataTable. */
export function Experiments({ r }: { r: Results }) {
  const signals = ["weak", "medium", "strong"];
  return (
    <div className="plat-stack">
      {r.meta?.quick && <p className="callout warn">These are QUICK-mode results (fewer seeds). Run <code>python -m src.experiments</code> for the full protocol.</p>}

      <Panel title="A · Model family (ranking)">
        <p className="plat-muted">Held-out AUC, mean ± sd over seeds.</p>
        <GridTable caption="Model family ranking" headers={["Model", "AUC", "KS", "AUC − LR", "Beats LR"]} numeric={[1, 2, 3, 4]}
          rows={Object.entries(r.A).map(([k, v]: [string, any]) => ({
            key: k, highlight: k.includes("served"),
            cells: [k, ms(v.auc), ms(v.ks), signed(v.auc_minus_lr.mean), `${v.auc_minus_lr.wins_vs_lr}/${v.auc_minus_lr.n}`],
          }))} />
        <p className="plat-muted">The synthetic outcome is near-linear, so logistic regression sits at the ceiling. That is reported as found. Model choice rests on the real-data literature.</p>
      </Panel>

      <Panel title="B · Calibration × signal strength (RQ1, RQ2)">
        <p className="plat-muted">Mean ± sd over seeds.</p>
        <GridTable caption="Calibration by signal strength" headers={["Signal", "Method", "AUC", "Brier skill", "ECE", "Slope", "Intercept"]} numeric={[2, 3, 4, 5, 6]}
          rows={signals.flatMap((s) => Object.entries(r.B.by_signal[s]).map(([k, v]: [string, any]) => ({
            key: s + k, highlight: k.includes("[served]"),
            cells: [s, k, ms(v.auc), ms(v.brier_skill, 4), ms(v.ece), ms(v.cal_slope, 2), ms(v.cal_intercept, 2)],
          })))} />
      </Panel>

      <div className="plat-split">
        <Panel title="Leakage check: chronological vs random split">
          <GridTable caption="Chronological vs random split" headers={["Split", "AUC", "Cal. intercept"]} numeric={[1, 2]}
            rows={["chronological", "random"].map((k) => ({ key: k, cells: [k, ms(r.F11[k].auc), ms(r.F11[k].cal_intercept, 2)] }))} />
          <p className="plat-muted">With temporal drift, a shuffled split hides how the model behaves on the future (intercept gap {ms(r.F11.cal_intercept_gap, 2)}).</p>
        </Panel>
        <Panel title="Cross-regime test (train A → test B)">
          <GridTable caption="Cross-regime test" headers={["Test set", "AUC", "Cal. intercept", "Approved"]} numeric={[1, 2, 3]}
            rows={Object.entries(r.X).map(([k, v]: [string, any]) => ({
              key: k, cells: [k, v.point.auc.toFixed(3), v.point.cal_intercept.toFixed(2), pct(v.approval_rate)],
            }))} />
          <p className="plat-muted">Ranking survives the shift. Calibration and the policy do not, so generalisation is not claimed.</p>
        </Panel>
      </div>

      <div className="plat-split">
        <Panel title="E · Explanation stability">
          <GridTable caption="Explanation stability" headers={["k", "Perturbation", "Top-k overlap", "95% CI"]} numeric={[0, 1, 2, 3]}
            rows={r.E.stability.map((s: any) => ({
              key: `${s.k}-${s.noise_level}`,
              cells: [s.k, `±${(s.noise_level * 100).toFixed(0)}%`, s.mean.toFixed(3), `[${s.lo.toFixed(3)}, ${s.hi.toFixed(3)}]`],
            }))} />
        </Panel>
        <Panel title="E · Negative controls">
          <GridTable caption="Negative controls" headers={["Config", "Noise share", "In top-3", "Chance"]} numeric={[1, 2, 3]}
            rows={Object.entries(r.E.negative_controls).map(([k, v]: [string, any]) => ({
              key: k, cells: [k, pct(v.control_share_of_importance), pct(v.control_in_topk_rate), pct(v.control_in_topk_chance)],
            }))} />
          <p className="plat-muted">Two pure-noise columns, added only for this test: a sound model gives them almost none of the importance.</p>
        </Panel>
      </div>
    </div>
  );
}

/** Real-data portability check (researcher Model page). */
export function RealData({ r }: { r: Results }) {
  const R = r.R;
  if (!R) return <p className="plat-muted">No real-data results yet. Run <code>python -m src.experiments</code>.</p>;
  const ci = (d: any, k = 3) => (d ? `${d.mean_diff >= 0 ? "+" : ""}${d.mean_diff.toFixed(k)} [${d.lo.toFixed(k)}, ${d.hi.toFixed(k)}]` : "");
  return (
    <div className="plat-stack">
      <p className="callout warn">
        Portability check on public, non-Indian, non-MSME datasets. It tests whether the <em>method</em> transfers to real data,
        not whether the synthetic assumptions hold. Protected attributes are never model inputs.
      </p>
      {(["taiwan", "german"] as const).map((ds) => {
        const D = R[ds], info = R.datasets[ds];
        const name = ds === "taiwan" ? "Taiwan credit-card default" : "German credit";
        return (
          <Panel key={ds} title={name}>
            <p className="plat-muted">{info.source} · n = {info.n.toLocaleString()} · repay {pct(info.repay_rate)} · {R.seeds.length} split seeds</p>
            <div className="plat-split">
              <GridTable caption={`${name}: model family`} headers={["Model", "AUC", "vs LR (paired)"]} numeric={[1, 2]}
                rows={Object.entries(D.model_family).map(([k, v]: [string, any]) => ({ key: k, highlight: k.includes("served"), cells: [k, ms(v.auc), ci(v.auc_vs_lr)] }))} />
              <GridTable caption={`${name}: calibration`} headers={["Calibration", "Brier skill", "ECE", "Slope"]} numeric={[1, 2, 3]}
                rows={Object.entries(D.calibration).filter(([k]) => !k.startsWith("paired")).map(([k, v]: [string, any]) => ({
                  key: k, highlight: k.includes("served"),
                  cells: [k, v.brier_skill.mean.toFixed(4), v.ece.mean.toFixed(4), v.cal_slope.mean.toFixed(2)],
                }))} />
            </div>
            <h3>Audit on real protected attributes (frozen rule)</h3>
            <GridTable caption={`${name}: audit on protected attributes`} headers={["Attribute", "Protected", "DP", "EOD", "Cal. gap", "Verdicts"]} numeric={[2, 3, 4]}
              rows={Object.entries(D.audit).map(([g, v]: [string, any]) => ({
                key: g, cells: [g, v.protected, ms(v.dp), v.eod.mean.toFixed(3), v.cal_gap.mean.toFixed(4), v.verdicts.join(" · ")],
              }))} />
          </Panel>
        );
      })}
      <Panel title="Taiwan: fidelity, stability, recourse">
        <p className="plat-muted">
          SHAP fidelity error {R.taiwan_primary.shap_fidelity_max_abs_error.toExponential(1)} · recourse (actionable: last three monthly repayments)
          validity {pct(R.taiwan_primary.recourse.overall.validity_rate, 0)}, coverage {pct(R.taiwan_primary.recourse.overall.coverage)},
          immutable violations {R.taiwan_primary.recourse.overall.immutable_violations}
        </p>
      </Panel>
    </div>
  );
}
