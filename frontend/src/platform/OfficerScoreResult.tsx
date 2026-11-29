import { Link } from "react-router-dom";
import { pct, ScoreResponse } from "./researchApi";
import { Contributions, DecisionBadge, ProbabilityBar, RecourseSteps, Stat } from "./ResearchComponents";

export function ScoreResult({ result, showLinks = true }: { result: ScoreResponse; showLinks?: boolean }) {
  const stab = result.stability;
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head">
          <div className="row">
            <DecisionBadge decision={result.decision} large />
            <span className="muted">P(repay) = <strong>{pct(result.probability)}</strong></span>
          </div>
          {showLinks && result.applicant_id && (
            <div className="row">
              <Link className="btn btn-sm" to={`/applicants/${result.applicant_id}`}>Case & audit trail</Link>
              <Link className="btn btn-sm" to={`/applicants/${result.applicant_id}/applicant-view`}>Applicant view</Link>
            </div>
          )}
        </div>
        <ProbabilityBar p={result.probability} thresholds={result.thresholds} />
        <div className="grid grid-3">
          <Stat label="Calibrated P(repay)" value={pct(result.probability)} ci={`raw model ${pct(result.raw_probability)}`} />
          <Stat
            label={`Top-${stab?.k ?? 3} stability`}
            value={stab ? stab.value.toFixed(2) : "—"}
            ci={stab ? `±${(stab.noise_level * 100).toFixed(0)}% perturbation, ${stab.perturbations} draws` : undefined}
            title="Average overlap of the top-k explanation features under small perturbations of the actionable inputs"
          />
          <Stat label="Model" value={<span className="mono" style={{ fontSize: "0.8rem" }}>{result.model_version}</span>}
            ci={result.score_id ? `decision #${result.score_id} · ${new Date(result.scored_at!).toLocaleString()}` : "not saved"} />
        </div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <h2>Why this score</h2>
            <span className="sub">exact TreeSHAP of the served model</span>
          </div>
          <Contributions items={result.explanation.contributions} units={result.explanation.units} />
        </div>
        <div className="card">
          <div className="card-head">
            <h2>Path to approval</h2>
            <span className={`tag ${result.recourse.status}`}>{result.recourse.status.replace("_", " ")}</span>
          </div>
          <RecourseSteps recourse={result.recourse} audience="officer" />
        </div>
      </div>
    </div>
  );
}
