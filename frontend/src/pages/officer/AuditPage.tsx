import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { Check, Download, Link2, Link2Off, Search, ShieldCheck, ShieldAlert, ScrollText } from "lucide-react";
import { api, ensureFreshSession, type LedgerEntries, type LedgerEntry, type LedgerKind, type LedgerTable, type LedgerVerify } from "../../api";
import { Button, EmptyState, FilterChips, Skeleton } from "../../components/ui";
import { shortHash } from "../../lib/officer";
import { Crossfade } from "../../motion";
import { caseLabel } from "../../lib/ids";
import { apiInit } from "../../lib/apiUrl";
import { downloadTextFile } from "../../lib/nativeDownloads";

const CHAINS: Array<{ table: LedgerTable; label: string; kinds: Array<{ value: LedgerKind; label: string }> }> = [
  { table: "score_logs", label: "Decisions", kinds: [] },
  {
    table: "audit_events",
    label: "Officer actions",
    kinds: [
      { value: "override", label: "Overrides" },
      { value: "escalate", label: "Escalations" },
      { value: "note", label: "Notes" },
    ],
  },
  { table: "consent_events", label: "Consent", kinds: [] },
  {
    table: "case_events",
    label: "Case events",
    kinds: [
      { value: "review_request", label: "Review requests" },
      { value: "access", label: "Access" },
    ],
  },
];

const KIND_LABEL: Record<LedgerKind, string> = {
  decision: "Decision",
  override: "Override",
  note: "Note",
  escalate: "Escalation",
  consent: "Consent",
  review_request: "Review request",
  access: "Access",
  register: "Account created",
  login: "Sign-in",
  login_failed: "Failed sign-in",
  locked: "Account locked",
  logout: "Sign-out",
  refresh_reuse: "Session token reused",
  staff_created: "Staff account created",
  invite_redeemed: "Staff invite redeemed",
};

function when(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

type Verdict = "ok" | "broken" | "unchecked";

/** What the verify result says about one row of the chain on screen. */
function verdictFor(entry: LedgerEntry, result: LedgerVerify | null): Verdict | null {
  if (!result) return null;
  const broken = result.first_broken;
  if (!broken || broken.table !== entry.table) {
    // An intact chain (or one checked before a break in another table): every row verified.
    return result.tables[entry.table] && entry.index < result.tables[entry.table].rows ? "ok" : "unchecked";
  }
  if (entry.index < broken.index) return "ok";
  return entry.index === broken.index ? "broken" : "unchecked";
}

/**
 * /officer/audit: the tamper-evident ledger drawn as a vertical chain, newest at the top.
 * Each block shows its position in the chain and its prev → row hashes; filters thin the view
 * (gaps are drawn as gaps). "Verify ledger" re-hashes every chain on the server and the check
 * travels up the links from the oldest row on screen; a break is marked where it is. JSONL
 * export gives anyone the rows to re-derive every hash offline.
 */
export function AuditPage({ audience = "officer" }: { audience?: "officer" | "research" }) {
  const readOnly = audience === "research";
  const [table, setTable] = useState<LedgerTable>("score_logs");
  const [kind, setKind] = useState<LedgerKind | "ALL">("ALL");
  const [search, setSearch] = useState("");
  const [reference, setReference] = useState("");
  const [data, setData] = useState<LedgerEntries | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [verify, setVerify] = useState<{ state: "idle" | "running" | "done" | "error"; result: LedgerVerify | null; at?: string; message?: string }>({
    state: "idle",
    result: null,
  });

  useEffect(() => {
    const timer = setTimeout(() => setReference(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let alive = true;
    setPhase("loading");
    api.ledgerEntries({ table, kind: kind === "ALL" ? null : kind, reference: reference || null, limit: 60 }).then(
      (value) => {
        if (!alive) return;
        setData(value);
        setPhase("ready");
      },
      (cause: unknown) => {
        if (!alive) return;
        setError(cause instanceof Error ? cause.message : "The ledger did not load.");
        setPhase("error");
      },
    );
    return () => {
      alive = false;
    };
  }, [table, kind, reference, reloadKey]);

  const loadMore = useCallback(() => {
    if (!data?.next_before_id) return;
    setMore(true);
    api
      .ledgerEntries({ table, kind: kind === "ALL" ? null : kind, reference: reference || null, before_id: data.next_before_id, limit: 60 })
      .then(
        (page) => setData((d) => (d ? { ...page, entries: [...d.entries, ...page.entries] } : page)),
        () => undefined,
      )
      .finally(() => setMore(false));
  }, [data, table, kind, reference]);

  const [exporting, setExporting] = useState("");
  async function exportJsonl(which: LedgerTable | null) {
    setExporting("");
    try {
      // With the bearer token in the app (a plain link would not carry it); saved through the
      // share sheet there, as a download on the web (src/lib/nativeDownloads.ts).
      await ensureFreshSession();
      const res = await fetch(api.ledgerExportUrl(which), apiInit());
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      await downloadTextFile(
        `creditsetu-ledger-${which ?? "all"}-${new Date().toISOString().slice(0, 10)}.jsonl`,
        await res.text(),
        "application/x-ndjson",
      );
    } catch (cause) {
      setExporting(`Export failed: ${cause instanceof Error ? cause.message : "no answer"}`);
    }
  }

  async function runVerify() {
    setVerify({ state: "running", result: null });
    try {
      const result = await api.ledgerVerify();
      setVerify({ state: "done", result, at: new Date().toISOString() });
    } catch (cause) {
      setVerify({ state: "error", result: null, message: cause instanceof Error ? cause.message : "Verification did not run." });
    }
  }

  const chain = CHAINS.find((c) => c.table === table)!;
  const entries = data?.entries ?? [];
  const result = verify.state === "done" ? verify.result : null;
  const totalRows = result ? Object.values(result.tables).reduce((n, t) => n + t.rows, 0) : 0;

  return (
    <div className="cs-page cs-audit">
      <header className="cs-page__head">
        <div>
          <p className="cs-eyebrow">{readOnly ? "Researcher · Audit" : "Officer · Governance"}</p>
          <h1>Audit ledger</h1>
          <p className="cs-lede">
            {readOnly
              ? "The same tamper-evident decision trail officers see, read-only, for research and regulatory review. Verify the chains or export them to check them yourself."
              : "Every decision, override and consent, hash-chained in the order it was written. Verify the chains or export them to check them yourself."}
          </p>
          {readOnly ? (
            <div className="cs-page__flags">
              <span className="cs-sourcechip" data-readonly="true">
                Read only
              </span>
            </div>
          ) : null}
        </div>
        <div className="cs-row">
          <Button onClick={() => void runVerify()} disabled={verify.state === "running"}>
            <ShieldCheck aria-hidden="true" focusable="false" size={15} />
            {verify.state === "running" ? "Verifying…" : "Verify ledger"}
          </Button>
          <Button variant="secondary" onClick={() => void exportJsonl(table)}>
            <Download aria-hidden="true" focusable="false" size={15} />
            Export JSONL
          </Button>
        </div>
      </header>

      <div className="cs-audit__verdict" role="status" aria-live="polite">
        {verify.state === "done" && result ? (
          result.ok ? (
            <p className="cs-audit__banner cs-audit__banner--ok" data-verify="ok">
              <ShieldCheck aria-hidden="true" focusable="false" size={18} />
              Ledger intact: {Object.keys(result.tables).length} chains, {totalRows} rows re-hashed at {when(verify.at ?? null)}.
            </p>
          ) : (
            <p className="cs-audit__banner cs-audit__banner--broken" data-verify="broken">
              <ShieldAlert aria-hidden="true" focusable="false" size={18} />
              Break in {result.first_broken?.table} at position {result.first_broken?.index} (row id {result.first_broken?.id}):{" "}
              {result.first_broken?.reason}.
            </p>
          )
        ) : verify.state === "error" ? (
          <p className="cs-audit__banner cs-audit__banner--broken">Verification did not run: {verify.message}</p>
        ) : null}
      </div>

      <div className="cs-audit__layout">
        <aside className="cs-card cs-audit__filters" aria-label="Ledger filters">
          <FilterChips<LedgerTable>
            label="Chain"
            value={table}
            onChange={(next) => {
              setTable(next);
              setKind("ALL");
            }}
            options={CHAINS.map((c) => ({
              value: c.table,
              label: c.label,
              count: result?.tables[c.table]?.rows ?? (c.table === table ? data?.rows : undefined),
            }))}
          />
          {chain.kinds.length ? (
            <FilterChips<LedgerKind | "ALL">
              label="Kind"
              value={kind}
              onChange={setKind}
              options={[{ value: "ALL", label: "All" }, ...chain.kinds]}
            />
          ) : null}
          <div className="cs-queue__search">
            <Search aria-hidden="true" focusable="false" size={15} />
            <input
              type="search"
              className="cs-input"
              aria-label="Filter by case reference"
              placeholder="Case reference"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          {result ? (
            <dl className="cs-audit__heads">
              {Object.entries(result.tables).map(([name, t]) => (
                <div key={name}>
                  <dt>{CHAINS.find((c) => c.table === name)?.label ?? name}</dt>
                  <dd>
                    {t.rows} row{t.rows === 1 ? "" : "s"} · head <code title={t.head}>{shortHash(t.head)}</code>
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="cs-caption">Verify to see each chain's head hash. Record a head elsewhere to catch a rewrite of the newest rows later.</p>
          )}
          <Button variant="ghost" size="sm" onClick={() => void exportJsonl(null)}>
            Export every chain (JSONL)
          </Button>
          {exporting ? (
            <p className="cs-case__error" role="alert">
              {exporting}
            </p>
          ) : null}
        </aside>

        <section className="cs-audit__chainwrap" aria-label={`${chain.label} chain`}>
          <p className="cs-caption cs-audit__count">
            {data ? `${data.matched} of ${data.rows} rows${data.matched !== data.rows ? " match the filters" : ""}` : "—"}
          </p>
          <Crossfade id={phase === "ready" ? (entries.length ? `ready-${table}` : "empty") : phase}>
            {phase === "loading" ? (
              <div className="cs-audit__skeleton" role="status" aria-label="Loading the chain">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} height={84} />
                ))}
              </div>
            ) : phase === "error" ? (
              <EmptyState
                icon={<ScrollText aria-hidden="true" focusable="false" />}
                title="The ledger did not load"
                description={error}
                action={
                  <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
                    Try again
                  </Button>
                }
              />
            ) : entries.length === 0 ? (
              <EmptyState
                icon={<ScrollText aria-hidden="true" focusable="false" />}
                title="No rows match"
                description={data?.rows ? "Clear the filters to see the whole chain." : "Nothing has been written to this chain yet."}
              />
            ) : (
              <ol className="cs-chain" data-verify={verify.state} data-table={table}>
                {entries.map((entry, i) => {
                  const verdict = verdictFor(entry, result);
                  const older = entries[i + 1];
                  const gap = older ? entry.index - older.index - 1 : entry.index;
                  const linked = older && gap === 0 ? entry.prev_hash === older.row_hash : null;
                  // The check travels up from the oldest row on screen.
                  const step = entries.length - 1 - i;
                  return (
                    <li
                      key={`${entry.table}-${entry.id}`}
                      className={`cs-chain__item ${verdict ? `cs-chain__item--${verdict}` : ""}`.trim()}
                      data-index={entry.index}
                      data-verdict={verdict ?? undefined}
                      style={{ "--chain-step": step } as CSSProperties}
                    >
                      <article className="cs-chain__block" aria-label={`Position ${entry.index}: ${KIND_LABEL[entry.kind]}`}>
                        <div className="cs-chain__top">
                          <span className="cs-chain__pos">#{entry.index}</span>
                          <span className={`cs-chain__kind cs-chain__kind--${entry.kind}`}>{KIND_LABEL[entry.kind]}</span>
                          <time className="cs-caption" dateTime={entry.at ?? undefined}>
                            {when(entry.at)}
                          </time>
                          {entry.applicant_id ? (
                            readOnly ? (
                              <span className="cs-chain__ref">{caseLabel(entry.reference, entry.applicant_id)}</span>
                            ) : (
                              <Link className="cs-chain__ref" to={`/officer/queue?case=${entry.applicant_id}`}>
                                {caseLabel(entry.reference, entry.applicant_id)}
                              </Link>
                            )
                          ) : null}
                          <span className="cs-chain__check" aria-hidden="true">
                            {verdict === "broken" ? <Link2Off focusable="false" size={14} /> : <Check focusable="false" size={14} />}
                          </span>
                        </div>
                        <p className="cs-chain__summary">{entry.summary}</p>
                        <p className="cs-chain__hashes">
                          {entry.actor ? <span>by {entry.actor} · </span> : null}
                          prev <code title={entry.prev_hash ?? ""}>{shortHash(entry.prev_hash)}</code> → row{" "}
                          <code title={entry.row_hash ?? ""}>{shortHash(entry.row_hash)}</code>
                        </p>
                        {verdict === "broken" && result?.first_broken ? (
                          <p className="cs-chain__reason" role="alert">
                            {result.first_broken.reason}
                          </p>
                        ) : null}
                        {verdict ? <span className="cs-sr-only">{verdict === "ok" ? "Verified" : verdict === "broken" ? "Broken" : "Not verified (after the break)"}</span> : null}
                      </article>
                      {gap > 0 ? (
                        <p className="cs-chain__gap">
                          <Link2 aria-hidden="true" focusable="false" size={13} />
                          {gap} row{gap === 1 ? "" : "s"} {older ? "not shown" : "before this one, not shown"}
                        </p>
                      ) : (
                        <span className={`cs-chain__link ${linked === false ? "cs-chain__link--mismatch" : ""}`.trim()} aria-hidden="true" />
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </Crossfade>
          {data?.next_before_id ? (
            <Button variant="secondary" onClick={loadMore} disabled={more}>
              {more ? "Loading…" : "Load older rows"}
            </Button>
          ) : null}
        </section>
      </div>
    </div>
  );
}
