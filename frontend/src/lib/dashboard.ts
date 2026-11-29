/**
 * Plain-language rules for the applicant dashboard.
 *
 * Everything here is deliberately conservative: the dashboard shows a range,
 * never one exact percentage, and it never promises an outcome — a step
 * "would improve your estimate", it does not approve anything.
 */
import type { Contribution, FeatureKey, RecourseChange, Thresholds } from "../api";
import i18n from "../i18n";
import { formatFeature } from "../api";
import type { PictogramName } from "../design/pictograms";
import { overlapsThreshold, type EstimateRange } from "./stats";

/** Shared layout ID for the Home and Result gauges. */
export const APPLICANT_GAUGE = "applicant-gauge";

export type Verdict = "too-close" | "above-line" | "in-band" | "below-line" | "unavailable";

/**
 * Where the honest range sits relative to the policy lines. Overlap wins: an
 * interval that touches a line is "too close to call" and no verdict is shown.
 */
export function verdictFor(range: EstimateRange | null, thresholds: Thresholds): Verdict {
  if (!range) return "unavailable";
  if (
    overlapsThreshold(range.low, range.high, thresholds.refer) ||
    overlapsThreshold(range.low, range.high, thresholds.approve)
  ) {
    return "too-close";
  }
  if (range.low >= thresholds.approve) return "above-line";
  if (range.high < thresholds.refer) return "below-line";
  return "in-band";
}

/**
 * A record whose values are read from the active locale at access time, so a language
 * switch re-labels everything on the next render without new call sites.
 */
function localised<K extends string>(keys: readonly K[], read: (key: K) => string): Record<K, string> {
  const out = {} as Record<K, string>;
  for (const key of keys) Object.defineProperty(out, key, { get: () => read(key), enumerable: true });
  return out;
}

const VERDICTS = ["too-close", "above-line", "in-band", "below-line", "unavailable"] as const;
const VERDICT_KEY: Record<Verdict, string> = {
  "too-close": "tooClose",
  "above-line": "above",
  "in-band": "inBand",
  "below-line": "below",
  unavailable: "unavailable",
};

/** Short state label — the "too close" wording is fixed by the design brief. */
export const VERDICT_LABEL: Record<Verdict, string> = localised(VERDICTS, (v) =>
  i18n.t(`dash.verdict.${VERDICT_KEY[v]}`),
);

/** One plain sentence under the gauge. Never a promise, never a bare number. */
export const VERDICT_SUMMARY: Record<Verdict, string> = localised(VERDICTS, (v) =>
  i18n.t(`dash.summary.${VERDICT_KEY[v]}`),
);

/** How the estimate would shift after a what-if change, in words only. */
export function whatIfSentence(delta: number): string {
  if (!Number.isFinite(delta) || Math.abs(delta) < 0.005) return i18n.t("dash.whatifSame");
  return delta > 0 ? i18n.t("dash.whatifHigher") : i18n.t("dash.whatifLower");
}

/** A feature's name in the active language; the API's English label is the fallback. */
export function featureLabel(feature: string, fallback: string): string {
  return i18n.t(`feature.${feature}`, { defaultValue: fallback });
}

/**
 * A reason in the active language. The API sends `reason_key` (+ `params`) for exactly this;
 * older logs without it fall back to the feature/effect key, then to the API's English text.
 */
export function reasonText(entry: Pick<Contribution, "feature" | "effect" | "reason" | "reason_key" | "params">): string {
  const key = entry.reason_key ?? `reason.${entry.feature}.${entry.effect === "raises" ? "helps" : "hurts"}`;
  return i18n.exists(key) ? i18n.t(key, entry.params ?? {}) : entry.reason;
}

/** Feature → pictogram, from the five the dashboard is allowed to use. */
export const FACTOR_PICTOGRAM: Partial<Record<FeatureKey | "age", PictogramName>> = {
  business_vintage_months: "shop",
  transaction_frequency: "calendar",
  recharge_interval_cv: "phone-recharge",
  digital_engagement_score: "phone-recharge",
  loan_amount_requested: "rupee",
  transaction_amount_stability: "rupee",
  inventory_turnover_sim: "stock-boxes",
  age: "calendar",
};

export function factorPictogram(feature: string): PictogramName {
  return FACTOR_PICTOGRAM[feature as FeatureKey] ?? "rupee";
}

/** End labels for the what-if sliders (locale keys under dash.ends): left and right of the track. */
const FEATURE_END_KEYS: Partial<Record<FeatureKey, { left: string; right: string }>> = {
  transaction_frequency: { left: "fewer", right: "more" },
  recharge_interval_cv: { left: "steadier", right: "irregular" },
  transaction_amount_stability: { left: "steadier", right: "variable" },
  inventory_turnover_sim: { left: "slower", right: "faster" },
  digital_engagement_score: { left: "less", right: "more" },
  loan_amount_requested: { left: "smaller", right: "larger" },
};

export function featureEnds(feature: string): { left: string; right: string } {
  const keys = FEATURE_END_KEYS[feature as FeatureKey] ?? { left: "lower", right: "higher" };
  return { left: i18n.t(`dash.ends.${keys.left}`), right: i18n.t(`dash.ends.${keys.right}`) };
}

/** Below this fraction of the feature's range, a step is only "borderline". */
export const SMALL_CHANGE_FRACTION = 0.05;

export interface LadderStep {
  key: string;
  title: string;
  /** Plain sentence using the fixed "would improve your estimate" wording. */
  sentence: string;
  /** 0–1: how far the applicant already is towards this step. */
  progress: number;
  /** True when the change is under 5% of the feature's range. */
  small: boolean;
  current: string;
  target: string;
}

interface FeatureInfoLike {
  feature: string;
  label: string;
  min: number;
  max: number;
  direction: number;
}

/**
 * The goal ladder: at most three steps, each with a progress bar. Steps that
 * move a feature by under 5% of its range are labelled "small change,
 * borderline" instead of being sold as an outcome.
 */
export function buildLadder(
  changes: readonly RecourseChange[],
  features: readonly FeatureInfoLike[],
): LadderStep[] {
  return changes.slice(0, 3).flatMap((change) => {
    const info = features.find((entry) => entry.feature === change.feature);
    if (!info) return [];
    const size = info.max - info.min;
    if (!(size > 0)) return [];
    const delta = Math.abs(change.suggested - change.current);
    if (delta === 0) return [];
    const small = delta / size < SMALL_CHANGE_FRACTION;
    const current = formatFeature(change.feature, change.current);
    const target = formatFeature(change.feature, change.suggested);
    const progress =
      info.direction < 0
        ? change.current > 0
          ? Math.min(1, change.suggested / change.current)
          : 0
        : change.suggested > 0
          ? Math.min(1, change.current / change.suggested)
          : 0;

    const label = featureLabel(change.feature, info.label);
    return [
      {
        key: change.feature,
        title: label,
        sentence: i18n.t(small ? "dash.ladderSmall" : "dash.ladderStep", { label, current, target }),
        progress: Number.isFinite(progress) ? Math.max(0, progress) : 0,
        small,
        current,
        target,
      },
    ];
  });
}

/** Copy for the ladder when there is nothing to step through. */
export const LADDER_EMPTY: Record<"not-applicable" | "infeasible" | "none", string> = localised(
  ["not-applicable", "infeasible", "none"] as const,
  (key) =>
    i18n.t(
      key === "not-applicable" ? "dash.ladderNotApplicable" : key === "infeasible" ? "dash.ladderInfeasible" : "dash.ladderNone",
    ),
);
