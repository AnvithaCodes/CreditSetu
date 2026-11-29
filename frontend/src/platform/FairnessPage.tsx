import {
  Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { api, pct } from "./researchApi";
import { ErrorBox, Loading, Stat, useAsync } from "./ResearchComponents";

const SCENARIO_NAME: Record<string, string> = {
  "1": "1 · No disparity",
  "2": "2 · Compensating proxy",
  "3": "3 · Real outcome gap",
  "4": "4 · Measurement bias",
};
const SCENARIO_DESC: Record<string, string> = {
  "1": "Region is independent of everything.",
  "2": "Rural applicants transact more but recharge less regularly; true repayment is equal.",
  "3": "Rural applicants genuinely have weaker signals and repay less.",
  "4": "Rural behaviour is identical, but their activity is under-recorded.",
};

/* eslint-disable @typescript-eslint/no-explicit-any */
export function FairnessPage() {
  const { data, error, loading } = useAsync(() => api.results(), []);
  if (loading) return <div className="page"><Loading what="Loading audit" /></div>;
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  const D = data.D;
  const C = data.C;
  const scen = Object.keys(D.oracle);
  const gapData = scen.map((s) => ({
    name: SCENARIO_NAME[s], dp: D.oracle[s].mean_dp, eod: D.oracle[s].mean_eod, cal: D.oracle[s].mean_cal_gap,
  }));
  const recourseRows: [string, any][] = [["served", C.served], ...Object.entries(C.by_scenario).map(([k, v]) => [k, v] as [string, any])];
  const live = D.served_model_audit;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Fairness & proxy-bias audit</h1>
          <p>
            Runs offline over a held-out population, never per applicant. It reports disparity and does not correct it. The groups are
            synthetic proxies, so this is a stress test of the audit itself, not a finding about any real population.
          </p>
        </div>
      </div>

      <div className="stack">
        <div className="card">
          <div className="card-head">
            <h2>Does the audit find what was deliberately introduced?</h2>
            <span className="sub">oracle match {pct(D.overall_match_rate, 0)} over fresh seeds {D.seeds.join(", ")}</span>
          </div>
          <div className="table-wrap"><table>
            <thead><tr><th>Scenario</th><th>Construction</th><th>Expected</th><th>Verdicts</th><th className="num">DP</th><th className="num">EOD</th><th className="num">Cal. gap</th></tr></thead>
            <tbody>{scen.map((s) => {
              const o = D.oracle[s];
              return (
                <tr key={s}>
                  <td>{SCENARIO_NAME[s]}</td>
                  <td className="faint" style={{ whiteSpace: "normal", minWidth: 220 }}>{SCENARIO_DESC[s]}</td>
                  <td><span className="tag">{o.expected}</span></td>
                  <td>
                    <span className={`tag ${o.match_rate === 1 ? "ok" : "bad"}`}>{Math.round(o.match_rate * o.verdicts.length)}/{o.verdicts.length} {o.match_rate === 1 ? "✓" : "partial"}</span>{" "}
                    <span className="faint">{o.verdicts.join(" · ")}</span>
                  </td>
                  <td className="num">{o.mean_dp.toFixed(3)}</td>
                  <td className="num">{o.mean_eod.toFixed(3)}</td>
                  <td className="num">{o.mean_cal_gap.toFixed(4)}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
          <p className="faint" style={{ marginTop: 10 }}>
            Rule (frozen before this run): <strong>disparity</strong> if |DP| or |EOD| &gt; {D.oracle["1"].first_run.rule.dp_eod_tolerance} with a 95% CI
            excluding 0; <strong>indirect</strong> if the rural group repays more than predicted by &gt; {D.oracle["1"].first_run.rule.cal_tolerance} (CI excluding 0).
          </p>
        </div>

        <div className="grid grid-2">
          <div className="card">
            <div className="card-head"><h2>Approval gaps</h2><span className="sub">rural − urban; dashed = ±0.05 tolerance</span></div>
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={gapData} margin={{ top: 8, right: 8, bottom: 4, left: -6 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} interval={0} />
                <YAxis tickFormatter={(v) => v.toFixed(2)} />
                <Tooltip formatter={(v: number) => v.toFixed(3)} />
                <Legend />
                <ReferenceLine y={0} stroke="var(--text-3)" />
                <ReferenceLine y={-0.05} stroke="var(--text-3)" strokeDasharray="4 3" />
                <ReferenceLine y={0.05} stroke="var(--text-3)" strokeDasharray="4 3" />
                <Bar isAnimationActive={false} dataKey="dp" name="Demographic parity diff" fill="var(--chart-1)" radius={[3, 3, 3, 3]} />
                <Bar isAnimationActive={false} dataKey="eod" name="Equal opportunity diff" fill="var(--chart-2)" radius={[3, 3, 3, 3]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="card">
            <div className="card-head"><h2>Group calibration gap</h2><span className="sub">&gt; 0 means rural applicants are under-scored</span></div>
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={gapData} margin={{ top: 8, right: 8, bottom: 4, left: 0 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} interval={0} />
                <YAxis tickFormatter={(v) => v.toFixed(3)} />
                <Tooltip formatter={(v: number) => v.toFixed(4)} />
                <ReferenceLine y={0} stroke="var(--text-3)" />
                <ReferenceLine y={0.01} stroke="var(--text-3)" strokeDasharray="4 3" label={{ value: "indirect flag", position: "insideTopLeft", fontSize: 11 }} />
                <Bar isAnimationActive={false} dataKey="cal" name="Calibration gap" fill="var(--chart-1)" radius={[3, 3, 3, 3]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="grid grid-2">
          <div className="card">
            <div className="card-head"><h2>Audit power: measurement bias</h2><span className="sub">share of runs labelled “indirect”</span></div>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={D.power_curve_scenario4} margin={{ top: 8, right: 12, bottom: 16, left: -6 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="strength" type="number" domain={[0, 0.65]} label={{ value: "bias strength s", position: "insideBottom", offset: -8, fontSize: 12 }} />
                <YAxis domain={[0, 1]} tickFormatter={(v) => pct(v, 0)} />
                <Tooltip formatter={(v: number) => pct(v, 0)} labelFormatter={(v) => `s = ${v}`} />
                <Line isAnimationActive={false} dataKey="detect_rate" name="Detected" stroke="var(--chart-1)" strokeWidth={2} dot={{ r: 4 }} />
              </LineChart>
            </ResponsiveContainer>
            <p className="faint">Small measurement biases go undetected at this signal strength. This limitation is reported as found.</p>
          </div>
          <div className="card">
            <h2 style={{ marginBottom: 12 }}>Served model's own audit</h2>
            <div className="grid grid-3">
              <Stat label="Verdict" value={<span className={`tag ${live.verdict === "none" ? "ok" : "bad"}`}>{live.verdict}</span>} />
              <Stat label="DP diff" value={live.demographic_parity_diff.toFixed(3)} ci={`CI [${live.ci95.dp[0].toFixed(3)}, ${live.ci95.dp[1].toFixed(3)}]`} />
              <Stat label="Cal. gap" value={live.group_calibration_gap.toFixed(4)} ci={`CI [${live.ci95.cal[0].toFixed(3)}, ${live.ci95.cal[1].toFixed(3)}]`} />
            </div>
            <div className="table-wrap" style={{ marginTop: 12 }}><table>
              <thead><tr><th>Group</th><th className="num">n</th><th className="num">Approved</th><th className="num">Repaid</th><th className="num">Predicted</th></tr></thead>
              <tbody>{Object.entries(live.by_group).map(([g, v]: [string, any]) => (
                <tr key={g}><td>{g}</td><td className="num">{v.n}</td><td className="num">{pct(v.approval_rate)}</td><td className="num">{pct(v.repay_rate)}</td><td className="num">{pct(v.mean_predicted)}</td></tr>
              ))}</tbody>
            </table></div>
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>Is recourse equally available and equally cheap? (RQ4)</h2>
            <span className="sub">non-approved applicants · gaps are rural − urban with 95% bootstrap CI</span>
          </div>
          <div className="table-wrap"><table>
            <thead><tr><th>World</th><th className="num">Coverage urban</th><th className="num">Coverage rural</th><th className="num">Coverage gap</th><th className="num">Cost urban</th><th className="num">Cost rural</th><th className="num">Cost gap</th></tr></thead>
            <tbody>{recourseRows.map(([k, v]) => {
              const g = v.by_group, gg = v.group_gaps;
              const sig = (c: any) => c && (c.lo > 0 || c.hi < 0);
              return (
                <tr key={k} className={sig(gg.coverage) || sig(gg.mean_cost) ? "highlight" : ""}>
                  <td>{k === "served" ? "Served model (no disparity)" : SCENARIO_NAME[k]}</td>
                  <td className="num">{pct(g.urban_proxy.coverage)}</td><td className="num">{pct(g.rural_proxy.coverage)}</td>
                  <td className="num">{(gg.coverage.value * 100).toFixed(1)} pts [{(gg.coverage.lo * 100).toFixed(1)}, {(gg.coverage.hi * 100).toFixed(1)}]</td>
                  <td className="num">{g.urban_proxy.mean_cost.toFixed(3)}</td><td className="num">{g.rural_proxy.mean_cost.toFixed(3)}</td>
                  <td className="num">{gg.mean_cost.value.toFixed(3)} [{gg.mean_cost.lo.toFixed(3)}, {gg.mean_cost.hi.toFixed(3)}]</td>
                </tr>
              );
            })}</tbody>
          </table></div>
          <p className="callout" style={{ marginTop: 12 }}>
            Highlighted rows have a gap whose interval excludes zero (scenario rows: mean over independent seeds). The robust result is scenario 4: an <strong>equally creditworthy</strong> group whose activity is under-recorded still gets less recourse. A single-seed claim that scenario 3 also has costlier recourse did not replicate and was withdrawn.
          </p>
        </div>

        {data.M && (
          <div className="card">
            <div className="card-head">
              <h2>Mitigation: closing the gap, and what it costs</h2>
              <span className="sub">mean over fresh seeds · both mitigations use the protected attribute at decision time</span>
            </div>
            <div className="table-wrap"><table>
              <thead><tr><th>World</th><th>Mitigation</th><th className="num">AUC</th><th className="num">DP</th><th className="num">EOD</th><th className="num">Cal. gap</th><th className="num">Default among approved: rural / urban</th></tr></thead>
              <tbody>{["1", "3", "4"].flatMap((sc) => Object.entries(data.M[sc].summary).map(([m, v]: [string, any]) => (
                <tr key={sc + m} className={m === "M0_none" ? "" : "highlight"}>
                  <td>{SCENARIO_NAME[sc]}</td><td>{m.replace(/_/g, " ")}</td>
                  <td className="num">{v.auc.mean.toFixed(3)}</td><td className="num">{v.dp.mean.toFixed(3)}</td><td className="num">{v.eod.mean.toFixed(3)}</td>
                  <td className="num">{v.cal_gap.mean.toFixed(4)}</td>
                  <td className="num">{pct(v.by_group.rural_proxy.default_rate_among_approved.mean)} / {pct(v.by_group.urban_proxy.default_rate_among_approved.mean)}</td>
                </tr>
              )))}</tbody>
            </table></div>
            <p className="callout" style={{ marginTop: 12 }}>
              Group recalibration (M1) repairs measurement bias but widens a gap that reflects a real difference in repayment.
              Equal-opportunity thresholds (M2) close the gap but approve riskier applicants in the protected group. There is no free fix; this is the calibration-versus-parity
              trade-off, made concrete.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
