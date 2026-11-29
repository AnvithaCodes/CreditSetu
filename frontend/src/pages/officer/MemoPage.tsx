import { PassportVerifier } from "../../platform/Lifecycle";
import "../../platform/platform.css";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, Printer } from "lucide-react";
import {
  api,
  DECISION_TEXT,
  pct,
  type ApplicantDetail,
  type ApplicantSummary,
  type ModelCard,
  type ScoreResponse,
} from "../../api";
import { Badge, Button, EmptyState, Select, Skeleton } from "../../components/ui";
import { recourseText } from "../../lib/recourse";
import { estimateRange } from "../../lib/stats";
import { caseLabel, parseApplicantId } from "../../lib/ids";

type Phase = "loading" | "error" | "empty" | "ready";

const TONE = { APPROVE: "approve", REFER: "refer", REJECT: "reject" } as const;

function fmtDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function fmtTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function MemoBody({
  detail,
  card,
  latest,
}: {
  detail: ApplicantDetail;
  card: ModelCard | null;
  latest: ScoreResponse;
}) {
  const overrides = detail.audit.filter((event) => event.kind === "override");
  const drivers = latest.explanation.contributions.slice(0, 5);
  const recourse = latest.recourse;
  const range = card ? estimateRange(card.reliability?.bins ?? [], latest.probability) : null;
  const reference = caseLabel(detail.reference, detail.applicant_id);

  return (
    <article className="cs-memo" aria-label={`Decision memo for ${reference}`}>
      <header className="cs-memo__head">
        <div>
          <p className="cs-memo__kicker">CreditSetu · Decision memo</p>
          <h1 className="cs-memo__title">{reference}</h1>
          <p className="cs-memo__meta">
            Applicant #{detail.applicant_id} · submitted {fmtDate(detail.created_at)} · scored{" "}
            {fmtTime(latest.scored_at)}
          </p>
        </div>
        <dl className="cs-memo__stamp">
          <div>
            <dt>Model version</dt>
            <dd>{latest.model_version}</dd>
          </div>
          <div>
            <dt>Score record</dt>
            <dd>#{latest.score_id ?? "—"}</dd>
          </div>
          <div>
            <dt>Memo date</dt>
            <dd>{fmtDate(new Date().toISOString())}</dd>
          </div>
        </dl>
      </header>

      <section className="cs-memo__summary" aria-label="Decision summary">
        <div>
          <p className="cs-memo__label">Decision</p>
          <p className="cs-memo__value">
            <Badge status={TONE[latest.decision]}>{DECISION_TEXT[latest.decision]}</Badge>
          </p>
        </div>
        <div>
          <p className="cs-memo__label">P(repay)</p>
          <p className="cs-memo__value cs-memo__value--num">{pct(latest.probability)}</p>
          <p className="cs-memo__hint">
            {range
              ? `95% range ${pct(range.low)}–${pct(range.high)} for this band`
              : "no reliability range available"}
          </p>
        </div>
        <div>
          <p className="cs-memo__label">Policy lines</p>
          <p className="cs-memo__value cs-memo__value--num">
            {pct(latest.thresholds.refer)} / {pct(latest.thresholds.approve)}
          </p>
          <p className="cs-memo__hint">refer / approve thresholds</p>
        </div>
        <div>
          <p className="cs-memo__label">Stability (top-3)</p>
          <p className="cs-memo__value cs-memo__value--num">
            {latest.stability ? pct(latest.stability.value, 0) : "—"}
          </p>
          <p className="cs-memo__hint">
            {latest.stability
              ? `${latest.stability.perturbations} perturbations at ${pct(
                  latest.stability.noise_level,
                  0,
                )} noise`
              : "not recorded"}
          </p>
        </div>
      </section>

      <section className="cs-memo__section">
        <h2>Reasons behind the score</h2>
        <ol className="cs-memo__reasons">
          {drivers.map((contribution) => (
            <li key={contribution.feature}>
              <span className="cs-memo__reason-head">
                <strong>{contribution.label}</strong>
                <span className="cs-memo__reason-value">
                  {contribution.effect === "lowers" ? "lowers" : "raises"} the estimate · value{" "}
                  {contribution.value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}
                </span>
              </span>
              <span className="cs-memo__reason-text">{contribution.reason}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="cs-memo__section">
        <h2>Path to approval</h2>
        {recourse.status === "not_applicable" ? (
          <p className="cs-memo__body">
            No recourse is needed: the recorded probability already sits past the approval line.
          </p>
        ) : recourse.status === "infeasible" ? (
          <p className="cs-memo__body">
            No combination of actionable features reaches the approval line within the allowed
            limits. This is recorded with the decision.
          </p>
        ) : recourse.changes.length === 0 ? (
          <p className="cs-memo__body">No feasible single change was found for this case.</p>
        ) : (
          <ol className="cs-memo__recourse">
            {recourse.changes.map((change) => (
              <li key={change.feature}>{recourseText(change)}</li>
            ))}
          </ol>
        )}
      </section>

      <section className="cs-memo__section">
        <h2>Officer actions</h2>
        {overrides.length === 0 ? (
          <p className="cs-memo__body">
            No override on record. The model decision stands as scored under {latest.model_version}.
          </p>
        ) : (
          <table className="cs-memo__table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Officer</th>
                <th scope="col">Decision</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {overrides.map((event) => (
                <tr key={event.id}>
                  <td>{fmtTime(event.created_at)}</td>
                  <td>{event.actor}</td>
                  <td>{event.decision ? DECISION_TEXT[event.decision] : "—"}</td>
                  <td>{event.reason ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <div className="cs-memo__signatures">
        <div>
          <span className="cs-memo__rule" aria-hidden="true" />
          <p className="cs-memo__signame">Loan officer</p>
          <p className="cs-memo__sigmeta">Name, signature and date</p>
        </div>
        <div>
          <span className="cs-memo__rule" aria-hidden="true" />
          <p className="cs-memo__signame">Credit committee</p>
          <p className="cs-memo__sigmeta">Name, signature and date</p>
        </div>
      </div>

      <footer className="cs-memo__foot">
        Synthetic demonstration data. This memo is not a real credit decision and carries no
        legal weight.
      </footer>
    </article>
  );
}

/**
 * Print-ready decision memo. `/officer/memo?case=<id>` opens a case directly;
 * without a case it defaults to the first REFER in the queue. The printed sheet
 * is A4 with white paper, ink text, a case/version header and signature lines.
 */
export function MemoPage() {
  const [params, setParams] = useSearchParams();
  const caseParam = params.get("case");
  const caseId = parseApplicantId(caseParam);

  const [rows, setRows] = useState<ApplicantSummary[] | null>(null);
  const [detail, setDetail] = useState<ApplicantDetail | null>(null);
  const [card, setCard] = useState<ModelCard | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    api
      .applicants(100)
      .then((list) => {
        if (!alive) return;
        setRows(list);
        if (caseId === null && list.length > 0) {
          const next = list.find((row) => row.latest?.decision === "REFER") ?? list[0];
          setParams({ case: String(next.applicant_id) }, { replace: true });
        }
      })
      .catch((reason: unknown) => {
        if (!alive) return;
        setRows([]);
        setError(reason instanceof Error ? reason.message : "The case list did not load.");
        setPhase("error");
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (caseId === null) return;
    let alive = true;
    setPhase("loading");
    setError("");
    Promise.all([api.applicant(caseId), api.modelCard().catch(() => null)])
      .then(([next, nextCard]) => {
        if (!alive) return;
        setDetail(next);
        setCard(nextCard);
        setPhase(next.history.length > 0 ? "ready" : "empty");
      })
      .catch((reason: unknown) => {
        if (!alive) return;
        setError(reason instanceof Error ? reason.message : "The case did not load.");
        setPhase("error");
      });
    return () => {
      alive = false;
    };
  }, [caseId]);

  const latest = detail?.history[detail.history.length - 1] ?? null;
  const options = (rows ?? []).map((row) => ({
    value: String(row.applicant_id),
    label: `${caseLabel(row.reference, row.applicant_id)}${
      row.latest ? ` · ${DECISION_TEXT[row.latest.decision]}` : ""
    }`,
  }));

  return (
    <div className="cs-page cs-memo-page">
      <div className="cs-memo-page__bar cs-no-print">
        <Link className="cs-btn cs-btn--secondary cs-btn--sm" to={caseId ? `/officer/queue?case=${caseId}` : "/officer/queue"}>
          <ArrowLeft aria-hidden="true" focusable="false" size={15} />
          Back to queue
        </Link>
        <div className="cs-memo-page__pick">
          <Select
            label="Case"
            value={caseId === null ? "" : String(caseId)}
            options={[{ value: "", label: rows?.length ? "Choose a case" : "Loading…" }, ...options]}
            disabled={!rows || rows.length === 0}
            onChange={(event) => {
              const value = event.target.value;
              if (value) setParams({ case: value }, { replace: true });
            }}
          />
        </div>
        <Button onClick={() => window.print()} disabled={phase !== "ready"}>
          <Printer aria-hidden="true" focusable="false" size={15} />
          Print / save PDF
        </Button>
      </div>

      {phase === "loading" ? (
        <div className="cs-memo-page__loading" role="status" aria-label="Loading the memo">
          <Skeleton height={420} />
        </div>
      ) : phase === "error" ? (
        <EmptyState title="The memo did not load" description={error} />
      ) : phase === "empty" ? (
        <EmptyState
          title="No decision on record"
          description="Score this application before drafting its decision memo."
        />
      ) : detail && latest ? (
        <MemoBody detail={detail} card={card} latest={latest} />
      ) : (
        <EmptyState
          title="Choose a case"
          description="Pick a case above to draft its decision memo."
        />
      )}
      <div className="plat-shell cs-no-print"><PassportVerifier /></div>
    </div>
  );
}
