import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { Bookmark, Check, Download, Focus, Inbox, Search, X } from "lucide-react";
import {
  api,
  pct,
  type ApplicantSummary,
  type ClaimRow,
  type Decision,
  type DecisionEvent,
  type PortfolioSummary,
  type ResearchSource,
} from "../../api";
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  FilterChips,
  gapDetected,
  QuickRunChip,
  Skeleton,
  VerdictChip,
  type Column,
} from "../../components/ui";
import { CasePane } from "./CasePane";
import { AnimatePresence, Crossfade, NumberTicker, useLive, useTabVisible } from "../../motion";
import { LiveBadge } from "../../components/officer/LiveBadge";
import { LiveHistogram } from "../../components/officer/LiveHistogram";
import { ReasonPicker } from "../../components/officer/ReasonPicker";
import { ReviewMode } from "../../components/officer/ReviewMode";
import { UndoToast } from "../../components/officer/UndoToast";
import { useDeferredActions, type OfficerTask } from "../../components/officer/useDeferredActions";
import { caseLabel, parseApplicantId } from "../../lib/ids";
import { downloadTextFile } from "../../lib/nativeDownloads";
import {
  ACTION_LABEL,
  loadViews,
  removeView,
  storeViews,
  upsertView,
  type OfficerAction,
  type SavedView,
} from "../../lib/officer";

/** The queue holds up to this many applicants (the table is virtualised). */
const QUEUE_LIMIT = 10_000;
/** How long a row the live feed just added stays highlighted. */
const FRESH_MS = 2_400;

type Phase = "loading" | "error" | "ready";
type Filter = "ALL" | Decision;
type LiveData = Partial<PortfolioSummary> & Partial<DecisionEvent>;

/** A `decision` frame as a queue row: new applicants are added, rescored ones updated. */
function upsertDecision(rows: ApplicantSummary[], e: DecisionEvent): ApplicantSummary[] {
  const latest = {
    score_id: e.score_id,
    scored_at: e.scored_at,
    model_version: e.model_version,
    probability: e.probability,
    decision: e.decision,
    recourse_status: "not_applicable" as const,
    source: e.source ?? null,
  };
  const at = rows.findIndex((r) => r.applicant_id === e.applicant_id);
  if (at >= 0) {
    const next = [...rows];
    const old = next[at];
    if (old.latest && old.latest.score_id >= e.score_id) return rows;
    next[at] = { ...old, n_scores: old.n_scores + 1, latest: { ...(old.latest ?? latest), ...latest, recourse_status: old.latest?.recourse_status ?? "not_applicable" } };
    return next;
  }
  return [
    { applicant_id: e.applicant_id, reference: e.reference ?? null, created_at: e.scored_at, source: e.source ?? null, n_scores: 1, latest },
    ...rows,
  ];
}

const DEC_RANK: Record<Decision, number> = { REFER: 0, REJECT: 1, APPROVE: 2 };
const BADGE_TONE: Record<Decision, "approve" | "refer" | "reject"> = {
  APPROVE: "approve",
  REFER: "refer",
  REJECT: "reject",
};
/** A saved officer override, shown beside the model's badge with the same chip as a review action. */
const OVERRIDE_TONE: Record<Decision, "approve" | "escalate" | "decline"> = {
  APPROVE: "approve",
  REFER: "escalate",
  REJECT: "decline",
};
const OVERRIDE_LABEL: Record<Decision, string> = { APPROVE: "Approve", REFER: "Refer", REJECT: "Reject" };

/** One row per applicant, with the fields an officer exports for review. */
function toCsv(rows: ApplicantSummary[]): string {
  const head = [
    "applicant_id",
    "reference",
    "created_at",
    "decision",
    "p_repay",
    "model_version",
    "recourse_status",
    "n_scores",
    "scored_at",
  ];
  const esc = (value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = rows.map((row) =>
    [
      row.applicant_id,
      row.reference,
      row.created_at,
      row.latest?.decision ?? "",
      row.latest ? row.latest.probability.toFixed(4) : "",
      row.latest?.model_version ?? "",
      row.latest?.recourse_status ?? "",
      row.n_scores,
      row.latest?.scored_at ?? "",
    ]
      .map(esc)
      .join(","),
  );
  return [head.join(","), ...lines].join("\n");
}

function shortTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatHours(hours: number | null): string {
  if (hours === null || Number.isNaN(hours)) return "—";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} d`;
}

function Kpi({
  label,
  value,
  hint,
  extra,
  mono = false,
}: {
  label: string;
  value: ReactNode;
  hint: string;
  extra?: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="cs-kpi">
      <p className="cs-kpi__label">{label}</p>
      <p className={mono ? "cs-kpi__value cs-kpi__value--mono" : "cs-kpi__value"}>{value}</p>
      <div className="cs-kpi__foot">
        <span className="cs-kpi__hint">{hint}</span>
        {extra}
      </div>
    </div>
  );
}

function BandHistogram({ summary }: { summary: PortfolioSummary | null }) {
  if (!summary || summary.total_scores === 0) {
    return <p className="cs-caption">No scored decisions yet — the histogram fills in as cases are scored.</p>;
  }
  return <LiveHistogram summary={summary} compact />;
}

interface GapCI {
  value: number;
  lo: number;
  hi: number;
}

/**
 * The served model's recourse-coverage gap is a fairness FINDING (Gap
 * detected / No gap); RQ4-1 and AUD-2 are CLAIMS (Verified / Not verified).
 */
function FairnessWatch({ claims, servedGap }: { claims: ClaimRow[]; servedGap: GapCI | null }) {
  const gap = claims.find((claim) => claim.id === "RQ4-1");
  const audit = claims.find((claim) => claim.id === "AUD-2");

  if (!gap && !audit && !servedGap) {
    return <p className="cs-caption">Fairness audit unavailable in this environment.</p>;
  }

  return (
    <div className="cs-fairness">
      {servedGap ? (
        <div className="cs-fairness__entry">
          <div className="cs-fairness__head">
            <VerdictChip kind="finding" gap={gapDetected(servedGap)} />
            <span className="cs-fairness__label">Served model · recourse coverage</span>
          </div>
          <p className="cs-fairness__evidence">
            rural − urban {(servedGap.value * 100).toFixed(1)} pts, 95% CI [
            {(servedGap.lo * 100).toFixed(1)}, {(servedGap.hi * 100).toFixed(1)}]
          </p>
        </div>
      ) : null}
      {gap ? (
        <div className="cs-fairness__entry">
          <div className="cs-fairness__head">
            <VerdictChip kind="claim" status={gap.status} />
            <span className="cs-fairness__label">Coverage-gap claim · {gap.id}</span>
          </div>
          <p className="cs-fairness__evidence">{gap.evidence}</p>
        </div>
      ) : null}
      {audit ? (
        <div className="cs-fairness__entry">
          <div className="cs-fairness__head">
            <VerdictChip kind="claim" status={audit.status} />
            <span className="cs-fairness__label">Audit-detection claim · {audit.id}</span>
          </div>
          <p className="cs-fairness__evidence">{audit.evidence}</p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Officer decision queue: portfolio strip on top (four KPIs, a band histogram
 * and the fairness watch), then a 58/42 two-pane workspace. The left pane is
 * the refer-first table; the right pane is the inline case workspace, so the
 * queue never disappears behind a drawer.
 */
export function QueuePage() {
  const [params, setParams] = useSearchParams();
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState("");
  const [rows, setRows] = useState<ApplicantSummary[]>([]);
  const [summary, setSummary] = useState<PortfolioSummary | null>(null);
  const [claims, setClaims] = useState<ClaimRow[]>([]);
  const [researchSource, setResearchSource] = useState<ResearchSource | null>(null);
  const [servedGap, setServedGap] = useState<GapCI | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [filter, setFilter] = useState<Filter>("ALL");
  const [query, setQuery] = useState("");
  const [cursorId, setCursorId] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());

  const caseParam = params.get("case");
  const caseId = parseApplicantId(caseParam);

  // Opening a case shows its reasons: record that access (the applicant sees it on their
  // Consent page timeline). Once per case per visit; a failure never blocks the officer.
  const recorded = useRef(new Set<string>());
  useEffect(() => {
    if (caseId === null || recorded.current.has(caseId)) return;
    recorded.current.add(caseId);
    api.recordAccess(caseId).catch(() => undefined);
  }, [caseId]);

  useEffect(() => {
    let alive = true;
    setPhase("loading");
    setError("");

    Promise.allSettled([
      api.applicants(QUEUE_LIMIT),
      api.portfolioSummary(),
      api.claims(),
      api.results(),
    ]).then(
      ([applicants, portfolio, claimRows, results]) => {
        if (!alive) return;
        if (applicants.status === "rejected") {
          setError(
            applicants.reason instanceof Error
              ? applicants.reason.message
              : "The queue could not be loaded.",
          );
          setPhase("error");
          return;
        }
        setRows(withStreamed(applicants.value));
        setSummary(portfolio.status === "fulfilled" ? portfolio.value : null);
        setClaims(claimRows.status === "fulfilled" ? claimRows.value.claims : []);
        setResearchSource(claimRows.status === "fulfilled" ? claimRows.value.source : null);
        const gapCI = results.status === "fulfilled" ? results.value?.C?.served?.group_gaps?.coverage : null;
        setServedGap(gapCI && typeof gapCI.lo === "number" ? (gapCI as GapCI) : null);
        setPhase("ready");
      },
    );

    return () => {
      alive = false;
    };
  }, [reloadKey]);

  // Live. A `decision` frame is applied in place (the row slides in, highlighted); an
  // `override`, a `summary` whose score count disagrees with what we hold (a missed frame,
  // or a reconnect), or a changed fingerprint while polling asks for a SILENT refetch,
  // throttled to one a second and none while the tab is hidden.
  const [refreshKey, setRefreshKey] = useState(0);
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  const freshTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const lastFingerprint = useRef<string | null>(null);
  const knownScores = useRef<number | null>(null);
  // Decisions streamed since mount: re-applied over every full load, so a frame that lands
  // while a fetch is in flight is never lost (upsertDecision skips anything already newer).
  const streamed = useRef<DecisionEvent[]>([]);
  const withStreamed = (list: ApplicantSummary[]) => streamed.current.reduce(upsertDecision, list);
  const fingerprint = (p?: Partial<PortfolioSummary> | null) =>
    p ? [p.total_scores, p.pending_refers, p.approval_rate].join("|") : null;
  useEffect(() => {
    if (summary) {
      lastFingerprint.current = fingerprint(summary);   // baseline from every load
      knownScores.current = summary.total_scores;
    }
  }, [summary]);
  useEffect(() => {
    const timers = freshTimers.current;
    return () => timers.forEach((t) => clearTimeout(t));
  }, []);
  const markFresh = useCallback((id: string) => {
    setFresh((current) => new Set(current).add(id));
    clearTimeout(freshTimers.current.get(id));
    freshTimers.current.set(
      id,
      setTimeout(() => {
        freshTimers.current.delete(id);
        setFresh((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        });
      }, FRESH_MS),
    );
  }, []);
  const live = useLive<LiveData>("/api/stream/decisions", {
    events: ["decision", "override", "summary"],
    pollUrl: "/api/portfolio/summary",
    onEvent: (event) => {
      if (event.event === "poll") {
        const next = fingerprint(event.data);
        if (next !== lastFingerprint.current) setRefreshKey((k) => k + 1);
        return;
      }
      if (event.event === "decision") {
        const e = event.data as DecisionEvent;
        if (typeof e.applicant_id !== "string") return;
        // A reconnect can replay frames: apply and highlight each decision once.
        if (streamed.current.some((seen) => seen.score_id === e.score_id)) return;
        streamed.current = [...streamed.current.slice(-199), e];
        setRows((current) => upsertDecision(current, e));
        if (knownScores.current !== null) knownScores.current += 1;
        markFresh(e.applicant_id);
        return;
      }
      if (event.event === "summary") {
        const total = event.data.total_scores;
        if (typeof total === "number" && total === knownScores.current) return;
      }
      setRefreshKey((k) => k + 1);
    },
  });

  const lastRefresh = useRef(0);
  const visible = useTabVisible();
  useEffect(() => {
    if (refreshKey === 0 || phase !== "ready" || !visible) return;
    let alive = true;
    const wait = Math.max(0, 1000 - (Date.now() - lastRefresh.current));
    const timer = setTimeout(() => {
      lastRefresh.current = Date.now();
      Promise.allSettled([api.applicants(QUEUE_LIMIT), api.portfolioSummary()]).then(([applicants, portfolio]) => {
        if (!alive) return;
        if (applicants.status === "fulfilled") setRows(withStreamed(applicants.value));
        if (portfolio.status === "fulfilled") setSummary(portfolio.value);
      });
    }, wait);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // `phase` is read, not a trigger: a refresh only ever follows a live event (or the tab
    // becoming visible again with one pending).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey, visible]);

  // Saved views (filter + search), kept in this browser.
  const [views, setViews] = useState<SavedView[]>(() => loadViews());
  const [naming, setNaming] = useState<string | null>(null);
  const saveView = () => {
    if (naming === null) return;
    const next = upsertView(views, { name: naming, filter, query: query.trim() });
    setViews(next);
    storeViews(next);
    setNaming(null);
  };
  const dropView = (name: string) => {
    const next = removeView(views, name);
    setViews(next);
    storeViews(next);
  };

  // Officer actions (bulk and review mode) wait 10 s before anything is written.
  const [acted, setActed] = useState<Map<string, OfficerAction>>(() => new Map());
  const [actionError, setActionError] = useState("");
  const deferred = useDeferredActions({
    onCommitted: () => setRefreshKey((k) => k + 1),
    onError: (task, message) => {
      setActionError(`${ACTION_LABEL[task.action]} was not saved: ${message}`);
      setActed((current) => {
        const next = new Map(current);
        for (const c of task.cases) next.delete(c.id);
        return next;
      });
    },
  });
  const act = useCallback(
    (cases: ApplicantSummary[], action: OfficerAction, reason: string) => {
      setActionError("");
      deferred.schedule({ action, reason, cases: cases.map((c) => ({ id: c.applicant_id, reference: c.reference })) });
      setActed((current) => {
        const next = new Map(current);
        for (const c of cases) next.set(c.applicant_id, action);
        return next;
      });
    },
    [deferred],
  );
  const forget = (task: OfficerTask | undefined) => {
    if (!task) return;
    setActed((current) => {
      const next = new Map(current);
      for (const c of task.cases) next.delete(c.id);
      return next;
    });
  };
  const undo = (id: number) => {
    const task = deferred.pending.find((p) => p.id === id)?.payload;
    if (deferred.undo(id)) forget(task);
  };
  const undoLast = () => forget(deferred.undoLast()?.payload);

  const [bulk, setBulk] = useState<OfficerAction | null>(null);
  const [reviewing, setReviewing] = useState<ApplicantSummary[] | null>(null);

  const counts = useMemo(() => {
    const tally: Record<Filter, number> = { ALL: rows.length, REFER: 0, APPROVE: 0, REJECT: 0 };
    for (const row of rows) {
      if (row.latest) tally[row.latest.decision] += 1;
    }
    return tally;
  }, [rows]);

  const filtered = useMemo(() => {
    let list = rows;
    if (filter !== "ALL") list = list.filter((row) => row.latest?.decision === filter);
    const needle = query.trim().toLowerCase();
    if (needle) {
      list = list.filter(
        (row) =>
          String(row.applicant_id).includes(needle) ||
          (row.reference ?? "").toLowerCase().includes(needle),
      );
    }
    return [...list].sort(
      (a, b) =>
        (a.latest ? DEC_RANK[a.latest.decision] : 3) -
          (b.latest ? DEC_RANK[b.latest.decision] : 3) ||
        (a.latest?.probability ?? 1) - (b.latest?.probability ?? 1),
    );
  }, [rows, filter, query]);

  // Keep the highlight on a row that still exists after filtering.
  useEffect(() => {
    setCursorId((current) => {
      if (filtered.length === 0) return null;
      if (current !== null && filtered.some((row) => row.applicant_id === current)) return current;
      return filtered[0].applicant_id;
    });
  }, [filtered]);

  const openCase = useCallback(
    (id: string) => {
      setCursorId(id);
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.set("case", String(id));
          return next;
        },
        { replace: false },
      );
    },
    [setParams],
  );

  const closeCase = useCallback(() => {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete("case");
        return next;
      },
      { replace: true },
    );
  }, [setParams]);

  const togglePick = useCallback((id: string) => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const exportCsv = useCallback(async () => {
    const targets = picked.size
      ? filtered.filter((row) => picked.has(row.applicant_id))
      : filtered;
    if (targets.length === 0) return;
    await downloadTextFile(
      `creditsetu-queue-${new Date().toISOString().slice(0, 10)}.csv`,
      toCsv(targets),
      "text/csv;charset=utf-8",
    );
  }, [filtered, picked]);

  // Review mode works the refer backlog: every REFER not yet acted on, lowest P first.
  const openReview = useCallback(() => {
    const backlog = rows
      .filter((row) => row.latest?.decision === "REFER" && !acted.has(row.applicant_id))
      .sort((a, b) => (a.latest?.probability ?? 1) - (b.latest?.probability ?? 1));
    setReviewing(backlog);
  }, [rows, acted]);

  // ?ref=DEMO-DASH opens that case (the 90-second demo and shared links use references).
  const refParam = params.get("ref");
  useEffect(() => {
    if (!refParam || phase !== "ready") return;
    const row = rows.find((r) => r.reference === refParam);
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete("ref");
        if (row) next.set("case", String(row.applicant_id));
        return next;
      },
      { replace: true },
    );
    if (row) setCursorId(row.applicant_id);
  }, [refParam, phase, rows, setParams]);

  // Cmd/Ctrl+K → "Export queue CSV" lands here with ?export=1.
  const exportParam = params.get("export");
  useEffect(() => {
    if (exportParam !== "1" || phase !== "ready") return;
    exportCsv();
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete("export");
        return next;
      },
      { replace: true },
    );
  }, [exportParam, phase, exportCsv, setParams]);

  // Row shortcuts stay global (but respect inputs and dialogs), so j/k works
  // even before the officer clicks the table.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) {
        return;
      }
      if (document.querySelector(".cs-dialog, .cs-review, .cs-reason")) return;
      if (event.key === "u" && deferred.pending.length) {
        event.preventDefault();
        undoLast();
        return;
      }
      if (filtered.length === 0) return;
      if (event.key === "r") {
        event.preventDefault();
        openReview();
        return;
      }

      const index = Math.max(
        0,
        filtered.findIndex((row) => row.applicant_id === cursorId),
      );
      // Step from the latest cursor, not the one this handler was attached with: keys pressed
      // faster than a render (held j, a busy machine) would otherwise each step from the same
      // row and moves were lost.
      const step = (by: number) =>
        setCursorId((current) => {
          const at = Math.max(0, filtered.findIndex((row) => row.applicant_id === current));
          return filtered[Math.min(Math.max(at + by, 0), filtered.length - 1)].applicant_id;
        });
      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        step(1);
      } else if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        step(-1);
      } else if (event.key === "Enter") {
        event.preventDefault();
        openCase(filtered[index].applicant_id);
      } else if (event.key === "x" || event.key === " ") {
        event.preventDefault();
        togglePick(filtered[index].applicant_id);
      } else if (event.key === "e") {
        event.preventDefault();
        exportCsv();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, cursorId, openCase, togglePick, exportCsv, deferred.pending]);

  const columns: Column<ApplicantSummary>[] = [
    {
      id: "pick",
      header: "Pick",
      cell: (row) => {
        const isPicked = picked.has(row.applicant_id);
        return (
          <button
            type="button"
            className="cs-queue__pick"
            aria-pressed={isPicked}
            aria-label={`${isPicked ? "Unpick" : "Pick"} case ${
              caseLabel(row.reference, row.applicant_id, "")
            }`}
            onClick={(event) => {
              event.stopPropagation();
              togglePick(row.applicant_id);
            }}
          >
            {isPicked ? <Check aria-hidden="true" focusable="false" size={13} /> : null}
          </button>
        );
      },
    },
    {
      id: "case",
      header: "Case",
      cell: (row) => (
        <span className="cs-queue__case">
          <span className="cs-queue__ref">{caseLabel(row.reference, row.applicant_id)}</span>
          <span className="cs-queue__id">
            #{row.applicant_id} · {row.n_scores} score{row.n_scores === 1 ? "" : "s"}
          </span>
        </span>
      ),
    },
    {
      id: "decision",
      header: "Decision",
      cell: (row) => {
        const done = acted.get(row.applicant_id);
        return (
          <span className="cs-queue__decision">
            {row.latest ? <Badge status={BADGE_TONE[row.latest.decision]} /> : <span className="cs-caption">Unscored</span>}
            {done ? (
              <span className={`cs-queue__acted cs-queue__acted--${done}`} data-acted={done}>
                {ACTION_LABEL[done]}
              </span>
            ) : row.override ? (
              <span className={`cs-queue__acted cs-queue__acted--${OVERRIDE_TONE[row.override.decision]}`}
                data-override={row.override.decision} title={`Officer override by ${row.override.actor}`}>
                Officer: {OVERRIDE_LABEL[row.override.decision]}
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      id: "probability",
      header: "P(repay)",
      align: "right",
      cell: (row) => pct(row.latest?.probability),
    },
    {
      id: "scored",
      header: "Scored",
      cell: (row) => (row.latest ? shortTime(row.latest.scored_at) : "—"),
    },
  ];

  const pickedCount = picked.size;

  return (
    <div className="cs-page cs-queue">
      <header className="cs-page__head">
        <div>
          <p className="cs-eyebrow">Officer · Workspace</p>
          <h1>Decision queue</h1>
          <p className="cs-lede">
            Every scored application, refer-first. Open a case beside the queue to read the reasons,
            the policy lines and the audit trail without losing your place.
          </p>
        </div>
        <div className="cs-row">
          <LiveBadge status={live.status} />
          <Button variant="secondary" onClick={openReview} disabled={phase !== "ready"}>
            <Focus aria-hidden="true" focusable="false" size={15} />
            Review mode <kbd className="cs-kbd">r</kbd>
          </Button>
          <Button variant="secondary" onClick={exportCsv} disabled={filtered.length === 0}>
            <Download aria-hidden="true" focusable="false" size={15} />
            Export CSV{pickedCount ? ` (${pickedCount} picked)` : ""}
          </Button>
        </div>
      </header>

      <section className="cs-queue__strip" aria-label="Portfolio overview">
        <Kpi
          label="Pending refers"
          value={summary ? <NumberTicker value={summary.pending_refers} /> : "—"}
          hint="latest decision is REFER"
        />
        <Kpi
          label="Approval rate"
          value={
            summary && summary.approval_rate != null ? (
              <NumberTicker value={summary.approval_rate} format={(v) => pct(v)} />
            ) : (
              "—"
            )
          }
          hint={summary ? `of ${summary.total_applicants} cases scored` : "loading…"}
        />
        <Kpi
          label="Median time to decision"
          value={summary ? formatHours(summary.median_decision_hours) : "—"}
          hint="submission → decision"
        />
        <Kpi
          label="Model version"
          value={summary?.model_version ?? "—"}
          hint={summary ? `${summary.model_versions} version(s) in the log` : "loading…"}
          mono
          extra={
            summary ? (
              <Badge status={summary.drift ? "refer" : "approve"}>
                {summary.drift ? "Drift" : "Stable"}
              </Badge>
            ) : null
          }
        />
        <div className="cs-kpi cs-queue__histogram">
          <p className="cs-kpi__label">Calibrated score bands</p>
          <BandHistogram summary={summary} />
        </div>
        <div className="cs-kpi cs-queue__fairness">
          <div className="cs-kpi__foot cs-kpi__foot--top">
            <p className="cs-kpi__label">Fairness watch</p>
            <span className="cs-caption">from /research/claims</span>
          </div>
          <QuickRunChip source={researchSource} />
          <FairnessWatch claims={claims} servedGap={servedGap} />
        </div>
      </section>

      <div className="cs-queue__panes">
        <section className="cs-queue__list" aria-label="Queue">
          <div className="cs-queue__toolbar">
            <FilterChips<Filter>
              label="Filter by decision"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "ALL", label: "All", count: counts.ALL },
                { value: "REFER", label: "Refer", count: counts.REFER },
                { value: "APPROVE", label: "Approve", count: counts.APPROVE },
                { value: "REJECT", label: "Decline", count: counts.REJECT },
              ]}
            />
            <div className="cs-queue__search">
              <Search aria-hidden="true" focusable="false" size={15} />
              <input
                type="search"
                className="cs-input"
                aria-label="Search queue by reference or ID"
                placeholder="Search reference or ID"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          </div>

          <div className="cs-queue__views" role="group" aria-label="Saved views">
            {views.map((view) => (
              <span className="cs-queue__view" key={view.name}>
                <button
                  type="button"
                  className="cs-queue__view-btn"
                  aria-pressed={view.filter === filter && view.query === query.trim()}
                  onClick={() => {
                    setFilter(view.filter);
                    setQuery(view.query);
                  }}
                >
                  <Bookmark aria-hidden="true" focusable="false" size={13} />
                  {view.name}
                </button>
                <button type="button" className="cs-queue__view-x" aria-label={`Delete saved view ${view.name}`} onClick={() => dropView(view.name)}>
                  <X aria-hidden="true" focusable="false" size={12} />
                </button>
              </span>
            ))}
            {naming === null ? (
              <Button variant="ghost" size="sm" onClick={() => setNaming(filter === "ALL" ? (query.trim() || "My view") : `${filter[0]}${filter.slice(1).toLowerCase()}s${query.trim() ? ` · ${query.trim()}` : ""}`)}>
                Save view
              </Button>
            ) : (
              <form
                className="cs-queue__viewform"
                onSubmit={(event) => {
                  event.preventDefault();
                  saveView();
                }}
              >
                <input
                  className="cs-input"
                  aria-label="Name this view"
                  value={naming}
                  maxLength={40}
                  autoFocus
                  onChange={(event) => setNaming(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setNaming(null);
                  }}
                />
                <Button size="sm" type="submit" disabled={!naming.trim()}>
                  Save
                </Button>
              </form>
            )}
          </div>

          {pickedCount > 0 ? (
            <div className="cs-queue__bulk" role="group" aria-label="Bulk actions">
              {bulk ? (
                <ReasonPicker
                  action={bulk}
                  count={pickedCount}
                  onCancel={() => setBulk(null)}
                  onPick={(reason) => {
                    act(rows.filter((row) => picked.has(row.applicant_id)), bulk, reason);
                    setBulk(null);
                    setPicked(new Set());
                  }}
                />
              ) : (
                <>
                  <span className="cs-queue__bulk-count">{pickedCount} picked</span>
                  <Button size="sm" onClick={() => setBulk("approve")}>Approve</Button>
                  <Button size="sm" variant="danger" onClick={() => setBulk("decline")}>Decline</Button>
                  <Button size="sm" variant="secondary" onClick={() => setBulk("escalate")}>Escalate</Button>
                  <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
                </>
              )}
            </div>
          ) : null}
          {actionError ? (
            <p className="cs-case__error" role="alert">
              {actionError}
            </p>
          ) : null}

          <p className="cs-caption cs-queue__hints">
            <kbd className="cs-kbd">j</kbd>/<kbd className="cs-kbd">k</kbd> move ·{" "}
            <kbd className="cs-kbd">Enter</kbd> open · <kbd className="cs-kbd">x</kbd> pick ·{" "}
            <kbd className="cs-kbd">e</kbd> export · <kbd className="cs-kbd">r</kbd> review ·{" "}
            <span aria-live="polite">
              {filtered.length} of {rows.length} cases
            </span>
          </p>

          <Crossfade
            id={phase === "ready" ? (filtered.length === 0 ? "empty" : "ready") : phase}
          >
            {phase === "loading" ? (
              <div className="cs-queue__skeleton" role="status" aria-label="Loading the queue">
                {[0, 1, 2, 3, 4, 5].map((index) => (
                  <Skeleton key={index} height={38} />
                ))}
              </div>
            ) : phase === "error" ? (
              <EmptyState
                icon={<Inbox aria-hidden="true" focusable="false" />}
                title="The queue did not load"
                description={error}
                action={
                  <Button variant="secondary" onClick={() => setReloadKey((value) => value + 1)}>
                    Try again
                  </Button>
                }
              />
            ) : filtered.length === 0 ? (
              <EmptyState
                icon={<Inbox aria-hidden="true" focusable="false" />}
                title="No cases match"
                description={
                  rows.length === 0
                    ? "Score an application and it will appear here."
                    : "Clear the search or pick another status to see the rest of the queue."
                }
                action={
                  rows.length > 0 ? (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setFilter("ALL");
                        setQuery("");
                      }}
                    >
                      Clear filters
                    </Button>
                  ) : null
                }
              />
            ) : (
              <DataTable
                caption="Decision queue"
                columns={columns}
                rows={filtered}
                getRowId={(row) => row.applicant_id}
                selectedId={cursorId}
                onRowActivate={(row) => openCase(row.applicant_id)}
                rowClassName={(row) => (fresh.has(row.applicant_id) ? "cs-table__row--fresh" : undefined)}
              />
            )}
          </Crossfade>
        </section>

        <div className="cs-queue__case-column">
          {caseId !== null ? (
            <CasePane
              id={caseId}
              onClose={closeCase}
              onChanged={() => setReloadKey((value) => value + 1)}
            />
          ) : (
            <div className="cs-case cs-case--empty">
              <EmptyState
                icon={<Inbox aria-hidden="true" focusable="false" />}
                title="No case open"
                description={
                  filtered.length > 0
                    ? "Pick a row, or press j/k and Enter, to open the case beside the queue."
                    : "Cases appear here once an application has been scored."
                }
              />
            </div>
          )}
        </div>
      </div>

      <UndoToast pending={deferred.pending} onUndo={undo} />
      <AnimatePresence>
        {reviewing ? (
          <ReviewMode
            key="review"
            cases={reviewing}
            pending={deferred.pending}
            acted={acted}
            onAct={(row, action, reason) => act([row], action, reason)}
            onUndoLast={undoLast}
            onExit={() => setReviewing(null)}
          />
        ) : null}
      </AnimatePresence>
    </div>
  );
}
