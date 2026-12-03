import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Features, FEATURE_KEYS, ModelCard, pct, ScoreResponse } from "./researchApi";
import { ScoreResult } from "./OfficerScoreResult";
import { DecisionBadge, ErrorBox, FeatureForm, Loading } from "./ResearchComponents";
import { call, Page, Panel, useResource } from "./client";
import { Button, DataTable, Input, Select, type Column } from "../components/ui";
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

  const enterpriseColumns: Column<Enterprise>[] = [
    { id: "id", header: "ID", align: "right", cell: (e) => e.id },
    { id: "name", header: "Enterprise", literal: true, cell: (e) => <strong>{e.name}</strong> },
    { id: "sector", header: "Sector", cell: (e) => e.sector },
    { id: "district", header: "District", cell: (e) => e.district },
    { id: "act", header: "Actions", cell: (e) => <Button size="sm" variant="secondary" onClick={() => loadEnterpriseProfile(e)}>Select</Button> },
  ];
  const recentColumns: Column<Assessment>[] = [
    { id: "id", header: "#", align: "right", cell: (item) => item.id },
    { id: "ref", header: "Reference", literal: true, cell: (item) => item.sample_label || enterprise.name },
    { id: "decision", header: "Decision", cell: (item) => <DecisionBadge decision={item.result.decision} /> },
    { id: "p", header: "P(repay)", align: "right", cell: (item) => pct(item.result.probability) },
    { id: "when", header: "When", cell: (item) => new Date(item.created_at * 1000).toLocaleString("en-IN") },
    { id: "act", header: "Actions", cell: (item) => <span className="plat-row-actions">
      <Button size="sm" variant="secondary" onClick={() => { setFeatures(item.features); setResult(item.result); }}>Open</Button>
      <Link to={"/workflow?assessment=" + item.id}>Review</Link>
    </span> },
  ];

  return (
    <Page title="Loan officer workspace" description="Score a thin-file application from manual values, a held-out sample or a workspace enterprise; every decision is saved with its explanation.">
      <div className="plat-split published-research">
        <Panel title="New application">
          <div className="plat-fields">
            <Select id="sample" label="Load a held-out sample applicant" defaultValue="0"
              options={card.samples.map((s, i) => ({ value: String(i), label: s.label }))}
              onChange={(e) => { setFeatures(card.samples[Number(e.target.value)].features); setResult(null); }} />
            <Input id="ref" label="Case reference (optional)" type="text" maxLength={64} value={reference}
              placeholder="e.g. KRM-2026-0142" onChange={(e) => setReference(e.target.value)} />
          </div>
          <FeatureForm catalog={card.features} value={features} onChange={setFeatures} />
          {error && <ErrorBox error={error} />}
          <Button className="plat-block-btn" disabled={busy || invalid} onClick={submit}>
            {busy ? "Scoring…" : "Score and save decision"}
          </Button>
        </Panel>

        <div className="plat-stack">
          {result ? (
            <ScoreResult result={result} showLinks={false} />
          ) : (
            <Panel title="How a decision is made">
              <ol className="plat-steps">
                <li>One monotone-constrained XGBoost model scores the behavioural signals.</li>
                <li>A time-aware calibrator turns the score into P(repay), the probability of repayment within 180 days (no 90+ DPD).</li>
                <li>The illustrative policy: <strong>approve</strong> if P ≥ {pct(card.thresholds.approve)}, <strong>refer</strong> if ≥ {pct(card.thresholds.refer)}, otherwise <strong>decline</strong>.</li>
                <li>Exact SHAP explains the same model that scored. For refer/decline, a constrained search proposes at most three realistic changes.</li>
              </ol>
              <p className="callout">Research prototype trained on synthetic, literature-grounded data. It is not a validated credit-scoring system.</p>
            </Panel>
          )}

          {enterprises.length > 0 && (
            <Panel title={`Enterprises (${entFiltered.length})`}>
              <Input label="Search enterprises" type="search" placeholder="Name, sector, district or ID"
                value={entSearch} onChange={(e) => { setEntSearch(e.target.value); setEntPage(0); }} />
              <DataTable caption="Workspace enterprises" columns={enterpriseColumns} rows={entSlice} getRowId={(e) => e.id} />
              <div className="plat-tools plat-paging">
                <small>{entFiltered.length} matching · page {entCurrentPage + 1} of {entPages}</small>
                {entPages > 1 && <>
                  <Button size="sm" variant="secondary" disabled={entCurrentPage === 0} onClick={() => setEntPage(entCurrentPage - 1)}>← Previous</Button>
                  <Button size="sm" variant="secondary" disabled={entCurrentPage + 1 >= entPages} onClick={() => setEntPage(entCurrentPage + 1)}>Next →</Button>
                </>}
              </div>
            </Panel>
          )}

          <Panel title={`Recent decisions · ${enterprise.name}`}>
            {recent.busy ? <Loading /> : recent.error ? <ErrorBox error={recent.error} /> :
              recent.data?.length ? <DataTable caption="Recent decisions" columns={recentColumns} rows={recent.data} getRowId={(item) => item.id} />
              : <p className="plat-empty">No decisions yet.</p>}
          </Panel>
        </div>
      </div>
    </Page>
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
