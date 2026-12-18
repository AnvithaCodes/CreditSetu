// Typed client for the CreditSetu FastAPI backend (src/api).
import { apiCredentials, apiUrl, authHeaders } from "./lib/apiUrl";
import { tokenMode } from "./lib/platform";
import { accessExpired, accessToken, clearTokens, loadTokens, refreshToken, saveTokens, type TokenPair } from "./lib/tokenStore";
export type Decision = "APPROVE" | "REFER" | "REJECT";
export type RecourseStatus = "not_applicable" | "found" | "infeasible";
/** Row provenance: "simulation" rows come from the seeded demo simulator (LIVE_SIM=1);
 * null / absent = a legacy row written before provenance was recorded (those were live). */
export type Source = "live" | "simulation";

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

/** One of the signed-in applicant's loan applications (GET /me/applications). */
export interface MyLoan {
  applicant_id: string;
  reference: string | null;
  loan_amount_requested: number;
  created_at: string;
  decision: Decision | null;
  scored_at: string | null;
}

export interface Contribution {
  feature: FeatureKey;
  label: string;
  unit: string;
  value: number;
  shap: number;
  share: number;
  effect: "raises" | "lowers";
  reason: string;
  reason_key?: string | null;
  params?: Record<string, number> | null;
}

export interface RecourseChange {
  feature: FeatureKey;
  label: string;
  unit: string;
  current: number;
  suggested: number;
  cost: number | null;
  plain_text: string;
  action_key?: string | null;
  params?: { from: number; to: number } | null;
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

/** Constellation: a similarity map, not a risk map. Nearby points had similar inputs;
 *  the axes have no risk meaning and distance is not a score. */
export interface NeighbourDelta {
  feature: string;
  label: string;
  applicant: number;
  neighbour: number;
  delta: number;
}

export interface Neighbour {
  id: string;
  distance: number;
  x: number;
  y: number;
  p: number;
  band: Decision;
  deltas: NeighbourDelta[];
}

export interface ConstellationPoint {
  id: string;
  x: number;
  y: number;
  p: number;
  band: Decision;
  /** The sampled synthetic applicant's requested loan (INR); null on older bundles. */
  loan_amount?: number | null;
}

export interface Constellation {
  note: "similarity map, not a risk map";
  model_version: string;
  features: string[];
  explained_variance_ratio: number[];
  components: number[][];
  n_train: number;
  points: ConstellationPoint[];
}

export interface ScoreResponse {
  /** Ledger hash chain (GET /ledger/verify); null only on rows not yet backfilled. */
  prev_hash?: string | null;
  row_hash?: string | null;
  score_id: number | null;
  applicant_id: string | null;
  scored_at: string | null;
  source?: Source | null;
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
  /** [x, y] on the constellation; null for stored history. */
  position?: [number, number] | null;
  neighbours?: Neighbour[] | null;
}

export interface WhatIfResponse {
  probability: number;
  decision: Decision;
  thresholds: Thresholds;
  top_contributions: Contribution[];
  position?: [number, number] | null;
  neighbours?: Neighbour[] | null;
}

export interface ApplicantSummary {
  applicant_id: string;
  reference: string | null;
  created_at: string;
  source?: Source | null;
  n_scores: number;
  latest: {
    score_id: number;
    scored_at: string;
    model_version: string;
    probability: number;
    raw_probability?: number | null;
    decision: Decision;
    recourse_status: RecourseStatus;
    top_k_stability?: number | null;
    source?: Source | null;
  } | null;
  /** The officer's latest override of the latest score; the model's decision above is unchanged. */
  override?: { decision: Decision; at: string; actor: string } | null;
}

export interface ApplicantDetail {
  applicant_id: string;
  reference: string | null;
  created_at: string;
  features: Features;
  history: ScoreResponse[];
  audit: AuditEventOut[];
  /** Consent history, oldest first; the last entry is the current consent. */
  consents?: ConsentEventOut[];
}

export interface ConsentPurposes {
  decision: boolean;
  human_review: boolean;
  research: boolean;
}

/** One append-only, hash-chained consent event (POST /applicants/{id}/consent). */
export interface ConsentEventOut {
  id: number;
  applicant_id: string;
  created_at: string;
  actor: string;
  purposes: ConsentPurposes;
  prev_hash?: string | null;
  row_hash?: string | null;
}

/** GET /ledger/verify -- re-hash of every chained table. */
export interface LedgerVerify {
  ok: boolean;
  tables: Record<string, { rows: number; head: string }>;
  first_broken: { table: string; index: number; id: number; reason: string } | null;
  /** Present when an anchor (a row_hash recorded earlier) was passed. */
  anchor?: { hash: string; found: boolean; table: string | null; index: number | null } | null;
}

export interface AuditEventOut {
  prev_hash?: string | null;
  row_hash?: string | null;
  id: number;
  applicant_id: string;
  created_at: string;
  actor: string;
  kind: "override" | "note";
  decision: Decision | null;
  reason: string | null;
  model_version: string;
  thresholds: Thresholds;
  detail: Record<string, unknown> | null;
}

export interface AuditEntry {
  kind: "decision" | "override" | "note" | "consent";
  ref: string;
  applicant_id: string;
  reference: string | null;
  at: string;
  decision: Decision | null;
  probability: number | null;
  model_version: string | null;
  thresholds: Thresholds | null;
  reason: string | null;
  actor: string | null;
  /** Decision rows only; null on officer-event rows. */
  source?: Source | null;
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
  fairness_receipt?: {
    context_only_features: Array<{ feature: string; label: string }>;
    excluded_attributes: string[];
    audit_flag_rule: string;
  };
}

export interface ClaimRow {
  id: string;
  section: string;
  /** A-E, M (mitigation), R (real data) or X (cross-checks). */
  strand?: string;
  statement: string;
  status: "PASS" | "FAIL" | "MISSING";
  evidence: string;
  /** Where the executable check lives (src/claims.py). */
  code?: { file: string; line: number; function: string; source: string };
}

/** GET /research/provenance -- where every research number comes from. */
export interface Provenance {
  source: ResearchSource;
  file: string | null;
  started: string | null;
  runtime_s: number | null;
  quick: boolean;
  n: number | null;
  signal_strength: string | null;
  generator: Record<string, number>;
  seeds: Record<string, number[]>;
  real_datasets: Array<{ name: string; n: number | null; source: string | null }>;
  synthetic_label: string;
}

/** GET /applicants/{id}/passport — one-page, applicant-facing decision summary. */
export interface PassportBand {
  label: string;
  mean_predicted: number;
  observed: number;
  n: number;
}

export interface PassportRange {
  low: number;
  high: number;
  estimate: number;
  n: number;
  confidence: number;
}

export interface PassportReason {
  feature: string;
  label: string;
  text: string;
  effect: "raises" | "lowers";
}

/** GET /verify/{code}: band, range and model version only -- no PII. */
export interface PassportVerification {
  valid: true;
  band: CreditPassport["band"];
  probability_range: CreditPassport["probability_range"];
  model_version: string;
  scored_at: string;
  synthetic: boolean;
}

/** GET /public/verify/{code}: verification + ledger hash chain integrity status -- no PII. */
export interface PublicPassportVerification {
  status: "verified" | "tampered" | "not_found";
  valid: boolean;
  ledger_valid: boolean;
  tampered: boolean;
  band: CreditPassport["band"];
  probability_range: CreditPassport["probability_range"];
  model_version: string | null;
  scored_at: string | null;
  ledger_reason?: string | null;
  synthetic: boolean;
}

export interface TeachbackRequest {
  language: string;
  q1_choice: "approved" | "review" | "below";
  q2_choice: "estimate_only" | "guaranteed" | "unsure";
}

export interface TeachbackResponse {
  recorded: boolean;
  q1_correct: boolean;
  q2_correct: boolean;
  all_correct: boolean;
  expected_q1: "approved" | "review" | "below";
  expected_q2: "estimate_only";
}

export interface ComprehensionSummary {
  total_responses: number;
  q1_accuracy: number;
  q2_accuracy: number;
  both_correct_rate: number;
  by_language: Array<{
    language: string;
    total: number;
    q1_accuracy: number;
    q2_accuracy: number;
    both_correct_rate: number;
  }>;
  anonymised: true;
}

export interface CreditPassport {
  applicant_id: string;
  reference: string | null;
  generated_at: string;
  score_id: number;
  scored_at: string;
  model_version: string;
  decision: Decision;
  probability: number;
  band: PassportBand | null;
  probability_range: PassportRange | null;
  reasons: PassportReason[];
  /** When the consent in force at the decision was given; null if it was withdrawn then. */
  consent_at: string | null;
  /** The decision was recorded while consent for decisions was withdrawn. */
  decided_without_consent?: boolean;
  /** The newest consent event withdrew use for decisions. */
  consent_withdrawn?: boolean;
  verification_code: string;
  synthetic: boolean;
}

/** One bucket of the10-band calibrated-probability histogram. */
export interface BandCount {
  label: string;
  lo: number;
  hi: number;
  count: number;
}

/** GET /portfolio/summary — officer overview strip aggregates. */
export interface PortfolioSummary {
  generated_at: string;
  total_applicants: number;
  total_scores: number;
  /** Simulated score rows inside these aggregates (0 with include_simulation=false). */
  simulation_scores?: number;
  pending_refers: number;
  /** null while the queue is empty. */
  approval_rate: number | null;
  median_decision_hours: number | null;
  model_version: string | null;
  model_versions: number;
  drift: boolean;
  thresholds: Thresholds;
  bands: BandCount[];
}

// The experiment results file is large and loosely structured; pages pick what they need.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Results = any;

/** Which experiment run backs a research response: the full protocol or `reproduce --quick`. */
export type ResearchSource = "full" | "quick";

/** GET /research/claims */
export interface ClaimsResponse {
  source: ResearchSource;
  file: string;
  claims: ClaimRow[];
}

/** POST /me/review-request, POST /applicants/{id}/access */
export interface CaseEventOut {
  id: number;
  applicant_id: string;
  created_at: string;
  actor: string;
  kind: "review_request" | "access";
  detail: Record<string, string> | null;
  row_hash: string | null;
}

/** GET /me/timeline: newest first; decisions carry the decision only, never the probability. */
export interface TimelineItem {
  at: string;
  kind: "submitted" | "decision" | "override" | "consent" | "review_request" | "access";
  by: "you" | "model" | "officer";
  detail: Record<string, string | boolean | null>;
}

/** GET /me/data-sources */
export interface DataSource {
  id: "upi" | "recharge" | "gst";
  features: string[];
  retention_days: number;
  last_sync: string;
  in_use: boolean;
}

/** POST /me/data-sources/sync: a re-check of one source. The demo's sources are synthetic and
 *  captured once, so `new_records` is 0 and nothing changes; `checked_at` is when it looked. */
export interface DataSourceSync {
  id: DataSource["id"];
  checked_at: string;
  last_sync: string;
  new_records: number;
  synthetic: boolean;
}

/** A non-2xx API answer; `status` lets callers tell "not linked" (404) from a failure. */
// --- Officer console (slice 18) ----------------------------------------------------------
export interface SimStatus {
  enabled: boolean;
  running: boolean;
  seed: number | null;
  interval_s: number | null;
  emitted: number;
  started_at: string | null;
  max_events: number | null;
}

/** One `decision` frame on /api/stream/decisions. */
export interface DecisionEvent {
  score_id: number;
  applicant_id: string;
  reference?: string | null;
  decision: Decision;
  probability: number;
  model_version: string;
  scored_at: string;
  source?: Source | null;
}

/** One `override` frame on /api/stream/decisions. */
export interface OverrideEvent {
  event_id: number;
  applicant_id: string;
  decision: Decision;
  previous_decision: Decision | null;
  actor: string;
  created_at: string;
}

export interface AttentionItem {
  applicant_id: string;
  reference: string | null;
  why: "escalated" | "review_request" | "aged_refer";
  since: string;
  hours: number;
  detail: string | null;
}

export interface Attention {
  generated_at: string;
  older_than_hours: number;
  pending_refers: number;
  aged_refers: number;
  ageing: Array<{ label: string; lo_hours: number; hi_hours: number | null; count: number }>;
  items: AttentionItem[];
}

export type LedgerTable = "score_logs" | "audit_events" | "consent_events" | "case_events" | "auth_events";
export type LedgerKind =
  | "decision" | "override" | "note" | "escalate" | "consent" | "review_request" | "access"
  | "register" | "login" | "login_failed" | "locked" | "logout" | "refresh_reuse" | "staff_created" | "invite_redeemed";

export interface LedgerEntry {
  table: LedgerTable;
  id: number;
  index: number;
  at: string | null;
  applicant_id: string | null;
  reference: string | null;
  kind: LedgerKind;
  decision: Decision | null;
  summary: string;
  actor: string | null;
  prev_hash: string | null;
  row_hash: string | null;
}

export interface LedgerEntries {
  table: LedgerTable;
  rows: number;
  matched: number;
  entries: LedgerEntry[];
  next_before_id: number | null;
}

export interface LedgerQuery {
  table: LedgerTable;
  kind?: LedgerKind | null;
  reference?: string | null;
  before_id?: number | null;
  limit?: number;
}

export function ledgerQueryString(q: LedgerQuery): string {
  const params = new URLSearchParams({ table: q.table });
  if (q.kind) params.set("kind", q.kind);
  if (q.reference) params.set("reference", q.reference);
  if (q.before_id) params.set("before_id", String(q.before_id));
  if (q.limit) params.set("limit", String(q.limit));
  return params.toString();
}

import { reportApiFailure, shouldToast } from "./lib/apiErrors";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/* --- Session (slice 23) ------------------------------------------------------------------
 * Web: the session is two httpOnly cookies the server sets (a 15-minute access token, a 7-day
 * refresh token); this code never sees them. Android app (token mode, src/lib/platform.ts): the
 * same pair comes from POST /api/auth/token, is kept in Keystore-backed storage
 * (src/lib/tokenStore.ts) and goes out as Authorization: Bearer. A 401 on any call outside /auth refreshes the
 * session once (one refresh in flight, shared by every caller) and retries; when that fails
 * too, the session has ended and listeners (the AuthProvider) are told. */
let refreshing: Promise<boolean> | null = null;
const expiredListeners = new Set<() => void>();

export function onSessionExpired(fn: () => void): () => void {
  expiredListeners.add(fn);
  return () => expiredListeners.delete(fn);
}

export function refreshSession(): Promise<boolean> {
  refreshing ??= (tokenMode() ? refreshTokens() : fetch(apiUrl("/api/auth/refresh"), {
    method: "POST",
    credentials: apiCredentials(),
  }).then((res) => res.ok, () => false))
    .finally(() => {
      setTimeout(() => (refreshing = null), 0);
    });
  return refreshing;
}

/** Token mode: spend the refresh token for a new pair (single use; reuse ends the session). */
async function refreshTokens(): Promise<boolean> {
  await loadTokens();
  const token = refreshToken();
  if (!token) return false;
  let res: Response;
  try {
    res = await fetch(apiUrl("/api/auth/token"), {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grant_type: "refresh_token", refresh_token: token }),
    });
  } catch {
    return false; // offline: keep the tokens for when the network is back
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) await clearTokens();
    return false;
  }
  await saveTokens((await res.json()) as TokenPair);
  return true;
}

/** Token mode: make sure the in-memory access token is loaded and current before a raw
 *  fetch() (voice, Copilot stream, live polling) adds it with authHeaders(). No-op on the web. */
export async function ensureFreshSession(): Promise<void> {
  if (!tokenMode()) return;
  await loadTokens();
  if (accessExpired() && refreshToken()) await refreshSession();
}

async function send(path: string, init: RequestInit | undefined): Promise<Response> {
  const forcedOffline = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("offline") === "1";
  if (forcedOffline) {
    await (await import("./demo/offline")).probeApi();
  }
  if (tokenMode() && !path.startsWith("/auth/token")) {
    await loadTokens();
    // An offline demo session's placeholder token is only answered by the bundled fixtures:
    // wait for the start-up check to install them rather than sending it to the server.
    if (accessToken()?.startsWith("offline:")) await (await import("./demo/offline")).probeApi();
    // Refresh before a request rather than after its 401 when the access token has run out.
    if (accessExpired() && refreshToken()) await refreshSession();
  }
  return fetch(apiUrl(`/api${path}`), {
    ...init,
    credentials: apiCredentials(),
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
      ...(init?.headers ?? {}),
    },
  });
}

async function request<T>(path: string, init?: RequestInit, opts?: { silent?: boolean }): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  let res: Response;
  try {
    res = await send(path, init);
    if (res.status === 401 && (!path.startsWith("/auth/") || (tokenMode() && path === "/auth/me"))) {
      if (await refreshSession()) res = await send(path, init);
      if (res.status === 401) expiredListeners.forEach((fn) => fn());
    }
  } catch (cause) {
    const { getDemoStatus } = await import("./demo/offline");
    if (!getDemoStatus().fixtures && !opts?.silent && shouldToast(method, null)) {
      reportApiFailure({ method, path: `/api${path}`, status: null, message: "No answer from the server" });
    }
    throw cause;
  }
  if (!res.ok) {
    if (!opts?.silent && shouldToast(method, res.status)) {
      reportApiFailure({ method, path: `/api${path}`, status: res.status, message: `${res.status} ${res.statusText}`.trim() });
    }
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (typeof body.detail === "string") detail = body.detail;
      else if (Array.isArray(body.detail))
        detail = body.detail.map((d: { loc: string[]; msg: string }) => `${d.loc.slice(-1)[0]}: ${d.msg}`).join("; ");
    } catch {
      /* keep status text */
    }
    throw new ApiError(detail, res.status);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

// --- accounts ------------------------------------------------------------------------------
export type DemoPersona = "asha" | "rohan" | "meera";

/** GET /auth/me: the signed-in account (never a password or a full mobile number). */
export interface AccountOut {
  id: string;
  role: "applicant" | "officer" | "researcher";
  display_name: string;
  org_id: string | null;
  language: string | null;
  /** Applicants: masked, last four digits only. */
  mobile: string | null;
  /** Applicants: masked (first letter and domain). */
  email?: string | null;
  employee_id: string | null;
  /** Applicants: their newest application, if any. */
  application_id: string | null;
  /** Which seeded demo account this is ("Try demo"), or null. */
  demo: DemoPersona | null;
}

export interface RegisterInput {
  email: string;
  otp: string;
  name: string;
  password: string;
  /** Optional and unverified; validated only when filled in. */
  mobile?: string | null;
  language?: string | null;
}

export type OtpPurpose = "register" | "reset";

/** POST /auth/otp: the same answer for every well-formed address. The code is never in it. */
export interface OtpSent {
  sent: true;
  expires_in: number;
  resend_after: number;
}

/** GET /auth/otp/status: can this server send codes at all? */
export interface OtpStatus {
  available: boolean;
  channel: "email" | "sms" | "console";
  read_only: boolean;
}

/** What the public landing may show signed out (GET /public/landing). */
export interface PublicSummary {
  total_scores: number;
  simulation_scores: number;
  median_decision_hours: number | null;
}

/** A sample passport scored from a synthetic bundle sample: never anyone's real application,
 *  so it has no verification code. */
export interface SamplePassport {
  label: string;
  decision: Decision;
  band: PassportBand | null;
  probability_range: PassportRange | null;
  verification_code: null;
  synthetic: true;
  sample: true;
}

/** Every hash chain (decisions, audit events, consent events) re-verified end to end. */
export interface LedgerStatus {
  valid: boolean;
  rows: number;
  chains: number;
}

/** How many registered claims pass when re-checked against the stored results. */
export interface ClaimsSummary {
  source: string;
  total: number;
  verified: number;
}

export interface PublicLanding {
  summary: PublicSummary;
  ledger: LedgerStatus;
  claims_summary: ClaimsSummary | null;
  claims: { source: string; rows: ClaimRow[] } | null;
  card: ModelCard | null;
  constellation: Constellation | null;
  sample_passport: SamplePassport | null;
}

const post = (body?: unknown): RequestInit => ({ method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

/* Token mode (the app): the same sign-in, but the answer is a token pair, not cookies. */
export type GovernanceDemoId = "AD-100" | "SP-101" | "CM-102";

interface TokenOut extends TokenPair {
  user: AccountOut;
}

async function tokenGrant(body: Record<string, unknown>): Promise<AccountOut> {
  const out = await request<TokenOut>("/auth/token", post(body));
  await saveTokens(out);
  return out.user;
}

function passwordGrant(identifier: string, password: string): Promise<AccountOut> {
  return tokenGrant(
    identifier.includes("@")
      ? { grant_type: "password", email: identifier.trim(), password }
      : { grant_type: "password", mobile: identifier, password },
  );
}

async function tokenMe(): Promise<AccountOut> {
  await loadTokens();
  if (!accessToken() && !refreshToken()) throw new ApiError("Sign in to continue", 401);
  return request<AccountOut>("/auth/me");
}

async function tokenLogout(): Promise<void> {
  await loadTokens();
  const token = refreshToken();
  await clearTokens();
  if (token) await request<void>("/auth/token/revoke", post({ refresh_token: token })).catch(() => undefined);
}

const webAuth = {
  me: () => request<AccountOut>("/auth/me"),
  otpStatus: () => request<OtpStatus>("/auth/otp/status", undefined, { silent: true }),
  otp: (email: string, purpose: OtpPurpose, language?: string | null) =>
    request<OtpSent>("/auth/otp", post({ email, purpose, language: language ?? null })),
  register: (input: RegisterInput) => request<AccountOut>("/auth/register", post(input)),
  resetPassword: (email: string, otp: string, password: string) =>
    request<AccountOut>("/auth/password/reset", post({ email, otp, password })),
  /** Email + password; an identifier without "@" is the mobile of an account made before email sign-up. */
  loginApplicant: (identifier: string, password: string) =>
    request<AccountOut>(
      "/auth/login",
      post(identifier.includes("@") ? { email: identifier.trim(), password } : { mobile: identifier, password }),
    ),
  loginStaff: (employee_id: string, password: string) => request<AccountOut>("/auth/login", post({ employee_id, password })),
  demoLogin: (persona: DemoPersona) => request<AccountOut>("/auth/demo-login", post({ persona })),
  /** Try demo: the unified governance accounts (Admin, Supervisor, Compliance). */
  demoStaff: (employee_id: GovernanceDemoId) => request<AccountOut>("/auth/demo-staff", post({ employee_id })),
  refresh: () => request<AccountOut>("/auth/refresh", post()),
  logout: () => request<void>("/auth/logout", post()),
};

export const authApi: typeof webAuth = {
  ...webAuth,
  me: () => (tokenMode() ? tokenMe() : webAuth.me()),
  // Sign-up and password reset answer with the account (and, on the web, cookies); the app then
  // signs in with the same email and password to get its token pair.
  register: async (input) => {
    const account = await webAuth.register(input);
    return tokenMode() ? passwordGrant(input.email, input.password) : account;
  },
  resetPassword: async (email, otp, password) => {
    const account = await webAuth.resetPassword(email, otp, password);
    return tokenMode() ? passwordGrant(email, password) : account;
  },
  loginApplicant: (identifier, password) =>
    tokenMode() ? passwordGrant(identifier, password) : webAuth.loginApplicant(identifier, password),
  loginStaff: (employeeId, password) =>
    tokenMode()
      ? tokenGrant({ grant_type: "password", employee_id: employeeId, password })
      : webAuth.loginStaff(employeeId, password),
  demoLogin: (persona) => (tokenMode() ? tokenGrant({ grant_type: "demo", persona }) : webAuth.demoLogin(persona)),
  demoStaff: (employeeId) =>
    tokenMode() ? tokenGrant({ grant_type: "demo_staff", employee_id: employeeId }) : webAuth.demoStaff(employeeId),
  refresh: async () => {
    if (!tokenMode()) return webAuth.refresh();
    if (!(await refreshSession())) throw new ApiError("Sign in to continue", 401);
    return tokenMe();
  },
  logout: () => (tokenMode() ? tokenLogout() : webAuth.logout()),
};

export const api = {
  health: () => request<{ status: string; model_loaded: boolean; model_version: string | null }>("/health"),
  modelCard: () => request<ModelCard>("/model-card"),
  score: (features: Features, reference?: string) =>
    request<ScoreResponse>("/score", { method: "POST", body: JSON.stringify({ features, reference: reference || null }) }),
  whatIf: (features: Features) => request<WhatIfResponse>("/whatif", { method: "POST", body: JSON.stringify(features) }),
  applicants: (limit = 50) => request<ApplicantSummary[]>(`/applicants?limit=${limit}`),
  applicant: (id: string) => request<ApplicantDetail>(`/applicants/${id}`),
  passport: (id: string) => request<CreditPassport>(`/applicants/${id}/passport`),
  /** The signed-in applicant's own (newest) application; 404 before the welcome wizard made one. */
  myApplicant: (loan?: string | null) =>
    request<ApplicantDetail>(loan ? `/me/applicant?case=${encodeURIComponent(loan)}` : "/me/applicant"),
  myPassport: (loan?: string | null) =>
    request<CreditPassport>(loan ? `/me/passport?case=${encodeURIComponent(loan)}` : "/me/passport"),
  /** Every loan application of the signed-in applicant, newest first (for the loan switcher). */
  myApplications: () => request<MyLoan[]>("/me/applications"),
  recordConsent: (applicantId: string, purposes: ConsentPurposes) =>
    request<ConsentEventOut>(`/applicants/${applicantId}/consent`, post(purposes)),
  /** The welcome wizard: a new account's first application, from its connected (synthetic)
   *  data sources, with the consent chosen in the wizard. 409 if it already has one. */
  startApplication: (consent: ConsentPurposes) => request<ApplicantDetail>("/me/application", post({ consent })),
  myTimeline: () => request<TimelineItem[]>("/me/timeline"),
  myDataSources: () => request<DataSource[]>("/me/data-sources"),
  syncDataSource: (source: DataSource["id"]) => request<DataSourceSync>("/me/data-sources/sync", { method: "POST", body: JSON.stringify({ source }) }),
  requestReview: (message?: string) => request<CaseEventOut>("/me/review-request", post(message ? { message } : {})),
  /** Officer console: record that the reasons of an application were opened (the signed-in
   *  officer is the actor). */
  recordAccess: (applicantId: string) => request<CaseEventOut>(`/applicants/${applicantId}/access`, post({ what: "reasons" })),
  publicLanding: () => request<PublicLanding>("/public/landing"),
  publicSummary: () => request<PublicSummary>("/public/summary", undefined, { silent: true }),
  verifyCode: (code: string) => request<PassportVerification>(`/verify/${encodeURIComponent(code)}`),
  publicVerifyCode: (code: string) => request<PublicPassportVerification>(`/public/verify/${encodeURIComponent(code)}`),
  recordTeachback: (payload: TeachbackRequest) => request<TeachbackResponse>("/me/teachback", post(payload)),
  comprehensionReport: () => request<ComprehensionSummary>("/research/comprehension", undefined, { silent: true }),
  rescore: (id: string) => request<ScoreResponse>(`/applicants/${id}/rescore`, { method: "POST" }),
  /** Officers only: correct the model inputs of a case and score it again (ledgered). */
  editInputs: (id: string, features: Features, reason: string) =>
    request<ScoreResponse>(`/applicants/${id}/inputs`, post({ features, reason })),
  /** The signed-in officer is recorded as the actor (the server ignores any other). */
  override: (id: string, decision: Decision, reason: string) =>
    request<AuditEventOut>(`/applicants/${id}/override`, post({ decision, reason })),
  auditFeed: (limit = 300) => request<AuditEntry[]>(`/audit?limit=${limit}`),
  portfolioSummary: () => request<PortfolioSummary>("/portfolio/summary"),
  results: () => request<Results>("/research/results"),
  claims: () => request<ClaimsResponse>("/research/claims"),
  provenance: () => request<Provenance>("/research/provenance"),
  constellation: () => request<Constellation>("/constellation"),
  note: (id: string, reason: string, action: "note" | "escalate" = "note") =>
    request<AuditEventOut>(`/applicants/${id}/note`, post({ reason, action })),
  attention: () => request<Attention>("/officer/attention"),
  simStatus: () => request<SimStatus>("/sim/status"),
  simStart: () => request<SimStatus>("/sim/start", { method: "POST", body: JSON.stringify({ interval_s: 1.5 }) }),
  simStop: () => request<SimStatus>("/sim/stop", { method: "POST" }),
  ledgerEntries: (q: LedgerQuery) => request<LedgerEntries>(`/ledger/entries?${ledgerQueryString(q)}`),
  ledgerExportUrl: (table?: LedgerTable | null) =>
  apiUrl(`/api/ledger/export.jsonl${table ? `?table=${table}` : ""}`),
  ledgerVerify: (anchor?: string) =>
    request<LedgerVerify>(`/ledger/verify${anchor ? `?anchor=${encodeURIComponent(anchor)}` : ""}`),
};

// --- formatting helpers ----------------------------------------------------------------
export const pct = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || Number.isNaN(v) ? "—" : `${(v * 100).toFixed(digits)}%`;

export const num = (v: number | null | undefined, digits = 3) =>
  v === null || v === undefined || Number.isNaN(v) ? "—" : v.toFixed(digits);

/** Indian digit grouping (lakh / crore): 1234567 → 12,34,567 */
const IN_FORMATS = new Map<number, Intl.NumberFormat>();
// One cached formatter per precision: toLocaleString builds a new ICU formatter on every call,
// which showed up in the /home render profile (dozens of figures per page).
export const inNum = (v: number, digits = 0) => {
  let format = IN_FORMATS.get(digits);
  if (!format) {
    format = new Intl.NumberFormat("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    IN_FORMATS.set(digits, format);
  }
  return format.format(v);
};

export const inr = (v: number) => `₹${inNum(v)}`;

export function formatFeature(feature: string, v: number): string {
  switch (feature) {
    case "loan_amount_requested":
      return `₹${inNum(v)}`;
    case "transaction_frequency":
      return `${v.toFixed(0)}/mo`;
    case "business_vintage_months":
      return `${v.toFixed(0)} mo`;
    case "inventory_turnover_sim":
      return `${v.toFixed(1)}×/yr`;
    case "age":
      return `${v.toFixed(0)} yrs`;
    default:
      return Math.abs(v) >= 1000 ? inNum(v, v % 1 === 0 ? 0 : 2) : v.toFixed(2);
  }
}

export const DECISION_TEXT: Record<Decision, string> = {
  APPROVE: "Approve",
  REFER: "Refer to officer",
  REJECT: "Decline",
};
