import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Features, FEATURE_KEYS, ModelCard, pct, ScoreResponse } from "./researchApi";
import { ScoreResult } from "./OfficerScoreResult";
import { DecisionBadge, ErrorBox, FeatureForm, Loading } from "./ResearchComponents";
import { call, useResource } from "./client";
import "./research.css";
import type { Enterprise } from "./client";

export function OfficerPage({
  card,
  enterprises = [],
  onSelectEnterprise,
  enterprise,
}: {
  card: ModelCard;
  enterprises?: Enterprise[];
  onSelectEnterprise?: (id: number) => void;
  enterprise: Enterprise;
}) {
  const [features, setFeatures] = useState<Features>(card.samples[0]?.features ?? ({} as Features));
  const [reference, setReference] = useState(enterprise.name);
  const [result, setResult] = useState<ScoreResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [entSearch, setEntSearch] = useState("");
  const [entPage, setEntPage] = useState(0);
  type Assessment = {id:number;features:Features;sample_label?:string;result:ScoreResponse;created_at:number};
  const endpoint = "/enterprises/" + enterprise.id + "/assessments";
  const recent = useResource<Assessment[]>(endpoint);
  const latest = recent.data?.[0];
  useEffect(() => {
    if (latest && latest.features) setFeatures(latest.features);
  }, [latest]);

  const entFiltered = enterprises.filter((e) => {
    const q = entSearch.trim().toLowerCase();
    if (!q) return true;
    return [e.id, e.name, e.sector, e.district, e.state].some((v) => String(v ?? "").toLowerCase().includes(q));
  });
  const entPages = Math.max(1, Math.ceil(entFiltered.length / 10));
  const entCurrentPage = Math.min(entPage, entPages - 1);
  const entSlice = entFiltered.slice(entCurrentPage * 10, (entCurrentPage + 1) * 10);

  const invalid = FEATURE_KEYS.some((k) => !Number.isFinite(features[k]));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const saved = await call<Assessment>(endpoint, "POST", {features, sample_label: reference.trim() || enterprise.name});
      setResult(saved.result);
      recent.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function loadEnterpriseProfile(e: Enterprise) {
    onSelectEnterprise?.(e.id);
  }

  return (
    <div className="published-research"><div className="page">
      <div className="page-head">
        <div>
          <h1>Loan officer workspace</h1>
          <p>Score a thin-file micro-business application directly from manual values, a held-out sample, or a workspace enterprise. Every decision is saved to an append-only audit log with exact TreeSHAP and recourse.</p>
        </div>
      </div>

      <div className="split">
        <div className="card">
          <div className="card-head">
            <h2>New application</h2>
          </div>
          <div className="field">
            <label htmlFor="sample">Load a held-out sample applicant</label>
            <select id="sample" defaultValue="0" onChange={(e) => { setFeatures(card.samples[Number(e.target.value)].features); setResult(null); }}>
              {card.samples.map((s, i) => <option key={i} value={i}>{s.label}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ref">Case reference <span className="unit">optional</span></label>
            <input id="ref" type="text" maxLength={64} value={reference} placeholder="e.g. KRM-2026-0142" onChange={(e) => setReference(e.target.value)} />
          </div>
          <div className="divider" />
          <FeatureForm catalog={card.features} value={features} onChange={setFeatures} />
          {error && <ErrorBox error={error} />}
          <button className="btn btn-primary" style={{ width: "100%", marginTop: 8 }} disabled={busy || invalid} onClick={submit}>
            {busy ? "Scoring…" : "Score and save decision"}
          </button>
        </div>

        <div className="stack">
          {result ? (
            <ScoreResult result={result} showLinks={false} />
          ) : (
            <div className="card">
              <h2>How a decision is made</h2>
              <ol className="list-plain muted" style={{ marginTop: 10 }}>
                <li>One monotone-constrained XGBoost model scores the behavioural signals.</li>
                <li>A time-aware calibrator turns the score into P(repay), the probability of repayment within 180 days (no 90+ DPD).</li>
                <li>The illustrative policy: <strong>approve</strong> if P ≥ {pct(card.thresholds.approve)}, <strong>refer</strong> if ≥ {pct(card.thresholds.refer)}, otherwise <strong>decline</strong>.</li>
                <li>Exact SHAP explains the same model that scored. For refer/decline, a constrained search proposes at most three realistic changes.</li>
              </ol>
              <p className="callout" style={{ marginTop: 14 }}>Research prototype trained on synthetic, literature-grounded data. It is not a validated credit-scoring system.</p>
            </div>
          )}

          {enterprises.length > 0 && (
            <div className="card">
              <div className="card-head">
                <h2>Enterprises ({entFiltered.length})</h2>
                <span className="sub">Select an enterprise for scoring</span>
              </div>
              <div className="field" style={{ marginBottom: 10 }}>
                <input
                  type="search"
                  placeholder="Search enterprises by name, sector, district, or ID…"
                  value={entSearch}
                  onChange={(e) => { setEntSearch(e.target.value); setEntPage(0); }}
                />
              </div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>ID</th><th>Enterprise</th><th>Sector</th><th>District</th><th>Actions</th></tr></thead>
                  <tbody>
                    {entSlice.map((e) => (
                      <tr key={e.id}>
                        <td>{e.id}</td>
                        <td><strong>{e.name}</strong></td>
                        <td>{e.sector}</td>
                        <td>{e.district}</td>
                        <td className="row" style={{ gap: 6 }}>
                          <button type="button" className="btn btn-sm" onClick={() => void loadEnterpriseProfile(e)}>Select</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="row" style={{ justifyContent: "space-between", marginTop: 10 }}>
                <span className="faint">
                  {entFiltered.length} matching · Page {entCurrentPage + 1} of {entPages}
                </span>
                {entPages > 1 && (
                  <div className="row" style={{ gap: 6 }}>
                    <button type="button" className="btn btn-sm" disabled={entCurrentPage === 0} onClick={() => setEntPage(entCurrentPage - 1)}>←</button>
                    <button type="button" className="btn btn-sm" disabled={entCurrentPage + 1 >= entPages} onClick={() => setEntPage(entCurrentPage + 1)}>→</button>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-head">
              <h2>Recent decisions</h2>
              <span className="sub">{enterprise.name}</span>
            </div>
            {recent.busy ? <Loading /> : recent.error ? <ErrorBox error={recent.error} /> :
              recent.data?.length ? <div className="table-wrap"><table>
                <thead><tr><th>#</th><th>Reference</th><th>Decision</th><th>P(repay)</th><th>When</th><th>Actions</th></tr></thead>
                <tbody>{recent.data.map(item => <tr key={item.id}>
                  <td>{item.id}</td><td>{item.sample_label || enterprise.name}</td>
                  <td><DecisionBadge decision={item.result.decision}/></td><td>{pct(item.result.probability)}</td>
                  <td>{new Date(item.created_at * 1000).toLocaleString("en-IN")}</td>
                  <td><button type="button" className="btn btn-sm" onClick={()=>{setFeatures(item.features);setResult(item.result);}}>Open</button>{" "}
                    <Link to={"/workflow?assessment="+item.id}>Review</Link></td>
                </tr>)}</tbody>
              </table></div> : <p className="muted">No decisions yet.</p>}
          </div>
        </div>
      </div>
    </div></div>
  );
}

export default function OfficerWorkspace({enterprise,enterprises,onSelectEnterprise}: {
  enterprise:Enterprise;enterprises:Enterprise[];onSelectEnterprise:(id:number)=>void;
}) {
  const card=useResource<ModelCard>("/model-card");
  if (card.error) return <ErrorBox error={card.error}/>;
  if (!card.data) return <Loading/>;
  return <OfficerPage card={card.data} enterprise={enterprise} enterprises={enterprises} onSelectEnterprise={onSelectEnterprise}/>;
}
