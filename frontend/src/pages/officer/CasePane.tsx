import { AnimatePresence } from "../../motion";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Inbox, RefreshCw, Sparkles, X } from "lucide-react";
import { assistantApi, type OfficerCaseCopilotBrief } from "../../lib/assistant";
import {
  api,
  DECISION_TEXT,
  formatFeature,
  num,
  pct,
  type ApplicantDetail,
  type Decision,
  type ScoreResponse,
  type Thresholds,
} from "../../api";
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  Pill,
  Skeleton,
  Tabs,
  Toast,
  WaterfallChart,
} from "../../components/ui";
import { useAuth } from "../../auth";
import { ConstellationMap } from "../../components/applicant/ConstellationMap";
import type { Constellation, WhatIfResponse } from "../../api";
import { shortId } from "../../lib/ids";
import { InputsEditor } from "./InputsEditor";
import { recourseText } from "../../lib/recourse";

const TONE: Record<Decision, "approve" | "refer" | "reject"> = {
  APPROVE: "approve",
  REFER: "refer",
  REJECT: "reject",
};

const STATUS_TONE = TONE;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function fmtTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Large horizontal probability bar with the policy thresholds drawn in. The
 * calibrated probability is the solid marker, the pre-calibration raw score the
 * dashed one, so an officer can see both where the model landed and where the
 * policy lines sit.
 */
function ThresholdBar({
  probability,
  rawProbability,
  thresholds,
}: {
  probability: number;
  rawProbability: number;
  thresholds: Thresholds;
}) {
  const refer = clamp01(thresholds.refer);
  const approve = clamp01(Math.max(thresholds.approve, refer));
  const value = clamp01(probability);
  const raw = clamp01(rawProbability);

  return (
    <div className="cs-thresholdbar">
      <div
        className="cs-thresholdbar__track"
        role="img"
        aria-label={`Calibrated repayment probability ${pct(value)}, raw model ${pct(
          raw,
        )}. Decline below ${pct(refer)}, refer from ${pct(refer)} to ${pct(
          approve,
        )}, approve at ${pct(approve)} or above.`}
      >
        <span
          className="cs-thresholdbar__zone cs-thresholdbar__zone--decline"
          style={{ width: `${refer * 100}%` }}
        />
        <span
          className="cs-thresholdbar__zone cs-thresholdbar__zone--refer"
          style={{ width: `${(approve - refer) * 100}%` }}
        />
        <span
          className="cs-thresholdbar__zone cs-thresholdbar__zone--approve"
          style={{ width: `${(1 - approve) * 100}%` }}
        />
        <span className="cs-thresholdbar__tick" style={{ left: `${refer * 100}%` }} />
        <span className="cs-thresholdbar__tick" style={{ left: `${approve * 100}%` }} />
        <span
          className="cs-thresholdbar__raw"
          style={{ left: `${raw * 100}%` }}
          title={`Raw model P(repay) ${pct(raw)}`}
        />
        <span
          className="cs-thresholdbar__marker"
          style={{ left: `${value * 100}%` }}
          title={`Calibrated P(repay) ${pct(value)}`}
        />
      </div>
      <div className="cs-thresholdbar__legend">
        <span>
          <span className="cs-thresholdbar__swatch cs-thresholdbar__swatch--decline" aria-hidden="true" />
          Decline below {pct(refer)}
        </span>
        <span>
          <span className="cs-thresholdbar__swatch cs-thresholdbar__swatch--refer" aria-hidden="true" />
          Refer {pct(refer)}–{pct(approve)}
        </span>
        <span>
          <span className="cs-thresholdbar__swatch cs-thresholdbar__swatch--approve" aria-hidden="true" />
          Approve at {pct(approve)} or above
        </span>
      </div>
      <p className="cs-thresholdbar__readout">
        <strong>{pct(value)}</strong> calibrated P(repay)
        <span className="cs-thresholdbar__muted"> · {pct(raw)} raw model score</span>
      </p>
    </div>
  );
}

function CaseTabDecision({ latest }: { latest: ScoreResponse }) {
  return (
    <div className="cs-case__stack">
      <div className="cs-case__verdict">
        <Badge status={TONE[latest.decision]}>{DECISION_TEXT[latest.decision]}</Badge>
        <span className="cs-case__model">{latest.model_version}</span>
      </div>

      <ThresholdBar
        probability={latest.probability}
        rawProbability={latest.raw_probability}
        thresholds={latest.thresholds}
      />

      <dl className="cs-case__stats">
        <div>
          <dt>Calibrated P(repay)</dt>
          <dd>
            {pct(latest.probability)}
            <span className="cs-case__stat-note">after the time-aware calibrator</span>
          </dd>
        </div>
        <div>
          <dt>Raw model P</dt>
          <dd>
            {pct(latest.raw_probability)}
            <span className="cs-case__stat-note">before calibration</span>
          </dd>
        </div>
        <div>
          <dt>Top-{latest.stability?.k ?? 3} stability</dt>
          <dd>
            {latest.stability ? num(latest.stability.value, 2) : "—"}
            <span className="cs-case__stat-note">
              {latest.stability
                ? `±${(latest.stability.noise_level * 100).toFixed(0)}% noise · ${latest.stability.perturbations} draws`
                : "not recorded for this score"}
            </span>
          </dd>
        </div>
      </dl>

      <div className="cs-case__policy">
        <p>
          <strong>Policy in force:</strong> approve at {pct(latest.thresholds.approve)}, refer down to{" "}
          {pct(latest.thresholds.refer)}.
        </p>
      </div>
    </div>
  );
}

/**
 * The true waterfall: every factor (none folded into "Other"), from the model's base margin
 * to this applicant's margin, then the two links the waterfall cannot draw -- the logistic
 * link to the raw probability and the isotonic calibration -- with the additivity check
 * (base + every contribution = margin) computed from the response itself.
 */
function CaseTabExplain({ latest }: { latest: ScoreResponse }) {
  const explanation = latest.explanation;
  const total = explanation.contributions.reduce((sum, c) => sum + c.shap, 0);
  const gap = explanation.base_value + total - explanation.margin;
  const exact = Math.abs(gap) < 1e-3;
  return (
    <div className="cs-case__stack">
      <WaterfallChart
        contributions={explanation.contributions.map((c) => ({ label: c.label, points: c.shap }))}
        start={explanation.base_value}
        caption={`All ${explanation.contributions.length} factors, base margin to this applicant's margin (log-odds)`}
        startLabel="Base margin (average applicant)"
        endLabel="This applicant's margin"
        maxSteps={Math.max(explanation.contributions.length, 1)}
      />
      <ol className="cs-truechain" aria-label="From margin to calibrated probability">
        <li className="cs-truechain__node">
          <span className="cs-truechain__label">Base margin</span>
          <span className="cs-truechain__value">{num(explanation.base_value)}</span>
        </li>
        <li className="cs-truechain__node">
          <span className="cs-truechain__label">+ {explanation.contributions.length} contributions</span>
          <span className="cs-truechain__value">
            {total >= 0 ? "+" : "−"}
            {num(Math.abs(total))}
          </span>
        </li>
        <li className="cs-truechain__node">
          <span className="cs-truechain__label">Margin</span>
          <span className="cs-truechain__value">{num(explanation.margin)}</span>
        </li>
        <li className="cs-truechain__node">
          <span className="cs-truechain__label">Logistic → raw P</span>
          <span className="cs-truechain__value">{pct(latest.raw_probability)}</span>
        </li>
        <li className="cs-truechain__node cs-truechain__node--end">
          <span className="cs-truechain__label">Isotonic → calibrated P</span>
          <span className="cs-truechain__value">{pct(latest.probability)}</span>
        </li>
      </ol>
      <p className={`cs-caption cs-truechain__check cs-truechain__check--${exact ? "ok" : "off"}`} data-additive={exact ? "exact" : "off"}>
        {exact
          ? `Additive: base ${num(explanation.base_value)} + contributions ${num(total)} = margin ${num(explanation.margin)}.`
          : `Contributions sum to ${num(total)}; base + sum differs from the margin by ${num(gap)}.`}{" "}
        Units: {explanation.units}. Signs and ranking carry over to P(repay); magnitudes are log-odds, not probability points.
      </p>

      <table className="cs-case__table">
        <caption className="cs-sr-only">Feature reasons for this decision</caption>
        <thead>
          <tr>
            <th scope="col">Factor</th>
            <th scope="col">Value</th>
            <th scope="col">Effect</th>
          </tr>
        </thead>
        <tbody>
          {explanation.contributions.map((c) => (
            <tr key={c.feature}>
              <th scope="row">
                {c.label}
                <span className="cs-case__reason">{c.reason}</span>
              </th>
              <td>{formatFeature(c.feature, c.value)}</td>
              <td className={c.effect === "raises" ? "cs-case__raise" : "cs-case__lower"}>
                {c.shap >= 0 ? "+" : "−"}
                {Math.abs(c.shap).toFixed(3)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

let constellationCache: Promise<Constellation> | null = null;

/** Similar applicants on the similarity map (never a risk map), with their bands and how
 *  their inputs differ. Position and neighbours come from /api/whatif on the stored inputs. */
function CaseTabNeighbours({ detail }: { detail: ApplicantDetail }) {
  const [state, setState] = useState<{ map?: Constellation; at?: WhatIfResponse; error?: string }>({});
  useEffect(() => {
    let alive = true;
    constellationCache ??= api.constellation().catch((cause: unknown) => {
      constellationCache = null;
      throw cause;
    });
    Promise.all([constellationCache, api.whatIf(detail.features)]).then(
      ([map, at]) => alive && setState({ map, at }),
      (cause: unknown) => alive && setState({ error: cause instanceof Error ? cause.message : "Not loaded" }),
    );
    return () => {
      alive = false;
    };
  }, [detail.features]);

  if (state.error) {
    return (
      <EmptyState
        icon={<Inbox aria-hidden="true" focusable="false" />}
        title="Neighbours unavailable"
        description={`The similarity map did not load: ${state.error}`}
      />
    );
  }
  if (!state.map || !state.at) {
    return (
      <div role="status" aria-label="Loading neighbours">
        <Skeleton height={260} />
      </div>
    );
  }
  return (
    <ConstellationMap
      className="cs-case__neighbours"
      points={state.map.points}
      position={state.at.position ?? null}
      neighbours={state.at.neighbours ?? null}
      wording={{
        me: "This case",
        pair: (you, them) => `this case ${you} · them ${them}`,
        hint: "Hover or focus a neighbour to see how its inputs differ from this case.",
        note: "Similarity map of sampled training applicants, not a risk map: distance is not a score.",
        neighbour: (n) => `Neighbour ${n}`,
      }}
    />
  );
}

function CaseTabRecourse({ latest }: { latest: ScoreResponse }) {
  const recourse = latest.recourse;
  if (recourse.status === "not_applicable") {
    return (
      <EmptyState
        icon={<Inbox aria-hidden="true" focusable="false" />}
        title="No recourse needed"
        description="This application did not need a path to approval."
      />
    );
  }

  return (
    <div className="cs-case__stack">
      <div className="cs-case__verdict">
        <Pill>{recourse.status.replace("_", " ")}</Pill>
        <span className="cs-case__model">
          target {pct(recourse.target)} · current {pct(recourse.current_probability)}
        </span>
      </div>

      {recourse.status === "infeasible" ? (
        <p className="cs-muted">
          No combination of the actionable features can reach the approval line within the allowed
          limits. This is recorded with the decision.
        </p>
      ) : null}

      {recourse.changes.length > 0 ? (
        <ol className="cs-recourse">
          {recourse.changes.map((change) => (
            <li key={change.feature} className="cs-recourse__item">
              <div className="cs-recourse__head">
                <strong>{change.label}</strong>
                <span className="cs-recourse__move">
                  {formatFeature(change.feature, change.current)} →{" "}
                  {formatFeature(change.feature, change.suggested)}
                </span>
              </div>
              <p className="cs-recourse__text">{recourseText(change)}</p>
              {change.cost !== null ? (
                <p className="cs-caption">Estimated cost {change.cost.toLocaleString("en-IN")}</p>
              ) : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="cs-muted">No feasible single change was found for this case.</p>
      )}

      {recourse.violations.length > 0 ? (
        <div>
          <h4 className="cs-case__subhead">Constraints hit</h4>
          <ul className="cs-case__list">
            {recourse.violations.map((violation) => (
              <li key={violation}>{violation}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

interface TimelineItem {
  at: string;
  kind: string;
  decision: Decision | null;
  actor: string | null;
  reason: string | null;
  modelVersion: string;
  probability: number | null;
}

function CaseTabAudit({ detail }: { detail: ApplicantDetail }) {
  const items: TimelineItem[] = [
    ...detail.history.map((score) => ({
      at: score.scored_at ?? "",
      kind: "Model decision",
      decision: score.decision,
      actor: "model",
      reason: null,
      modelVersion: score.model_version,
      probability: score.probability,
    })),
    ...detail.audit.map((event) => ({
      at: event.created_at,
      kind: event.kind === "override" ? "Officer override" : "Officer note",
      decision: event.decision,
      actor: event.actor,
      reason: event.reason,
      modelVersion: event.model_version,
      probability: null,
    })),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

  return (
    <div className="cs-case__stack">
      <p className="cs-caption">
        {detail.history.length} model decision{detail.history.length === 1 ? "" : "s"} ·{" "}
        {detail.audit.length} officer event{detail.audit.length === 1 ? "" : "s"}. Entries are
        append-only; re-scoring and overrides each add a new row.
      </p>
      <ol className="cs-timeline">
        {items.map((item, index) => (
          <li key={`${item.kind}-${item.at}-${index}`} className="cs-timeline__item">
            <span className="cs-timeline__dot" aria-hidden="true" />
            <div className="cs-timeline__body">
              <div className="cs-timeline__head">
                <strong>{item.kind}</strong>
                <time dateTime={item.at}>{fmtTime(item.at)}</time>
              </div>
              <div className="cs-timeline__meta">
                {item.decision ? (
                  <Badge status={STATUS_TONE[item.decision]}>{DECISION_TEXT[item.decision]}</Badge>
                ) : null}
                {item.probability !== null ? <span>P(repay) {pct(item.probability)}</span> : null}
                {item.actor ? <span>{item.actor}</span> : null}
                <span className="cs-case__model">{item.modelVersion}</span>
              </div>
              {item.reason ? <p className="cs-timeline__reason">{item.reason}</p> : null}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function localCaseBrief(detail: ApplicantDetail, latest: ScoreResponse): OfficerCaseCopilotBrief {
  const ref = detail.reference ?? detail.applicant_id;
  const hurts = latest.explanation.contributions.filter((c) => c.effect === "lowers").slice(0, 2);
  const helps = latest.explanation.contributions.filter((c) => c.effect === "raises").slice(0, 2);
  const hurtsTxt = hurts.map((h) => `${h.label} (${formatFeature(h.feature, h.value)})`).join(", ") || "none";
  const helpsTxt = helps.map((h) => `${h.label} (${formatFeature(h.feature, h.value)})`).join(", ") || "none";
  return {
    summary_lines: [
      `Case ${ref}: ${DECISION_TEXT[latest.decision]} · calibrated P(repay) ${pct(latest.probability)} (raw ${pct(latest.raw_probability)}).`,
      `Positive signals: ${helpsTxt}. Limiting factors: ${hurtsTxt}.`,
      `Top-3 stability ${latest.stability ? num(latest.stability.value, 2) : "—"} · recourse ${latest.recourse.status.replace("_", " ")}.`,
    ],
    why_refer:
      latest.decision === "REFER"
        ? `Calibrated P(repay) (${pct(latest.probability)}) falls inside the review band (${pct(latest.thresholds.refer)}–${pct(latest.thresholds.approve)}), weighed down by ${hurtsTxt}.`
        : `Calibrated P(repay) is ${pct(latest.probability)} against thresholds ${pct(latest.thresholds.refer)} refer / ${pct(latest.thresholds.approve)} approve.`,
    draft_memo_rationale: `[AI-drafted for officer review] Reviewed ${latest.model_version} output for case ${ref}: P(repay) ${pct(latest.probability)}. Strengths: ${helpsTxt}; key risks: ${hurtsTxt}. Requires manual officer verification before recording a final decision.`,
    ai_drafted: true,
    auto_submitted: false,
    mode: "lite",
    model: "lite-template",
    sources: [],
  };
}

function CaseCopilotPanel({
  detail,
  latest,
  onUseRationale,
}: {
  detail: ApplicantDetail;
  latest: ScoreResponse;
  onUseRationale: (draft: string) => void;
}) {
  const [brief, setBrief] = useState<OfficerCaseCopilotBrief | null>(null);
  const [editedRationale, setEditedRationale] = useState("");
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let alive = true;
    setBusy(true);
    assistantApi
      .officerCaseCopilot(detail.applicant_id)
      .then((res) => {
        if (!alive) return;
        setBrief(res);
        setEditedRationale(res.draft_memo_rationale);
        setBusy(false);
      })
      .catch(() => {
        if (!alive) return;
        const local = localCaseBrief(detail, latest);
        setBrief(local);
        setEditedRationale(local.draft_memo_rationale);
        setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [detail, latest]);

  const activeBrief = brief ?? localCaseBrief(detail, latest);

  return (
    <section className="cs-case__copilot" aria-label="Case Copilot">
      <div className="cs-case__copilot-head">
        <h3 className="cs-case__subhead">
          <Sparkles aria-hidden="true" focusable="false" size={15} className="cs-inline-icon" />{" "}
          Case Copilot
        </h3>
        <Pill>AI-drafted · never auto-submitted</Pill>
      </div>

      {busy && !brief ? (
        <Skeleton height={88} />
      ) : (
        <div className="cs-case__stack">
          <div>
            <p className="cs-caption">3-line case summary</p>
            <ul className="cs-case__copilot-lines">
              {activeBrief.summary_lines.slice(0, 3).map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </div>

          <div>
            <p className="cs-caption">Why refer?</p>
            <p className="cs-case__copilot-why">{activeBrief.why_refer}</p>
          </div>

          <div className="cs-field">
            <label className="cs-field__label" htmlFor={`copilot-memo-${detail.applicant_id}`}>
              Drafted memo rationale <Pill>AI-drafted</Pill>
            </label>
            <textarea
              id={`copilot-memo-${detail.applicant_id}`}
              className="cs-textarea"
              rows={3}
              maxLength={2000}
              value={editedRationale}
              onChange={(e) => setEditedRationale(e.target.value)}
            />
            <div className="cs-case__copilot-actions">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => onUseRationale(editedRationale)}
                disabled={!editedRationale.trim()}
              >
                Use in override reason
              </Button>
              <span className="cs-caption">Editable draft only — requires manual officer submission.</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export interface CasePaneProps {
  id: string;
  onClose: () => void;
  /** Called after a re-score so the queue list can refresh. */
  onChanged?: () => void;
}

/**
 * Inline case pane for the right-hand 42% column. It is not a drawer: the
 * officer keeps the queue visible while working a case, and every tab lives
 * inside this panel.
 */
export function CasePane({ id, onClose, onChanged }: CasePaneProps) {
  const [detail, setDetail] = useState<ApplicantDetail | null>(null);
  const [phase, setPhase] = useState<"loading" | "error" | "ready">("loading");
  const [error, setError] = useState("");

  const [override, setOverride] = useState<Decision | null>(null);
  const [reason, setReason] = useState("");
  const { session } = useAuth();
  const [busy, setBusy] = useState(false);
  const [overrideError, setOverrideError] = useState("");
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(async () => {
    setPhase("loading");
    setError("");
    try {
      setDetail(await api.applicant(id));
      setPhase("ready");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load this case.");
      setPhase("error");
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  const latest = detail?.history[detail.history.length - 1] ?? null;

  async function rescore() {
    setBusy(true);
    setError("");
    try {
      await api.rescore(id);
      setDetail(await api.applicant(id));
      onChanged?.();
      setToast("New decision appended. The earlier one is kept.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Re-score failed.");
    } finally {
      setBusy(false);
    }
  }

  async function submitOverride() {
    if (!override || reason.trim().length < 3) return;
    setBusy(true);
    setOverrideError("");
    try {
      await api.override(id, override, reason.trim());
      setDetail(await api.applicant(id));
      onChanged?.();   // the queue row shows the officer's decision beside the model's
      setToast(`Override recorded: ${DECISION_TEXT[override]}.`);
      setOverride(null);
      setReason("");
    } catch (cause) {
      setOverrideError(cause instanceof Error ? cause.message : "Could not record the override.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="cs-case" aria-label={`Case ${id}`}>
      {phase === "loading" ? (
        <div className="cs-case__stack" role="status" aria-label="Loading case">
          <Skeleton height={24} width="55%" />
          <Skeleton height={120} />
          <Skeleton height={160} />
        </div>
      ) : phase === "error" || !detail || !latest ? (
        <div className="cs-case__stack">
          <EmptyState
            icon={<Inbox aria-hidden="true" focusable="false" />}
            title="Could not open this case"
            description={error || "This application has no scored decision yet."}
            action={
              <Button variant="secondary" size="sm" onClick={() => void load()}>
                Try again
              </Button>
            }
          />
        </div>
      ) : (
        <>
          <header className="cs-case__head">
            <div className="cs-case__titles">
              <p className="cs-eyebrow">Case #{shortId(detail.applicant_id)}</p>
              <h2 className="cs-case__title">{detail.reference ?? "Unreferenced case"}</h2>
              <p className="cs-caption">Submitted {fmtTime(detail.created_at)}</p>
            </div>
            <div className="cs-case__head-actions">
              <Link className="cs-btn cs-btn--secondary cs-btn--sm" to="/officer/memo">
                Memo
              </Link>
              <Button variant="secondary" size="sm" onClick={() => void rescore()} disabled={busy}>
                <RefreshCw aria-hidden="true" focusable="false" size={14} />
                {busy ? "Working…" : "Re-score"}
              </Button>
              <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close case pane">
                <X aria-hidden="true" focusable="false" size={16} />
              </Button>
            </div>
          </header>

          {session?.role === "officer" ? (
            <InputsEditor
              key={detail.history.length}
              detail={detail}
              onScored={(message) => {
                void api.applicant(id).then(setDetail);
                onChanged?.();
                setToast(message);
              }}
            />
          ) : null}

          <Tabs
            label="Case detail"
            items={[
              { id: "decision", label: "Decision", content: <CaseTabDecision latest={latest} /> },
              { id: "explain", label: "Explain", content: <CaseTabExplain latest={latest} /> },
              { id: "neighbours", label: "Neighbours", content: <CaseTabNeighbours detail={detail} /> },
              { id: "recourse", label: "Recourse", content: <CaseTabRecourse latest={latest} /> },
              { id: "audit", label: "Audit", content: <CaseTabAudit detail={detail} /> },
            ]}
          />

          <CaseCopilotPanel
            detail={detail}
            latest={latest}
            onUseRationale={(draft) => {
              setReason(draft);
              setOverride("REFER");
            }}
          />

          <section className="cs-case__override" aria-label="Officer override">
            <div className="cs-case__override-head">
              <h3 className="cs-case__subhead">Officer override</h3>
              <span className="cs-caption">Reason is mandatory and stored verbatim.</span>
            </div>
            <div className="cs-case__actions">
              <Button onClick={() => setOverride("APPROVE")}>Approve</Button>
              <Button variant="secondary" onClick={() => setOverride("REFER")}>
                Refer
              </Button>
              <Button variant="danger" onClick={() => setOverride("REJECT")}>
                Decline
              </Button>
            </div>
            {error ? (
              <p className="cs-case__error" role="alert">
                {error}
              </p>
            ) : null}
          </section>

          <div className="cs-case__toast">
            <AnimatePresence>
              {toast ? (
                <Toast key="case-toast" tone={TONE[latest.decision]} title="Case updated" onDismiss={() => setToast(null)}>
                  {toast}
                </Toast>
              ) : null}
            </AnimatePresence>
          </div>
        </>
      )}

      <Dialog
        open={override !== null}
        onClose={() => {
          setOverride(null);
          setOverrideError("");
        }}
        title={override ? `${DECISION_TEXT[override]} this case` : "Override decision"}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setOverride(null);
                setOverrideError("");
              }}
            >
              Cancel
            </Button>
            <Button
              variant={override === "REJECT" ? "danger" : "primary"}
              disabled={busy || reason.trim().length < 3}
              onClick={() => void submitOverride()}
            >
              {busy ? "Logging…" : "Log override"}
            </Button>
          </>
        }
      >
        <div className="cs-case__stack">
          <p className="cs-muted">
            This appends a new audit event with your reason, the actor and the model version in
            force. The original model decision is never edited.
          </p>
          <p className="cs-case__actor">
            Recorded as <span className="cs-mono">{session?.employeeId ?? "you"}</span> (your session).
          </p>
          <div className="cs-field">
            <label className="cs-field__label" htmlFor="override-reason">
              Reason <span className="cs-field__hint">(at least 3 characters)</span>
            </label>
            <textarea
              id="override-reason"
              className="cs-textarea"
              rows={4}
              maxLength={2000}
              value={reason}
              placeholder="e.g. Applicant visited the branch with 12 months of statements; income verified manually."
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          {overrideError ? (
            <p className="cs-case__error" role="alert">
              {overrideError}
            </p>
          ) : null}
        </div>
      </Dialog>
    </section>
  );
}
