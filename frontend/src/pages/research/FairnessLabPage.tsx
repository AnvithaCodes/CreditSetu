import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Check, Minus, RotateCcw, SkipForward } from "lucide-react";
import { pct, type Results } from "../../api";
import { Button, gapDetected, Skeleton, VerdictChip } from "../../components/ui";
import {
  expectationsStated,
  fmtSigned,
  METHODS,
  mitigation,
  oracleWorlds,
  replayRule,
  SCENARIOS,
  type MethodKey,
  type OracleWorld,
  type ScenarioId,
} from "../../lib/research";
import { Crossfade, MOTION, Stagger, useTabVisible } from "../../motion";
import { HealthStat, Means, NOT_SHOW, NotShow, ProvenancePanel, ResearchHeader, Section, useResearchData, type Mode } from "./shared";

const VERDICT_WORD: Record<string, string> = { none: "No flag", disparity: "Disparity", indirect: "Indirect" };

/** DP / EOD / CAL as diverging bars (scaleX from the centre), with the frozen tolerances. */
function GapBars({ world, domain }: { world: OracleWorld; domain: number }) {
  const rows = [
    { key: "dp", label: "DP · approval-rate gap", value: world.mean.dp, tol: world.first.rule.dpEod, both: true, ci: world.first.ci.dp },
    { key: "eod", label: "EOD · gap among good payers", value: world.mean.eod, tol: world.first.rule.dpEod, both: true, ci: world.first.ci.eod },
    { key: "cal", label: "CAL · calibration gap", value: world.mean.cal, tol: world.first.rule.cal, both: false, ci: world.first.ci.cal },
  ];
  return (
    <div className="cs-gapbars" data-scenario={world.id}>
      {rows.map((r) => {
        const at = (v: number) => `${50 + (v / domain) * 50}%`;
        const over = r.both ? Math.abs(r.value) > r.tol : r.value > r.tol;
        return (
          <div className="cs-gapbars__row" key={r.key} data-metric={r.key} data-value={r.value.toFixed(4)}>
            <span className="cs-gapbars__label">{r.label}</span>
            <span className="cs-gapbars__track" aria-hidden="true">
              <span className="cs-gapbars__zone" style={{ left: r.both ? at(-r.tol) : "50%", right: `calc(100% - ${at(r.tol)})` } as CSSProperties} />
              <span className="cs-gapbars__axis" />
              <span className={`cs-gapbars__bar ${over ? "cs-gapbars__bar--over" : ""}`.trim()} style={{ transform: `scaleX(${r.value / domain})` }} />
            </span>
            <span className={`cs-gapbars__value ${over ? "cs-gapbars__value--over" : ""}`.trim()}>{fmtSigned(r.value)}</span>
          </div>
        );
      })}
      <p className="cs-caption">
        Mean over {world.verdicts.length} seeds. Shaded: inside the frozen tolerance ({world.first.rule.dpEod.toFixed(2)} for DP and EOD, +
        {world.first.rule.cal.toFixed(2)} for CAL). Negative DP / EOD: the rural group is approved less.
      </p>
      <ul className="cs-sr-only">
        {rows.map((r) => (
          <li key={r.key}>
            {r.label}: {fmtSigned(r.value)}; tolerance {r.tol}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The frozen rule, re-applied to the stored first run, one step at a time. */
function RuleReplay({ world }: { world: OracleWorld }) {
  const steps = useMemo(() => replayRule(world.first, world.expected), [world]);
  const [shown, setShown] = useState(steps.length);
  const [playing, setPlaying] = useState(false);
  const visible = useTabVisible();

  useEffect(() => {
    setShown(steps.length);
    setPlaying(false);
  }, [steps]);
  useEffect(() => {
    if (!playing || !visible) return;
    if (shown >= steps.length) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setShown((n) => n + 1), MOTION.step);
    return () => clearTimeout(timer);
  }, [playing, visible, shown, steps.length]);

  const tally = world.verdicts.reduce<Record<string, number>>((acc, v) => ({ ...acc, [v]: (acc[v] ?? 0) + 1 }), {});
  return (
    <div className="cs-replay" data-shown={shown}>
      <div className="cs-replay__controls">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setShown(0);
            setPlaying(true);
          }}
        >
          <RotateCcw aria-hidden="true" focusable="false" size={14} />
          Replay the rule
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setShown((n) => Math.min(steps.length, n + 1))} disabled={shown >= steps.length}>
          <SkipForward aria-hidden="true" focusable="false" size={14} />
          Next step
        </Button>
      </div>
      <ol className="cs-replay__steps" aria-live="polite">
        {steps.map((s, i) => (
          <li
            key={s.id}
            className={`cs-replay__step ${i < shown ? "cs-replay__step--on" : ""} ${s.fires ? "cs-replay__step--fires" : ""}`.trim()}
            data-step={s.id}
            data-fires={s.fires ? "true" : "false"}
            aria-hidden={i < shown ? undefined : true}
          >
            <span className="cs-replay__icon" aria-hidden="true">
              {s.fires ? <Check focusable="false" size={14} /> : <Minus focusable="false" size={14} />}
            </span>
            <span className="cs-replay__body">
              <span className="cs-replay__label">{s.label}</span>
              <span className="cs-replay__text">{s.text}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="cs-caption">
        Replayed on the first of {world.verdicts.length} seeds. Verdicts across seeds:{" "}
        {Object.entries(tally)
          .map(([v, n]) => `${VERDICT_WORD[v] ?? v} ×${n}`)
          .join(", ")}{" "}
        · matched the oracle in {pct(world.matchRate, 0)} of runs.
      </p>
    </div>
  );
}

/** M0 / M1 / M2 in one world: what each does to the rural default rate and the gaps. */
function MitigationPanel({ results, scenario }: { results: Results | null; scenario: ScenarioId }) {
  const rows = mitigation(results, scenario);
  const [method, setMethod] = useState<MethodKey>("M0_none");
  if (!rows) {
    return (
      <p className="cs-caption" data-mitigation="not-run">
        The mitigation experiment was not run in this world (it ran on worlds 1, 3 and 4). Pick another world to compare M0, M1 and M2.
      </p>
    );
  }
  const row = rows.find((r) => r.key === method) ?? rows[0];
  const base = rows[0];
  const maxDefault = Math.max(...rows.flatMap((r) => [r.ruralDefault.mean, r.urbanDefault.mean])) * 1.15;
  const delta = row.ruralDefault.mean - base.ruralDefault.mean;
  return (
    <div className="cs-mitig" data-method={row.key}>
      <div className="cs-chips" role="group" aria-label="Mitigation method">
        {METHODS.filter((m) => rows.some((r) => r.key === m.key)).map((m) => (
          <button key={m.key} type="button" className="cs-chip" aria-pressed={m.key === method} onClick={() => setMethod(m.key)}>
            <span>{m.short}</span>
            <span className="cs-mitig__name">{m.name}</span>
          </button>
        ))}
      </div>
      <div className="cs-mitig__hero">
        <p className="cs-mitig__kpi-label">Default rate among approved rural applicants</p>
        <p className="cs-mitig__kpi" data-testid="rural-default">
          {pct(row.ruralDefault.mean)}
          <span className="cs-mitig__sd"> ± {(row.ruralDefault.sd * 100).toFixed(1)} sd</span>
        </p>
        <p className="cs-caption">
          {row.key === "M0_none"
            ? `Baseline, mean of ${row.runs} seeds.`
            : `${delta >= 0 ? "+" : "−"}${(Math.abs(delta) * 100).toFixed(1)} pts vs no mitigation (mean of ${row.runs} seeds).`}
        </p>
      </div>
      <div className="cs-mitig__bars">
        {[
          { label: "Rural · default among approved", v: row.ruralDefault.mean, max: maxDefault, tone: "rural" },
          { label: "Urban · default among approved", v: row.urbanDefault.mean, max: maxDefault, tone: "urban" },
          { label: "Rural · approval rate", v: row.ruralApproval.mean, max: 1, tone: "rural" },
          { label: "Urban · approval rate", v: row.urbanApproval.mean, max: 1, tone: "urban" },
        ].map((b) => (
          <div className="cs-mitig__bar" key={b.label}>
            <span className="cs-mitig__barlabel">{b.label}</span>
            <span className="cs-mitig__track" aria-hidden="true">
              <span className={`cs-mitig__fill cs-mitig__fill--${b.tone}`} style={{ transform: `scaleX(${b.v / b.max})` }} />
            </span>
            <span className="cs-mitig__val">{pct(b.v)}</span>
          </div>
        ))}
      </div>
      <div className="cs-table-wrap">
        <table className="cs-table cs-mitig__table">
          <caption className="cs-sr-only">Mitigation trade-off in this world</caption>
          <thead>
            <tr>
              <th scope="col">Method</th>
              <th scope="col" className="cs-table__num">Rural default</th>
              <th scope="col" className="cs-table__num">|DP|</th>
              <th scope="col" className="cs-table__num">|EOD|</th>
              <th scope="col" className="cs-table__num">CAL</th>
              <th scope="col" className="cs-table__num">AUC</th>
              <th scope="col" className="cs-table__num">Flagged</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} aria-selected={r.key === method} onClick={() => setMethod(r.key)}>
                <th scope="row">{METHODS.find((m) => m.key === r.key)?.short}</th>
                <td className="cs-table__num">{pct(r.ruralDefault.mean)}</td>
                <td className="cs-table__num">{Math.abs(r.dp.mean).toFixed(3)}</td>
                <td className="cs-table__num">{Math.abs(r.eod.mean).toFixed(3)}</td>
                <td className="cs-table__num">{fmtSigned(r.cal.mean)}</td>
                <td className="cs-table__num">{r.auc.mean.toFixed(3)}</td>
                <td className="cs-table__num">
                  {r.flagged}/{r.runs}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * /research/fairness: the Fairness Lab. Pick one of the four oracle worlds; the DP / EOD / CAL
 * bars move to that world's results; the M0 / M1 / M2 toggle shows the mitigation trade-off
 * (the rural default rate among approved applicants); the frozen flag rule replays step by
 * step on the stored audit run. Recourse coverage by group follows. All from results.json.
 */
export function FairnessLabPage() {
  const data = useResearchData();
  const [mode, setMode] = useState<Mode>("plain");
  const [scenario, setScenario] = useState<ScenarioId>("4");
  const worlds = oracleWorlds(data.results);
  const world = worlds.find((w) => w.id === scenario) ?? worlds[0];
  const domain = Math.max(0.05, ...worlds.flatMap((w) => [Math.abs(w.mean.dp), Math.abs(w.mean.eod), Math.abs(w.mean.cal)])) * 1.15;
  const expectations = expectationsStated(data.results);

  return (
    <div className="cs-page cs-transparency cs-research cs-fairlab">
      <ResearchHeader
        eyebrow="Researcher · Fairness"
        title="Fairness lab"
        lede="Four synthetic worlds with a known answer. Watch the audit's three gaps move, try the two mitigations, and replay the frozen rule that decides each flag."
        source={data.source}
        file={data.file}
        mode={mode}
        onMode={setMode}
      />
      <Crossfade id={data.phase}>
        {data.phase === "loading" ? (
          <div className="cs-transparency__loading" role="status" aria-label="Loading the fairness lab">
            <Skeleton height={140} />
            <Skeleton height={260} />
          </div>
        ) : (
          <Stagger className="cs-transparency__stack" count={6}>
            {world ? (
              <Stagger.Item>
                <Section title="Pick a world" sub="the generator's four oracle scenarios, locked before the audit ran">
                  <div className="cs-worlds" role="group" aria-label="Oracle world">
                    {SCENARIOS.filter((s) => worlds.some((w) => w.id === s.id)).map((s) => {
                      const w = worlds.find((x) => x.id === s.id)!;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          aria-pressed={s.id === scenario}
                          className="cs-world"
                          onClick={() => setScenario(s.id)}
                          data-scenario={s.id}
                        >
                          <span className="cs-world__num">{s.id}</span>
                          <span className="cs-world__name">{s.name}</span>
                          <span className="cs-world__desc">{s.world}</span>
                          <span className="cs-world__expect">Expected: {VERDICT_WORD[w.expected]}</span>
                        </button>
                      );
                    })}
                  </div>
                </Section>
              </Stagger.Item>
            ) : null}

            {world ? (
              <Stagger.Item>
                <div className="cs-fairlab__pair">
                  <Section title="Audit gaps" sub={`world ${world.id} · ${SCENARIOS.find((s) => s.id === world.id)?.name}`}>
                    <GapBars world={world} domain={domain} />
                    <Means>
                      DP is the approval-rate gap, EOD the same gap among applicants who did repay, CAL how much more the rural group repays
                      than the model predicts. Bars past the shading are larger than the frozen tolerance.
                    </Means>
                    <NotShow>{NOT_SHOW.proxyGroups}</NotShow>
                  </Section>
                  <Section title="The flag rule, replayed" sub="frozen in src/fairness_audit.py before the reported run">
                    <RuleReplay world={world} />
                    <Means>A flag needs a gap bigger than the tolerance and a 95% interval that excludes zero, so noise alone cannot raise it.</Means>
                    <NotShow>That a flag proves discrimination. It says the gap is large and not noise; the cause needs the world's design.</NotShow>
                  </Section>
                </div>
              </Stagger.Item>
            ) : (
              <Stagger.Item>
                <Section title="Fairness audit" sub="oracle worlds">
                  <p className="cs-caption">The oracle results are unavailable, so no audit gaps are shown.</p>
                </Section>
              </Stagger.Item>
            )}

            {world ? (
              <Stagger.Item>
                <Section title="Mitigation trade-off" sub="M0 none · M1 group recalibration · M2 equal-opportunity thresholds">
                  <MitigationPanel key={world.id} results={data.results} scenario={world.id} />
                  {expectations.length ? (
                    <div className="cs-mitig__expect">
                      <p className="cs-mitig__kpi-label">Expectations stated before running</p>
                      <ul className="cs-tpanel__list">
                        {expectations.map((e) => (
                          <li key={e}>{e}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <Means>
                    Closing a gap is not free: in world 3, where rural applicants really do repay less, M2 equalises opportunity by approving
                    riskier rural applicants, so the rural default rate among approved rises (claim MIT-4).
                  </Means>
                  <NotShow>Which mitigation a lender should choose. That depends on costs and law this synthetic study does not model.</NotShow>
                </Section>
              </Stagger.Item>
            ) : null}

            <Stagger.Item>
              <RecourseSection results={data.results} technical={mode === "technical"} />
            </Stagger.Item>
            <Stagger.Item>
              <ProvenancePanel provenance={data.provenance} />
            </Stagger.Item>
          </Stagger>
        )}
      </Crossfade>
    </div>
  );
}

const SCENARIO_NAME: Record<string, string> = Object.fromEntries(SCENARIOS.map((s) => [s.id, `${s.id} · ${s.name}`]));

function RecourseSection({ results, technical }: { results: Results | null; technical: boolean }) {
  const served = results?.C?.served;
  const group = served?.by_group;
  const gap = served?.group_gaps?.coverage;
  const scen4 = results?.C?.by_scenario?.["4"];
  if (!group) {
    return (
      <Section id="fairness" title="Recourse coverage by group" sub="when the model can't approve, does everyone get the same way forward?">
        <p className="cs-caption">The fairness audit results are unavailable, so no coverage numbers are shown.</p>
      </Section>
    );
  }
  const scen4Gap = scen4 ? Math.abs(scen4.by_group.rural_proxy.coverage - scen4.by_group.urban_proxy.coverage) * 100 : null;
  return (
    <Section id="fairness" title="Recourse coverage by group" sub="when the model can't approve, does everyone get the same “way forward”?">
      <div className="cs-health cs-health--three">
        <HealthStat label="Recourse coverage — urban proxy" value={pct(group.urban_proxy.coverage)} hint={`${group.urban_proxy.n_non_approved} non-approved applicants`} />
        <HealthStat label="Recourse coverage — rural proxy" value={pct(group.rural_proxy.coverage)} hint={`${group.rural_proxy.n_non_approved} non-approved applicants`} />
        <HealthStat
          label="Coverage gap (rural − urban)"
          value={gap ? `${(gap.value * 100).toFixed(1)} pts` : "—"}
          hint={gap ? `95% CI [${(gap.lo * 100).toFixed(1)}, ${(gap.hi * 100).toFixed(1)}]` : undefined}
          extra={gap ? <VerdictChip kind="finding" gap={gapDetected(gap)} /> : undefined}
        />
      </div>
      <p className="cs-caption">
        Fairness findings read <strong>Gap detected</strong> when the 95% interval for the group difference excludes zero, and <strong>No gap</strong>{" "}
        when it does not. They are measurements, unlike claims, which are <strong>Verified</strong> or <strong>Not verified</strong>.
      </p>
      {technical ? (
        <div className="cs-table-wrap cs-chart__table">
          <table className="cs-table">
            <caption className="cs-sr-only">Recourse coverage by group and scenario</caption>
            <thead>
              <tr>
                <th scope="col">World</th>
                <th scope="col" className="cs-table__num">Coverage urban</th>
                <th scope="col" className="cs-table__num">Coverage rural</th>
                <th scope="col" className="cs-table__num">Coverage gap</th>
                <th scope="col">Finding</th>
                <th scope="col" className="cs-table__num">Cost urban</th>
                <th scope="col" className="cs-table__num">Cost rural</th>
              </tr>
            </thead>
            <tbody>
              {[["served", served] as const, ...Object.entries(results.C.by_scenario ?? {})].map(([key, value]) => {
                const w = value as {
                  by_group: Record<"urban_proxy" | "rural_proxy", { coverage: number; mean_cost: number }>;
                  group_gaps: { coverage: { value: number; lo: number; hi: number } };
                };
                const wg = w.group_gaps.coverage;
                return (
                  <tr key={key}>
                    <td>{key === "served" ? "Served model" : SCENARIO_NAME[key] ?? key}</td>
                    <td className="cs-table__num">{pct(w.by_group.urban_proxy.coverage)}</td>
                    <td className="cs-table__num">{pct(w.by_group.rural_proxy.coverage)}</td>
                    <td className="cs-table__num">{(wg.value * 100).toFixed(1)} pts</td>
                    <td>
                      <VerdictChip kind="finding" gap={gapDetected(wg)} />
                    </td>
                    <td className="cs-table__num">{w.by_group.urban_proxy.mean_cost.toFixed(3)}</td>
                    <td className="cs-table__num">{w.by_group.rural_proxy.mean_cost.toFixed(3)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      <Means>
        {`When the model can't approve someone, it suggests up to three realistic changes. In the world where one group's activity was under-recorded, that group got about ${
          scen4Gap === null ? "several" : scen4Gap.toFixed(1)
        } percentage points less help, even though they were just as creditworthy.`}
      </Means>
      {scen4 ? (
        <p className="cs-caption">
          Scenario 4 (measurement bias) coverage: urban {pct(scen4.by_group.urban_proxy.coverage)} vs rural {pct(scen4.by_group.rural_proxy.coverage)}.
        </p>
      ) : null}
      <NotShow>{NOT_SHOW.proxyGroups}</NotShow>
      <NotShow>{NOT_SHOW.causalRecourse}</NotShow>
    </Section>
  );
}
