// Typed client for the CreditSetu FastAPI backend (src/api).

import { ensureFreshSession } from "../api";
import { apiInit, apiUrl } from "../lib/apiUrl";
export type Decision = "APPROVE" | "REFER" | "REJECT";
export type RecourseStatus = "not_applicable" | "found" | "infeasible";

export const FEATURE_KEYS = [
  "recharge_interval_cv",
  "transaction_frequency",
  "transaction_amount_stability",
  "inventory_turnover_sim",
  "digital_engagement_score",
  "loan_amount_requested",
  "business_vintage_months",
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];
export type Features = Record<FeatureKey, number> & { age?: number | null };

export interface Contribution {
  feature: FeatureKey;
  label: string;
  unit: string;
  value: number;
  shap: number;
  share: number;
  effect: "raises" | "lowers";
  reason: string;
}

export interface RecourseChange {
  feature: FeatureKey;
  label: string;
  unit: string;
  current: number;
  suggested: number;
  cost: number | null;
  plain_text: string;
}

export interface Recourse {
  status: RecourseStatus;
  current_probability: number;
  target: number;
  changes: RecourseChange[];
  cost: number | null;
  new_probability: number | null;
  violations: string[];
  max_features: number;
  max_reachable_probability?: number | null;
}

export interface Thresholds {
  approve: number;
  refer: number;
}

export interface ScoreResponse {
  score_id: number | null;
  applicant_id: number | null;
  scored_at: string | null;
  model_version: string;
  probability: number;
  raw_probability: number;
  decision: Decision;
  thresholds: Thresholds;
  explanation: {
    units: string;
    base_value: number;
    margin: number;
    raw_probability: number;
    contributions: Contribution[];
  };
  stability: { value: number; k: number; noise_level: number; perturbations: number } | null;
  recourse: Recourse;
}

export interface WhatIfResponse {
  probability: number;
  decision: Decision;
  thresholds: Thresholds;
  top_contributions: Contribution[];
}

export interface ApplicantSummary {
  applicant_id: number;
  reference: string | null;
  created_at: string;
  n_scores: number;
  latest: {
    score_id: number;
    scored_at: string;
    model_version: string;
    probability: number;
    decision: Decision;
    recourse_status: RecourseStatus;
  } | null;
}

export interface ApplicantDetail {
  applicant_id: number;
  reference: string | null;
  created_at: string;
  features: Features;
  history: ScoreResponse[];
}

export interface FeatureInfo {
  feature: FeatureKey | "age";
  label: string;
  unit: string;
  min: number;
  max: number;
  actionable: boolean;
  direction: number;
  recourse_weight: number | null;
  cap_frac: number;
}

export interface CI {
  value: number;
  lo: number;
  hi: number;
}

export interface SensitivityRow {
  threshold: number;
  approval_rate: number;
  default_rate_approved: number | null;
  good_payers_declined: number;
  defaulters_approved: number;
}

export interface ModelCard {
  model_version: string;
  trained_at: string;
  model: { family: string; calibration: string; hyperparameters: Record<string, number>; features: string[]; tuning: string };
  decision_policy: { approve_threshold: number; refer_threshold: number; rule: string; derivation: string };
  generation_params: Record<string, unknown>;
  thresholds: Thresholds;
  test_metrics: {
    point: Record<string, number>;
    ci95_block_bootstrap: Record<string, CI>;
    ceiling_auc: number;
    n_train: number;
    n_test: number;
    train_base_repay_rate: number;
    test_repay_rate: number;
    decision_mix_test: Record<Decision, number>;
    test_period: [string, string];
  };
  threshold_sensitivity: SensitivityRow[];
  reliability: { bins: { mean_predicted: number; observed: number; n: number }[] };
  features: FeatureInfo[];
  limitations: string[];
  samples: { label: string; features: Features }[];
}

export interface ClaimRow {
  id: string;
  section: string;
  statement: string;
  status: "PASS" | "FAIL" | "MISSING";
  evidence: string;
}

// The experiment results file is large and loosely structured; pages pick what they need.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Results = any;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  await ensureFreshSession();
  // apiInit: the session cookie on the web, the bearer token in the Android app.
  const res = await fetch(apiUrl(`/api/platform${path}`), apiInit({
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers as Record<string, string> | undefined) },
  }));
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (typeof body.detail === "string") detail = body.detail;
      else if (Array.isArray(body.detail))
        detail = body.detail.map((d: { loc: string[]; msg: string }) => `${d.loc.slice(-1)[0]}: ${d.msg}`).join("; ");
    } catch {
      /* keep status text */
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export const api = {
  modelCard: () => request<ModelCard>("/model-card"),
  results: () => request<Results>("/research/results"),
  claims: () => request<ClaimRow[]>("/research/claims"),
};

// --- formatting helpers ----------------------------------------------------------------
export const pct = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || Number.isNaN(v) ? "—" : `${(v * 100).toFixed(digits)}%`;

export const num = (v: number | null | undefined, digits = 3) =>
  v === null || v === undefined || Number.isNaN(v) ? "—" : v.toFixed(digits);

export function formatFeature(feature: string, v: number): string {
  switch (feature) {
    case "loan_amount_requested":
      return `₹${Math.round(v).toLocaleString("en-IN")}`;
    case "transaction_frequency":
      return `${v.toFixed(0)}/mo`;
    case "business_vintage_months":
      return `${v.toFixed(0)} mo`;
    case "inventory_turnover_sim":
      return `${v.toFixed(1)}×/yr`;
    case "age":
      return `${v.toFixed(0)} yrs`;
    default:
      return v.toFixed(2);
  }
}

export const DECISION_TEXT: Record<Decision, string> = {
  APPROVE: "Approve",
  REFER: "Refer to officer",
  REJECT: "Decline",
};
