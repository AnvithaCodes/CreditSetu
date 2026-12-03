import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { api, type ApplicantSummary, type Attention, type AttentionItem, type Decision, type LedgerVerify } from "../../api";
import { caseLabel } from "../../lib/ids";
import { ageText } from "../../lib/officer";
import { Skeleton } from "../ui";

type Loadable<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "error" };

/** The applicants' latest decisions (GET /api/applicants), shared by the mix and the queue. */
export function useLatestDecisions(limit = 500): Loadable<ApplicantSummary[]> {
  const [value, setValue] = useState<Loadable<ApplicantSummary[]>>({ state: "loading" });
  useEffect(() => {
    let alive = true;
    api.applicants(limit).then(
      (rows) => alive && setValue({ state: "ready", value: rows }),
      () => alive && setValue({ state: "error" }),
    );
    return () => {
      alive = false;
    };
  }, [limit]);
  return value;
}

const MIX: Array<{ decision: Decision; label: string; tone: string }> = [
  { decision: "APPROVE", label: "Approve", tone: "success" },
  { decision: "REFER", label: "Refer", tone: "saffron" },
  { decision: "REJECT", label: "Decline", tone: "indigo" },
];

/** Decision mix: the latest decision of every applicant, as a donut (chart palette tokens). */
export function DecisionMix({ rows }: { rows: Loadable<ApplicantSummary[]> }) {
  const counts = useMemo(() => {
    const c: Record<Decision, number> = { APPROVE: 0, REFER: 0, REJECT: 0 };
    if (rows.state === "ready") for (const row of rows.value) if (row.latest) c[row.latest.decision] += 1;
    return c;
  }, [rows]);
  const total = counts.APPROVE + counts.REFER + counts.REJECT;
  const R = 52;
  const C = 2 * Math.PI * R;
  let offset = 0;
  return (
    <>
      <div className="cs-tile__head">
        <h2 className="cs-tile__title" id="ov-mix">
          Decision mix
        </h2>
        <span className="cs-caption">latest decision per applicant</span>
      </div>
      {rows.state === "loading" ? (
        <Skeleton height={140} />
      ) : rows.state === "error" ? (
        <p className="cs-tile__note" role="status">The decisions could not be loaded.</p>
      ) : total === 0 ? (
        <p className="cs-tile__note">No decisions yet.</p>
      ) : (
        <div className="cs-mix">
          <svg className="cs-mix__donut" viewBox="0 0 140 140" role="img" aria-label={MIX.map((m) => `${m.label} ${counts[m.decision]}`).join(", ")}>
            <circle className="cs-mix__track" cx="70" cy="70" r={R} />
            {MIX.map((m) => {
              const share = counts[m.decision] / total;
              const dash = `${share * C} ${C}`;
              const el = (
                <circle
                  key={m.decision}
                  className={`cs-mix__arc cs-mix__arc--${m.tone}`}
                  cx="70"
                  cy="70"
                  r={R}
                  strokeDasharray={dash}
                  strokeDashoffset={-offset * C}
                />
              );
              offset += share;
              return el;
            })}
            <text className="cs-mix__total" x="70" y="68" textAnchor="middle">{total}</text>
            <text className="cs-mix__unit" x="70" y="86" textAnchor="middle">applicants</text>
          </svg>
          <ul className="cs-mix__legend">
            {MIX.map((m) => (
              <li key={m.decision}>
                <span className={`cs-mix__key cs-mix__key--${m.tone}`} aria-hidden="true" />
                <span className="cs-mix__label">{m.label}</span>
                <span className="cs-mix__count">{counts[m.decision]}</span>
                <span className="cs-mix__share">{Math.round((counts[m.decision] / total) * 100)}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

const WHY: Record<AttentionItem["why"], string> = {
  escalated: "Escalated",
  review_request: "Review requested",
  aged_refer: "Waiting too long",
};

/** Queue preview: the next cases to work. Cases the attention API flags come first, each with
 *  its real reason as the chip; the other pending refers follow, oldest first. */
export function QueuePreview({ rows, attention }: { rows: Loadable<ApplicantSummary[]>; attention: Attention | null }) {
  const preview = useMemo(() => {
    if (rows.state !== "ready") return [];
    const flagged = new Map((attention?.items ?? []).map((item) => [item.applicant_id, item]));
    const pending = rows.value.filter((row) => row.latest?.decision === "REFER");
    return [...pending]
      .sort((a, b) => {
        const fa = flagged.has(a.applicant_id) ? 0 : 1;
        const fb = flagged.has(b.applicant_id) ? 0 : 1;
        return fa - fb || (a.latest!.scored_at < b.latest!.scored_at ? -1 : 1);
      })
      .slice(0, 5)
      .map((row) => ({ row, flag: flagged.get(row.applicant_id) ?? null }));
  }, [rows, attention]);
  return (
    <>
      <div className="cs-tile__head">
        <h2 className="cs-tile__title" id="ov-queue">
          Queue preview
        </h2>
        <Link className="cs-link" to="/officer/queue">
          Open the queue
        </Link>
      </div>
      {rows.state === "loading" ? (
        <Skeleton height={140} />
      ) : rows.state === "error" ? (
        <p className="cs-tile__note" role="status">The queue could not be loaded.</p>
      ) : preview.length === 0 ? (
        <p className="cs-tile__note">No pending refers.</p>
      ) : (
        <ol className="cs-qpreview">
          {preview.map(({ row, flag }) => (
            <li key={row.applicant_id}>
              <Link className="cs-qpreview__ref" to={`/officer/queue?case=${row.applicant_id}`} translate="no">
                {caseLabel(row.reference, row.applicant_id, "")}
              </Link>
              <span className="cs-qpreview__age">{ageText((Date.now() - Date.parse(row.latest!.scored_at)) / 3_600_000)}</span>
              <span className={`cs-qpreview__chip${flag ? " cs-qpreview__chip--flag" : ""}`}>{flag ? WHY[flag.why] : "In queue"}</span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

/** Ledger: every hash chain re-verified now (GET /api/ledger/verify), with the real row count. */
export function LedgerTile() {
  const [ledger, setLedger] = useState<Loadable<LedgerVerify>>({ state: "loading" });
  useEffect(() => {
    let alive = true;
    api.ledgerVerify().then(
      (value) => alive && setLedger({ state: "ready", value }),
      () => alive && setLedger({ state: "error" }),
    );
    return () => {
      alive = false;
    };
  }, []);
  const rows = ledger.state === "ready" ? Object.values(ledger.value.tables).reduce((n, table) => n + table.rows, 0) : 0;
  return (
    <>
      <div className="cs-tile__head">
        <h2 className="cs-tile__title" id="ov-ledger">
          Ledger
        </h2>
        <Link className="cs-link" to="/officer/audit">
          Audit trail
        </Link>
      </div>
      {ledger.state === "loading" ? (
        <Skeleton height={96} />
      ) : ledger.state === "error" ? (
        <p className="cs-tile__note" role="status">The ledger could not be checked.</p>
      ) : (
        <div className={`cs-ledgertile cs-ledgertile--${ledger.value.ok ? "ok" : "broken"}`} data-ledger={ledger.value.ok ? "ok" : "broken"}>
          {ledger.value.ok ? <ShieldCheck aria-hidden="true" focusable="false" size={28} /> : <ShieldAlert aria-hidden="true" focusable="false" size={28} />}
          <div>
            <p className="cs-ledgertile__state">{ledger.value.ok ? "Ledger verified" : "Ledger check failed"}</p>
            <p className="cs-ledgertile__rows">
              {ledger.value.ok
                ? `${rows.toLocaleString("en-IN")} records across ${Object.keys(ledger.value.tables).length} hash chains`
                : `Broken at ${ledger.value.first_broken?.table} row ${ledger.value.first_broken?.id}`}
            </p>
          </div>
        </div>
      )}
    </>
  );
}
