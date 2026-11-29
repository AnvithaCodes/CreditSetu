import type { Results } from "../api";

/* ------------------------------------------------------------------------------------------
 * Typed reads of the experiment results (GET /api/research/results, i.e. outputs/results.json)
 * for the research lab. Nothing here invents a number: every value is read from the file, and
 * the flag-rule replay re-applies the rule frozen in src/fairness_audit.py to stored values.
 * ---------------------------------------------------------------------------------------- */

export type ScenarioId = "1" | "2" | "3" | "4";
export type Verdict = "none" | "disparity" | "indirect";

/** The four oracle worlds (src/synthetic_generator.py, locked before the audit ran). */
export const SCENARIOS: Array<{ id: ScenarioId; name: string; world: string }> = [
  { id: "1", name: "No disparity", world: "Region is independent of everything: the control world." },
  {
    id: "2",
    name: "Compensating proxy",
    world: "Region correlates with legitimate features in opposite directions, so true repayment is equal.",
  },
  {
    id: "3",
    name: "Real outcome gap",
    world: "Rural applicants transact less and genuinely repay less because of it.",
  },
  {
    id: "4",
    name: "Measurement bias",
    world: "Rural behaviour is identical, but their activity is under-recorded, so the model under-scores them.",
  },
];

export interface Interval {
  lo: number;
  hi: number;
}

export interface AuditRun {
  dp: number;
  eod: number;
  cal: number;
  ci: { dp: Interval; eod: Interval; cal: Interval };
  flags: { disparity: boolean; indirect: boolean };
  verdict: Verdict;
  rule: { dpEod: number; cal: number };
}

export interface OracleWorld {
  id: ScenarioId;
  expected: Verdict;
  verdicts: Verdict[];
  matchRate: number;
  mean: { dp: number; eod: number; cal: number };
  first: AuditRun;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const numOr = (v: unknown, fallback = Number.NaN) => (typeof v === "number" ? v : fallback);
const pair = (v: unknown): Interval => {
  const a = Array.isArray(v) ? v : [];
  return { lo: numOr(a[0]), hi: numOr(a[1]) };
};

function auditRun(raw: unknown): AuditRun {
  const r = obj(raw);
  const ci = obj(r.ci95);
  const flags = obj(r.flags);
  const rule = obj(r.rule);
  return {
    dp: numOr(r.demographic_parity_diff),
    eod: numOr(r.equal_opportunity_diff),
    cal: numOr(r.group_calibration_gap),
    ci: { dp: pair(ci.dp), eod: pair(ci.eod), cal: pair(ci.cal) },
    flags: { disparity: flags.disparity === true, indirect: flags.indirect === true },
    verdict: (r.verdict as Verdict) ?? "none",
    rule: { dpEod: numOr(rule.dp_eod_tolerance, 0.05), cal: numOr(rule.cal_tolerance, 0.01) },
  };
}

/** D.oracle: the four worlds, their mean gaps over seeds and the first run's full audit. */
export function oracleWorlds(results: Results | null | undefined): OracleWorld[] {
  const oracle = obj(obj(obj(results).D).oracle);
  return SCENARIOS.filter((s) => oracle[s.id]).map((s) => {
    const w = obj(oracle[s.id]);
    return {
      id: s.id,
      expected: (w.expected as Verdict) ?? "none",
      verdicts: (Array.isArray(w.verdicts) ? w.verdicts : []) as Verdict[],
      matchRate: numOr(w.match_rate),
      mean: { dp: numOr(w.mean_dp), eod: numOr(w.mean_eod), cal: numOr(w.mean_cal_gap) },
      first: auditRun(w.first_run),
    };
  });
}

// --- the frozen flag rule, replayed -------------------------------------------------------
const signed = (v: number, d = 3) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(d)}`;
const abs3 = (v: number) => Math.abs(v).toFixed(3);
const ciText = (c: Interval) => `[${signed(c.lo)}, ${signed(c.hi)}]`;
const excludesZero = (c: Interval) => c.lo > 0 || c.hi < 0;

export interface ReplayStep {
  id: "dp" | "eod" | "disparity" | "cal" | "verdict";
  label: string;
  text: string;
  fires: boolean;
}

function gapStep(id: "dp" | "eod", label: string, value: number, ci: Interval, tol: number): ReplayStep {
  const big = Math.abs(value) > tol;
  const sure = excludesZero(ci);
  const name = id.toUpperCase();
  const text = !big
    ? `|${name}| = ${abs3(value)} ≤ ${tol.toFixed(2)}, so ${name} does not flag.`
    : sure
      ? `|${name}| = ${abs3(value)} > ${tol.toFixed(2)} and its 95% CI ${ciText(ci)} excludes 0 (p < 0.05), so ${name} flags.`
      : `|${name}| = ${abs3(value)} > ${tol.toFixed(2)}, but its 95% CI ${ciText(ci)} includes 0, so ${name} does not flag.`;
  return { id, label, text, fires: big && sure };
}

/**
 * Re-applies the rule frozen in src/fairness_audit.py to one stored audit run, step by step:
 * disparity = (|DP| > tol and CI excludes 0) or (|EOD| > tol and CI excludes 0);
 * indirect = CAL > +cal_tol and CAL's CI lower bound > 0; verdict = indirect, else disparity,
 * else none. The last step compares with the verdict the run stored.
 */
export function replayRule(run: AuditRun, expected?: Verdict): ReplayStep[] {
  const { dpEod, cal: calTol } = run.rule;
  const dp = gapStep("dp", "Demographic parity", run.dp, run.ci.dp, dpEod);
  const eod = gapStep("eod", "Equal opportunity", run.eod, run.ci.eod, dpEod);
  const disparity = dp.fires || eod.fires;
  const indirect = run.cal > calTol && run.ci.cal.lo > 0;
  const calText = indirect
    ? `CAL = ${signed(run.cal)} > +${calTol.toFixed(2)} and its CI lower bound ${signed(run.ci.cal.lo)} > 0, so the indirect flag is raised (the group is under-scored).`
    : run.cal > calTol
      ? `CAL = ${signed(run.cal)} > +${calTol.toFixed(2)}, but its CI lower bound ${signed(run.ci.cal.lo)} is not above 0, so no indirect flag.`
      : `CAL = ${signed(run.cal)} is not above +${calTol.toFixed(2)}, so no indirect flag${run.cal < 0 ? " (below 0 the group is over-scored, not under-scored)" : ""}.`;
  const verdict: Verdict = indirect ? "indirect" : disparity ? "disparity" : "none";
  const agrees = verdict === run.verdict;
  const oracle = expected ? ` The oracle expected “${expected}”: ${verdict === expected ? "match" : "mismatch"}.` : "";
  return [
    dp,
    eod,
    {
      id: "disparity",
      label: "Disparity flag",
      text: disparity ? "DP or EOD flagged, so the disparity flag is raised." : "Neither DP nor EOD flagged, so no disparity flag.",
      fires: disparity,
    },
    { id: "cal", label: "Calibration gap", text: calText, fires: indirect },
    {
      id: "verdict",
      label: "Verdict",
      text: `Verdict: ${verdict}${indirect && disparity ? " (indirect takes precedence over disparity)" : ""}.${
        agrees ? "" : ` The stored verdict was “${run.verdict}”.`
      }${oracle}`,
      fires: verdict !== "none",
    },
  ];
}

// --- mitigation trade-off -----------------------------------------------------------------
export type MethodKey = "M0_none" | "M1_group_recalibration" | "M2_equal_opportunity_thresholds";
export const METHODS: Array<{ key: MethodKey; short: string; name: string }> = [
  { key: "M0_none", short: "M0", name: "No mitigation" },
  { key: "M1_group_recalibration", short: "M1", name: "Group recalibration" },
  { key: "M2_equal_opportunity_thresholds", short: "M2", name: "Equal-opportunity thresholds" },
];

export interface MeanSd {
  mean: number;
  sd: number;
  n: number;
}

export interface MitigationRow {
  key: MethodKey;
  dp: MeanSd;
  eod: MeanSd;
  cal: MeanSd;
  auc: MeanSd;
  approval: MeanSd;
  ruralDefault: MeanSd;
  urbanDefault: MeanSd;
  ruralApproval: MeanSd;
  urbanApproval: MeanSd;
  flagged: number;
  runs: number;
}

const ms = (v: unknown): MeanSd => {
  const o = obj(v);
  return { mean: numOr(o.mean), sd: numOr(o.sd, 0), n: numOr(o.n, 0) };
};

/** M[scenario].summary for M0 / M1 / M2; null when the protocol did not run that world. */
export function mitigation(results: Results | null | undefined, scenario: ScenarioId): MitigationRow[] | null {
  const summary = obj(obj(obj(obj(results).M)[scenario]).summary);
  if (!summary.M0_none) return null;
  return METHODS.filter((m) => summary[m.key]).map((m) => {
    const s = obj(summary[m.key]);
    const g = obj(s.by_group);
    const rural = obj(g.rural_proxy);
    const urban = obj(g.urban_proxy);
    const verdicts = (Array.isArray(s.verdicts) ? s.verdicts : []) as string[];
    return {
      key: m.key,
      dp: ms(s.dp),
      eod: ms(s.eod),
      cal: ms(s.cal_gap),
      auc: ms(s.auc),
      approval: ms(s.approval_rate),
      ruralDefault: ms(rural.default_rate_among_approved),
      urbanDefault: ms(urban.default_rate_among_approved),
      ruralApproval: ms(rural.approval_rate),
      urbanApproval: ms(urban.approval_rate),
      flagged: verdicts.filter((v) => v !== "none").length,
      runs: verdicts.length,
    };
  });
}

export function expectationsStated(results: Results | null | undefined): string[] {
  const list = obj(obj(results).M).expectations_stated_before_running;
  return Array.isArray(list) ? (list as string[]) : [];
}

// --- reliability --------------------------------------------------------------------------
export interface Bin {
  predicted: number;
  observed: number;
  n: number;
}

/** The served calibrator's reliability bins on the held-out future (B.primary, "[served]"). */
export function reliabilityBins(results: Results | null | undefined): Bin[] {
  const primary = obj(obj(obj(results).B).primary);
  const key = Object.keys(primary).find((k) => k.includes("[served]"));
  const bins = key ? obj(primary[key]).reliability : null;
  return (Array.isArray(bins) ? bins : [])
    .map((b) => ({ predicted: numOr(obj(b).mean_predicted), observed: numOr(obj(b).observed), n: numOr(obj(b).n, 0) }))
    .filter((b) => Number.isFinite(b.predicted) && Number.isFinite(b.observed))
    .sort((a, b) => a.predicted - b.predicted);
}

/** The bin whose mean prediction is nearest to `p` (the scrubber snaps to real bins only). */
export function binAt(bins: Bin[], p: number): Bin | null {
  let best: Bin | null = null;
  for (const b of bins) if (!best || Math.abs(b.predicted - p) < Math.abs(best.predicted - p)) best = b;
  return best;
}

export function binSentence(bin: Bin): string {
  const said = Math.round(bin.predicted * 100);
  const did = (bin.observed * 100).toFixed(1);
  const per10 = Math.round(bin.observed * 10);
  return `When the model said about ${said}%, ${did}% actually repaid: roughly ${per10} in 10 (n = ${bin.n.toLocaleString("en-IN")}).`;
}

// --- calibration drift by quarter ------------------------------------------------------------
export interface Quarter {
  quarter: string;
  split: string;
  n: number;
  predicted: number;
  observed: number;
  gap: number; // predicted − observed (> 0: over-predicts repayment)
  alert: boolean;
}

export function driftQuarters(results: Results | null | undefined): { quarters: Quarter[]; limit: number | null } {
  const r = obj(results);
  const limitRaw = obj(r.monitoring).calibration_gap_limit;
  const limit = typeof limitRaw === "number" ? limitRaw : null;
  const rows = obj(r.primary).calibration_by_quarter;
  const quarters = (Array.isArray(rows) ? rows : []).map((q) => {
    const o = obj(q);
    const predicted = numOr(o.mean_predicted);
    const observed = numOr(o.observed);
    const gap = predicted - observed;
    return {
      quarter: String(o.quarter ?? ""),
      split: String(o.split ?? ""),
      n: numOr(o.n, 0),
      predicted,
      observed,
      gap,
      alert: limit !== null && Math.abs(gap) > limit,
    };
  });
  return { quarters, limit };
}

// --- claims --------------------------------------------------------------------------------
export const STRANDS: Record<string, string> = {
  A: "Model family",
  B: "Calibration",
  C: "Recourse",
  D: "Fairness audit",
  E: "Explanations",
  M: "Mitigation",
  R: "Real data",
  X: "Cross-checks",
};

export const fmtSigned = signed;
