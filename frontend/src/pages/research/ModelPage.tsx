import { useEffect, useState } from "react";
import { api, num, pct, type CI, type ComprehensionSummary, type ModelCard } from "../../api";
import { Button, Card, EmptyState, Skeleton } from "../../components/ui";
import { DriftTimeline } from "../../components/research/DriftTimeline";
import { ReliabilityScrubber } from "../../components/research/ReliabilityScrubber";
import { driftQuarters, reliabilityBins } from "../../lib/research";
import { Crossfade, Stagger } from "../../motion";
import { Experiments, RealData } from "../../platform/ResearchPage";
import "../../platform/research.css";
import { HealthStat, Means, NOT_SHOW, NotShow, ProvenancePanel, ResearchHeader, Section, useResearchData, type Mode } from "./shared";

const ciText = (c?: CI, digits = 3) => (c ? `95% CI [${c.lo.toFixed(digits)}, ${c.hi.toFixed(digits)}]` : undefined);

/**
 * /research/model: the model card and health, the reliability diagram with a "what does 70%
 * mean?" scrubber, the calibration-by-quarter drift timeline with its stated alert limit,
 * limitations and provenance. Every number is from the API (the model card and
 * outputs/results.json).
 */
export function ModelPage() {
  const data = useResearchData();
  const [mode, setMode] = useState<Mode>("plain");
  const [tab, setTab] = useState<"model" | "experiments" | "real" | "limits">("model");
  const technical = mode === "technical";
  const bins = reliabilityBins(data.results);
  const drift = driftQuarters(data.results);

  return (
    <div className="cs-page cs-transparency cs-research">
      <ResearchHeader
        eyebrow="Researcher · Model"
        title="Model and calibration"
        lede="What the model is, whether its percentages keep their promise, and how that held up over time. All results are from synthetic data; see limitations."
        source={data.source}
        file={data.file}
        mode={mode}
        onMode={setMode}
      />
      <div
        className="cs-transparency__mode"
        role="tablist"
        aria-label="Model & validation views"
        style={{ justifyContent: "flex-start", flexWrap: "wrap", marginBottom: 18 }}
      >
        {([
          ["model", "Served model"],
          ["experiments", "Experiments A–E"],
          ["real", "Real-data check"],
          ["limits", "Limitations"],
        ] as const).map(([key, label]) => (
          <Button
            key={key}
            variant={tab === key ? "primary" : "secondary"}
            size="sm"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
          >
            {label}
          </Button>
        ))}
      </div>
      <Crossfade id={data.phase + ":" + tab}>
        {data.phase === "loading" ? (
          <div className="cs-transparency__loading" role="status" aria-label="Loading the model card">
            <Skeleton height={120} />
            <Skeleton height={88} />
            <Skeleton height={320} />
          </div>
        ) : (
          <>
            {tab === "model" && (
              <Stagger className="cs-transparency__stack" count={5}>
                {data.error ? (
                  <Card flat className="cs-tpanel">
                    <EmptyState
                      title="The model card did not load"
                      description={data.error}
                      action={
                        <Button variant="secondary" onClick={data.reload}>
                          Try again
                        </Button>
                      }
                    />
                  </Card>
                ) : null}
                {data.card ? <Stagger.Item><ModelCardSection card={data.card} technical={technical} /></Stagger.Item> : null}
                {data.card ? <Stagger.Item><ModelHealthRow card={data.card} /></Stagger.Item> : null}
                <Stagger.Item>
                  <Section title="Does a 70% prediction really repay 70% of the time?" sub="Reliability diagram">
                    {bins.length > 0 ? (
                      <>
                        <ReliabilityScrubber bins={bins} />
                        <Means>Each dot is a bin of held-out cases grouped by predicted probability; dots near the diagonal mean the percentage matches what happens.</Means>
                        <NotShow>{NOT_SHOW.realBorrowers}</NotShow>
                      </>
                    ) : (
                      <p className="cs-caption">Reliability bins did not load.</p>
                    )}
                  </Section>
                </Stagger.Item>
                <Stagger.Item>
                  <Section title="Calibration over time" sub="Drift monitoring">
                    {drift.quarters.length > 0 ? (
                      <>
                        <DriftTimeline quarters={drift.quarters} limit={drift.limit} />
                        <Means>Tracks mean predicted probability minus observed repayment rate across quarters (limit {drift.limit !== null ? `±${(drift.limit * 100).toFixed(0)} pts` : "n/a"}).</Means>
                        <NotShow>That real lending portfolios drift identically.</NotShow>
                      </>
                    ) : (
                      <p className="cs-caption">Quarterly calibration timeline unavailable.</p>
                    )}
                  </Section>
                </Stagger.Item>
                <Stagger.Item><ProvenancePanel provenance={data.provenance} /></Stagger.Item>
                <Stagger.Item><ComprehensionPanel /></Stagger.Item>
              </Stagger>
            )}
            {tab === "experiments" && (
              data.results
                ? <div className="published-research"><Experiments r={data.results as never} /></div>
                : <Card flat className="cs-tpanel"><EmptyState title="Experiment results did not load" description={data.error || "Run python -m src.experiments first."} /></Card>
            )}
            {tab === "real" && (
              data.results
                ? <div className="published-research"><RealData r={data.results as never} /></div>
                : <Card flat className="cs-tpanel"><EmptyState title="Real-data results did not load" description={data.error || "Run python -m src.experiments first."} /></Card>
            )}
            {tab === "limits" && (
              <Section title="Limitations" sub="read before quoting any number">
                <ul className="cs-tpanel__list">
                  {data.card?.limitations.map((limitation) => (
                    <li key={limitation}>{limitation}</li>
                  ))}
                  <li>{NOT_SHOW.proxyGroups}</li>
                  <li>{NOT_SHOW.causalRecourse}</li>
                </ul>
              </Section>
            )}
          </>
        )}
      </Crossfade>
    </div>
  );
}

function ModelCardSection({ card, technical }: { card: ModelCard; technical: boolean }) {
  const m = card.test_metrics;
  return (
    <Section title="Model card" sub={card.model_version}>
      {technical ? (
        <div className="cs-table-wrap">
          <table className="cs-table">
            <tbody>
              <tr>
                <th scope="row">Version</th>
                <td className="cs-mono">{card.model_version}</td>
              </tr>
              <tr>
                <th scope="row">Trained</th>
                <td>{new Date(card.trained_at).toLocaleString()}</td>
              </tr>
              <tr>
                <th scope="row">Family / calibration</th>
                <td>
                  {card.model.family} · {card.model.calibration}
                </td>
              </tr>
              <tr>
                <th scope="row">Decision rule</th>
                <td>{card.decision_policy.rule}</td>
              </tr>
              <tr>
                <th scope="row">Threshold derivation</th>
                <td>{card.decision_policy.derivation}</td>
              </tr>
              <tr>
                <th scope="row">Hyperparameters</th>
                <td className="cs-mono">{JSON.stringify(card.model.hyperparameters)}</td>
              </tr>
              <tr>
                <th scope="row">Tuning</th>
                <td>{card.model.tuning}</td>
              </tr>
              <tr>
                <th scope="row">Test period</th>
                <td className="cs-mono">
                  {m.test_period[0]} → {m.test_period[1]} · n = {m.n_test.toLocaleString()}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="cs-health">
            <HealthStat label="Approve if P ≥" value={pct(card.thresholds.approve)} hint="illustrative, not optimal" />
            <HealthStat label="Refer if P ≥" value={pct(card.thresholds.refer)} hint="human review band" />
            <HealthStat
              label="Test period"
              value={
                <>
                  <span className="cs-nowrap">{m.test_period[0]}</span> → <span className="cs-nowrap">{m.test_period[1]}</span>
                </>
              }
              hint="held-out future, not seen in training"
            />
            <HealthStat label="Held-out cases" value={m.n_test.toLocaleString()} hint="decisions behind every number below" />
          </div>
          <Means>
            One monotone-constrained gradient-boosted model scores repayment probability, then a time-aware calibrator makes the number mean
            what it says. Thresholds split the score into approve / refer / decline and are illustrative — no lending cost model exists.
          </Means>
          <NotShow>{NOT_SHOW.optimalThreshold}</NotShow>
          <NotShow>{NOT_SHOW.realBorrowers}</NotShow>
        </>
      )}
    </Section>
  );
}

function ModelHealthRow({ card }: { card: ModelCard }) {
  const m = card.test_metrics;
  return (
    <section className="cs-health" aria-labelledby="model-health-title">
      <h2 className="cs-sr-only" id="model-health-title">
        Model health
      </h2>
      <HealthStat label="Held-out AUC" value={num(m.point.auc, 3)} hint={ciText(m.ci95_block_bootstrap.auc) ?? "ranking quality"} />
      <HealthStat
        label="Brier skill"
        value={`${(m.point.brier_skill * 100).toFixed(1)}%`}
        hint={ciText(m.ci95_block_bootstrap.brier_skill) ?? "vs the base rate"}
      />
      <HealthStat label="ECE" value={num(m.point.ece, 3)} hint={ciText(m.ci95_block_bootstrap.ece) ?? "lower is better"} />
      <HealthStat
        label="Calibration slope"
        value={num(m.point.cal_slope, 2)}
        hint={ciText(m.ci95_block_bootstrap.cal_slope) ?? "1.00 is perfectly calibrated"}
      />
    </section>
  );
}

function ComprehensionPanel() {
  const [report, setReport] = useState<ComprehensionSummary | null>(null);
  useEffect(() => {
    let alive = true;
    api.comprehensionReport().then((r) => alive && setReport(r), () => undefined);
    return () => {
      alive = false;
    };
  }, []);
  if (!report) return null;
  return (
    <Section title="Applicant comprehension (teach-back)" sub="Anonymised correctness per language">
      {report.total_responses === 0 ? (
        <p className="cs-caption">No teach-back comprehension responses recorded yet.</p>
      ) : (
        <div className="cs-table-wrap">
          <p className="cs-caption">
            {report.total_responses} anonymised responses · overall {pct(report.both_correct_rate)} answered both questions accurately.
          </p>
          <table className="cs-table">
            <thead>
              <tr>
                <th scope="col">Language</th>
                <th scope="col" className="cs-table__num">Responses</th>
                <th scope="col" className="cs-table__num">Decision understood (Q1)</th>
                <th scope="col" className="cs-table__num">No guarantee understood (Q2)</th>
                <th scope="col" className="cs-table__num">Both correct</th>
              </tr>
            </thead>
            <tbody>
              {report.by_language.map((row) => (
                <tr key={row.language}>
                  <th scope="row">{row.language}</th>
                  <td className="cs-table__num">{row.total}</td>
                  <td className="cs-table__num">{pct(row.q1_accuracy)}</td>
                  <td className="cs-table__num">{pct(row.q2_accuracy)}</td>
                  <td className="cs-table__num">{pct(row.both_correct_rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}