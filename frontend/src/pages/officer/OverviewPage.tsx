import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Clock3, Inbox, MessageSquareText, Siren } from "lucide-react";
import {
  api,
  ApiError,
  pct,
  type Attention,
  type AttentionItem,
  type Decision,
  type DecisionEvent,
  type ModelCard,
  type OverrideEvent,
  type PortfolioSummary,
  type SimStatus,
} from "../../api";
import { Badge, Button, EmptyState, Skeleton, Switch } from "../../components/ui";
import { LiveBadge } from "../../components/officer/LiveBadge";
import { LiveHistogram } from "../../components/officer/LiveHistogram";
import { AnimatePresence, LayoutGroup, m, NumberTicker, presets, Stagger, useLive, useReducedMotionSafe, useTabVisible } from "../../motion";
import { ageText } from "../../lib/officer";
import { DecisionMix, LedgerTile, QueuePreview, useLatestDecisions } from "../../components/officer/OverviewCards";
import { caseLabel } from "../../lib/ids";
import { useDemoStatus } from "../../demo/DemoTour";

const FEED_SIZE = 10;
const TONE: Record<Decision, "approve" | "refer" | "reject"> = { APPROVE: "approve", REFER: "refer", REJECT: "reject" };

interface FeedItem {
  key: string;
  kind: "decision" | "override";
  at: string;
  applicantId: string;
  reference: string | null;
  decision: Decision;
  probability: number | null;
  source: string | null;
  actor: string | null;
}

type LiveData = Partial<PortfolioSummary> & Partial<DecisionEvent> & Partial<OverrideEvent> & { simulation_running?: boolean };

function clock(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

/** Pending refers by age; the buckets past the overdue line are drawn in the refer colour. */
function AgeingChart({ attention }: { attention: Attention }) {
  const max = Math.max(1, ...attention.ageing.map((b) => b.count));
  return (
    <figure className="cs-ageing">
      <ul className="cs-ageing__rows">
        {attention.ageing.map((bucket) => {
          const overdue = bucket.lo_hours >= attention.older_than_hours;
          return (
            <li className={`cs-ageing__row ${overdue ? "cs-ageing__row--overdue" : ""}`.trim()} key={bucket.label} data-count={bucket.count}>
              <span className="cs-ageing__label">{bucket.label}</span>
              <span className="cs-ageing__track" aria-hidden="true">
                <span className="cs-ageing__bar" style={{ transform: `scaleX(${bucket.count / max})` }} />
              </span>
              <span className="cs-ageing__count">{bucket.count}</span>
            </li>
          );
        })}
      </ul>
      <figcaption className="cs-caption">
        Pending refers by time since the REFER decision · overdue after {attention.older_than_hours} h
      </figcaption>
    </figure>
  );
}

const WHY: Record<AttentionItem["why"], { label: string; Icon: typeof Siren }> = {
  escalated: { label: "Escalated", Icon: Siren },
  review_request: { label: "Review requested", Icon: MessageSquareText },
  aged_refer: { label: "Refer waiting", Icon: Clock3 },
};

function NeedsAttention({ items }: { items: AttentionItem[] }) {
  if (items.length === 0) {
    return (
      <EmptyState
        icon={<Inbox aria-hidden="true" focusable="false" />}
        title="Nothing needs attention"
        description="No escalations, no open review requests and no refer older than the overdue line."
      />
    );
  }
  return (
    <ol className="cs-attention">
      {items.map((item) => {
        const { label, Icon } = WHY[item.why];
        return (
          <li key={`${item.why}-${item.applicant_id}`} className={`cs-attention__item cs-attention__item--${item.why}`} data-why={item.why}>
            <span className="cs-attention__icon" aria-hidden="true">
              <Icon focusable="false" size={15} />
            </span>
            <span className="cs-attention__main">
              <Link className="cs-attention__ref" to={`/officer/queue?case=${item.applicant_id}`}>
                {caseLabel(item.reference, item.applicant_id)}
              </Link>
              <span className="cs-attention__why">
                {label} · {ageText(item.hours)}
                {item.detail ? ` · “${item.detail}”` : ""}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * /officer/overview: the live board. KPI tiles, the decision feed from the SSE stream (rows
 * slide in), a band histogram and an ageing chart that update live, what needs attention,
 * model health, and the simulator switch. Every number comes from an API response.
 */
export function OverviewPage() {
  const [summary, setSummary] = useState<PortfolioSummary | null>(null);
  const [attention, setAttention] = useState<Attention | null>(null);
  const latest = useLatestDecisions();
  const [card, setCard] = useState<ModelCard | null>(null);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [sim, setSim] = useState<SimStatus | null>(null);
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const reduced = useReducedMotionSafe();
  const demo = useDemoStatus();
  const simTickRef = useRef(0);

  useEffect(() => {
    let alive = true;
    setPhase("loading");
    Promise.allSettled([api.portfolioSummary(), api.attention(), api.auditFeed(FEED_SIZE * 2), api.modelCard(), api.simStatus()]).then(
      ([portfolio, needs, audit, model, status]) => {
        if (!alive) return;
        if (portfolio.status === "rejected") {
          setError(portfolio.reason instanceof Error ? portfolio.reason.message : "The overview did not load.");
          setPhase("error");
          return;
        }
        setSummary(portfolio.value);
        setAttention(needs.status === "fulfilled" ? needs.value : null);
        setCard(model.status === "fulfilled" ? model.value : null);
        setSim(status.status === "fulfilled" ? status.value : null);
        if (audit.status === "fulfilled") {
          setFeed(
            audit.value
              .filter((e) => (e.kind === "decision" || e.kind === "override") && e.decision)
              .slice(0, FEED_SIZE)
              .map((e) => ({
                key: e.ref,
                kind: e.kind as FeedItem["kind"],
                at: e.at,
                applicantId: e.applicant_id,
                reference: e.reference,
                decision: e.decision as Decision,
                probability: e.probability,
                source: e.source ?? null,
                actor: e.actor,
              })),
          );
        }
        setPhase("ready");
      },
    );
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  const push = useCallback((item: FeedItem) => {
    setFeed((current) => (current.some((f) => f.key === item.key) ? current : [item, ...current].slice(0, FEED_SIZE)));
  }, []);

  // Aggregates refresh after a live event, at most once a second and never while hidden.
  const [dirty, setDirty] = useState(0);
  const live = useLive<LiveData>("/api/stream/decisions", {
    events: ["decision", "override", "summary"],
    pollUrl: "/api/portfolio/summary",
    onEvent: ({ event, data }) => {
      if (event === "decision" && typeof data.score_id === "number" && data.decision) {
        push({
          key: `score-${data.score_id}`,
          kind: "decision",
          at: data.scored_at ?? new Date().toISOString(),
          applicantId: data.applicant_id ?? "",
          reference: data.reference ?? null,
          decision: data.decision,
          probability: data.probability ?? null,
          source: data.source ?? null,
          actor: null,
        });
      } else if (event === "override" && typeof data.event_id === "number" && data.decision) {
        push({
          key: `event-${data.event_id}`,
          kind: "override",
          at: data.created_at ?? new Date().toISOString(),
          applicantId: data.applicant_id ?? "",
          reference: null,
          decision: data.decision,
          probability: null,
          source: null,
          actor: data.actor ?? null,
        });
      } else if (event === "summary" && typeof data.simulation_running === "boolean") {
        const running = data.simulation_running;
        setSim((s) => (s && s.running !== running ? { ...s, running } : s));
      }
      setDirty((n) => n + 1);
    },
  });

  const visible = useTabVisible();
  const last = useRef(0);
  useEffect(() => {
    if (dirty === 0 || phase !== "ready" || !visible || (demo.fixtures && simTickRef.current > 0)) return;
    let alive = true;
    const timer = setTimeout(() => {
      last.current = Date.now();
      Promise.allSettled([api.portfolioSummary(), api.attention()]).then(([portfolio, needs]) => {
        if (!alive || (demo.fixtures && simTickRef.current > 0)) return;
        if (portfolio.status === "fulfilled") setSummary(portfolio.value);
        if (needs.status === "fulfilled") setAttention(needs.value);
      });
    }, Math.max(0, 1000 - (Date.now() - last.current)));
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, visible, demo.fixtures]);

  useEffect(() => {
    if (!demo.fixtures || !sim?.running || !visible) return;
    let alive = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    void api.applicants(50).then((rows) => {
      if (!alive || !rows.length) return;
      const scored = rows.filter((r) => r.latest);
      if (!scored.length) return;
      const emitOne = () => {
        simTickRef.current += 1;
        const k = simTickRef.current;
        const pick = scored[(k - 1) % scored.length];
        const latest = pick.latest!;
        const at = new Date().toISOString();
        push({
          key: `sim-demo-${k}`,
          kind: "decision",
          at,
          applicantId: pick.applicant_id,
          reference: `SIM-7-${k}`,
          decision: latest.decision,
          probability: latest.probability,
          source: "simulation",
          actor: null,
        });
        setSim((prev) =>
          prev ? { ...prev, enabled: true, running: true, seed: 7, interval_s: 1.5, emitted: k } : prev,
        );
        setSummary((prev) => {
          if (!prev) return prev;
          const total = prev.total_scores + 1;
          const approvedBefore = Math.round((prev.approval_rate ?? 0) * prev.total_scores);
          const approvedNow = approvedBefore + (latest.decision === "APPROVE" ? 1 : 0);
          return {
            ...prev,
            total_scores: total,
            simulation_scores: (prev.simulation_scores ?? 0) + 1,
            pending_refers: prev.pending_refers + (latest.decision === "REFER" ? 1 : 0),
            approval_rate: approvedNow / total,
            bands: prev.bands.map((b) =>
              latest.probability >= b.lo && (latest.probability < b.hi || (b.hi >= 1 && latest.probability <= 1))
                ? { ...b, count: b.count + 1 }
                : b,
            ),
          };
        });
      };
      emitOne();
      timer = setInterval(emitOne, 1500);
    }).catch(() => undefined);
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [demo.fixtures, sim?.running, visible, push]);

  async function toggleSim(on: boolean) {
    if (demo.fixtures) {
      setSimError("");
      setSim((prev) => ({
        enabled: true,
        running: on,
        seed: 7,
        interval_s: 1.5,
        emitted: prev?.emitted ?? 0,
        started_at: on ? new Date().toISOString() : null,
        max_events: null,
      }));
      return;
    }
    // Not disabled while busy (that would drop keyboard focus); a second toggle just waits.
    if (simBusy) return;
    setSimBusy(true);
    setSimError("");
    try {
      setSim(on ? await api.simStart() : await api.simStop());
    } catch (cause) {
      // A 403 has two causes: LIVE_SIM is off, or the deployment is a read-only demo. The
      // server's own message says which; only fall back to the LIVE_SIM hint without one.
      setSimError(
        cause instanceof ApiError && cause.status === 403
          ? /read-only/i.test(cause.message)
            ? "This demo is read-only, so the simulator cannot write decisions. Set READ_ONLY=0 on the server to allow it."
            : "The simulator is off on this server (start the API with LIVE_SIM=1)."
          : cause instanceof Error
            ? cause.message
            : "The simulator did not answer.",
      );
    } finally {
      setSimBusy(false);
    }
  }

  const metrics = card?.test_metrics.point;
  return (
    <div className="cs-page cs-overview">
      <header className="cs-page__head cs-banner">
        <div>
          <p className="cs-eyebrow">Officer · Workspace</p>
          <h1>Overview</h1>
          <p className="cs-lede">Decisions as they happen, what is waiting too long and how the served model is holding up.</p>
        </div>
        <div className="cs-overview__controls">
          <LiveBadge status={live.status} />
          <div className="cs-overview__sim" data-running={sim?.running ? "true" : "false"}>
            <Switch
              label="Simulation"
              description={
                sim?.running
                  ? `Simulate traffic · ${sim.emitted} synthetic decision${sim.emitted === 1 ? "" : "s"} written`
                  : "Simulate traffic: seeded synthetic applicants through the real scoring path"
              }
              checked={!!sim?.running}
              disabled={demo.fixtures ? false : !sim?.enabled}
              onChange={(on) => void toggleSim(on)}
            />
            {demo.fixtures && !sim?.running ? (
              <p className="cs-caption" role="note">
                Demo simulation: replays seeded synthetic decisions locally.
              </p>
            ) : !demo.fixtures && sim && !sim.enabled ? (
              <p className="cs-caption" role="note">
                Off on this server: start the API with LIVE_SIM=1 to use it.
              </p>
            ) : null}
            {simError ? (
              <p className="cs-case__error" role="alert">
                {simError}
              </p>
            ) : null}
          </div>
        </div>
      </header>

      {phase === "error" ? (
        <EmptyState
          icon={<AlertTriangle aria-hidden="true" focusable="false" />}
          title="The overview did not load"
          description={error}
          action={
            <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
              Try again
            </Button>
          }
        />
      ) : (
        <Stagger className="cs-overview__grid" count={11}>
          <Stagger.Item as="section" className="cs-overview__kpis" aria-label="Key figures">
            {[
              {
                label: "Pending refers",
                value: summary ? <NumberTicker value={summary.pending_refers} /> : null,
                hint: "latest decision is REFER",
              },
              {
                label: "Refers older than 24 h",
                value: attention ? <NumberTicker value={attention.aged_refers} /> : null,
                hint: attention ? `of ${attention.pending_refers} still waiting` : "—",
              },
              {
                label: "Approval rate",
                value:
                  summary && summary.approval_rate != null ? <NumberTicker value={summary.approval_rate} format={(v) => pct(v)} /> : summary ? "—" : null,
                hint: summary ? `of ${summary.total_applicants} applicants` : "—",
              },
              {
                label: "Decisions written",
                value: summary ? <NumberTicker value={summary.total_scores} /> : null,
                hint: summary ? `${summary.simulation_scores} from the simulation` : "—",
              },
            ].map((kpi) => (
              <div className="cs-kpi" key={kpi.label} data-kpi={kpi.label}>
                <p className="cs-kpi__label">{kpi.label}</p>
                <p className="cs-kpi__value">{kpi.value ?? <Skeleton width={72} height={28} />}</p>
                <div className="cs-kpi__foot">
                  <span className="cs-kpi__hint">{kpi.hint}</span>
                </div>
              </div>
            ))}
          </Stagger.Item>

          <Stagger.Item as="section" className="cs-card cs-overview__mix" aria-labelledby="ov-mix">
            <DecisionMix rows={latest} />
          </Stagger.Item>

          <Stagger.Item as="section" className="cs-card cs-overview__queue" aria-labelledby="ov-queue">
            <QueuePreview rows={latest} attention={attention} />
          </Stagger.Item>

          <Stagger.Item as="section" className="cs-card cs-overview__ledger" aria-labelledby="ov-ledger">
            <LedgerTile />
          </Stagger.Item>

          <Stagger.Item as="section" className="cs-card cs-overview__feed" aria-labelledby="ov-feed">
            <div className="cs-tile__head">
              <h2 className="cs-tile__title" id="ov-feed">
                Live decisions
              </h2>
              <span className="cs-caption">newest first · last {FEED_SIZE}</span>
            </div>
            {phase === "loading" ? (
              <div role="status" aria-label="Loading the feed" className="cs-overview__skeleton">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} height={36} />
                ))}
              </div>
            ) : feed.length === 0 ? (
              <EmptyState
                icon={<Inbox aria-hidden="true" focusable="false" />}
                title="No decisions yet"
                description="Decisions appear here the moment they are written. Turn on the simulation to see traffic."
              />
            ) : (
              <LayoutGroup>
                <ol className="cs-feed" aria-label="Decision feed" aria-live="polite" aria-relevant="additions">
                  <AnimatePresence initial={false}>
                    {feed.map((item) => (
                      <m.li
                        key={item.key}
                        layout={reduced ? false : "position"}
                        className={`cs-feed__row cs-feed__row--${item.kind}`}
                        data-key={item.key}
                        variants={presets.fadeRise}
                        initial={reduced ? false : "hidden"}
                        animate="shown"
                        exit={{ opacity: 0 }}
                        transition={presets.sharedLayout}
                      >
                        <time className="cs-feed__time" dateTime={item.at}>
                          {clock(item.at)}
                        </time>
                        <Link className="cs-feed__ref" to={`/officer/queue?case=${item.applicantId}`}>
                          {caseLabel(item.reference, item.applicantId)}
                        </Link>
                        <span className="cs-feed__what">
                          {item.kind === "override" ? `Override${item.actor ? ` by ${item.actor}` : ""}` : `P ${pct(item.probability)}`}
                        </span>
                        {item.source === "simulation" ? <span className="cs-feed__sim">simulation</span> : null}
                        <Badge status={TONE[item.decision]} />
                      </m.li>
                    ))}
                  </AnimatePresence>
                </ol>
              </LayoutGroup>
            )}
          </Stagger.Item>

          <Stagger.Item as="section" className="cs-card cs-overview__hist" aria-labelledby="ov-hist">
            <div className="cs-tile__head">
              <h2 className="cs-tile__title" id="ov-hist">
                Score bands
              </h2>
            </div>
            {summary && summary.total_scores > 0 ? (
              <LiveHistogram summary={summary} />
            ) : summary ? (
              <p className="cs-caption">No scored decisions yet: the bands fill in as cases are scored.</p>
            ) : (
              <Skeleton height={180} />
            )}
          </Stagger.Item>

          <Stagger.Item as="section" className="cs-card cs-overview__ageing" aria-labelledby="ov-ageing">
            <div className="cs-tile__head">
              <h2 className="cs-tile__title" id="ov-ageing">
                Ageing refers
              </h2>
              {attention ? (
                <span className={`cs-overview__overdue ${attention.aged_refers ? "cs-overview__overdue--on" : ""}`.trim()}>
                  {attention.aged_refers} older than {attention.older_than_hours} h
                </span>
              ) : null}
            </div>
            {attention ? (
              <AgeingChart attention={attention} />
            ) : phase === "loading" ? (
              <Skeleton height={140} />
            ) : (
              <p className="cs-caption">Ageing is unavailable from this server.</p>
            )}
          </Stagger.Item>

          <Stagger.Item as="section" className="cs-card cs-overview__attention" aria-labelledby="ov-attention">
            <div className="cs-tile__head">
              <h2 className="cs-tile__title" id="ov-attention">
                Needs attention
              </h2>
              <Link className="cs-caption" to="/officer/queue">
                Open the queue
              </Link>
            </div>
            {attention ? (
              <NeedsAttention items={attention.items} />
            ) : phase === "loading" ? (
              <Skeleton height={140} />
            ) : (
              <p className="cs-caption">The attention list is unavailable from this server.</p>
            )}
          </Stagger.Item>

          <Stagger.Item as="section" className="cs-card cs-overview__health" aria-labelledby="ov-health">
            <div className="cs-tile__head">
              <h2 className="cs-tile__title" id="ov-health">
                Model health
              </h2>
              {summary ? (
                <Badge status={summary.drift ? "refer" : "approve"}>{summary.drift ? "Drift" : "Stable"}</Badge>
              ) : null}
            </div>
            {summary ? (
              <dl className="cs-modelhealth">
                <div>
                  <dt>Served model</dt>
                  <dd className="cs-modelhealth__mono">{summary.model_version ?? "—"}</dd>
                </div>
                <div>
                  <dt>Versions in the log</dt>
                  <dd>
                    {summary.model_versions}
                    {summary.drift ? " · decisions came from more than one model" : " · one model behind every decision"}
                  </dd>
                </div>
                <div>
                  <dt>Policy lines</dt>
                  <dd>
                    approve {pct(summary.thresholds.approve)} · refer {pct(summary.thresholds.refer)}
                  </dd>
                </div>
                {metrics ? (
                  <div>
                    <dt>Held-out test</dt>
                    <dd>
                      AUC {metrics.auc?.toFixed(3) ?? "—"} · ECE {metrics.ece?.toFixed(3) ?? "—"}
                    </dd>
                  </div>
                ) : null}
              </dl>
            ) : (
              <Skeleton height={120} />
            )}
          </Stagger.Item>
        </Stagger>
      )}
    </div>
  );
}
