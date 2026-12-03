import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ClaimRow, type ClaimsSummary, type Constellation, type Decision, type LedgerStatus, type ModelCard, type PublicSummary, type SamplePassport } from "../api";
import { useLive, useTabVisible, type LiveStatus } from "../motion";
/** One live decision from the stream (the hero can react to it). */
export interface HeroPulse {
  id: number;
  decision: Decision;
}

/** The hero card is a sample: scored from a synthetic bundle sample, held by nobody. */
export const SAMPLE_HOLDER = "Specimen";

/** The fairness-audit claims (section "D / RQ5" of the registered claims). */
export const FAIRNESS_SECTION = "D / RQ5";

export type Loadable<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "error" };

export interface LandingData {
  constellation: Loadable<Constellation>;
  summary: Loadable<PublicSummary>;
  claims: Loadable<{ source: string; rows: ClaimRow[] }>;
  card: Loadable<ModelCard>;
  passport: Loadable<SamplePassport>;
  /** The hash chains' live status (the "Our impact" band). */
  ledger: Loadable<LedgerStatus>;
  /** Registered claims re-checked against the stored results (the "Our impact" band). */
  claimsSummary: Loadable<ClaimsSummary>;
  live: LiveStatus;
  /** Bumps once per live decision: drives the hero's bridge-arc pulse. */
  pulse: HeroPulse | null;
  retry: () => void;
}

const ready = <T,>(value: T | null | undefined): Loadable<T> => (value == null ? { state: "error" } : { state: "ready", value });

/**
 * Everything the public landing and the sign-in pages show, signed out, from ONE public call
 * (GET /api/public/landing: aggregate counts, the registered fairness claims, the model card,
 * the similarity map and a sample passport). The counts stay fresh from the public stream
 * (/api/public/stream: decisions without ids or probabilities), falling back to polling
 * /api/public/summary. Nothing here needs, or reveals, an account.
 */
export function useLandingData(): LandingData {
  const [data, setData] = useState<Omit<LandingData, "live" | "pulse" | "retry">>({
    constellation: { state: "loading" },
    summary: { state: "loading" },
    claims: { state: "loading" },
    card: { state: "loading" },
    passport: { state: "loading" },
    ledger: { state: "loading" },
    claimsSummary: { state: "loading" },
  });
  const [pulse, setPulse] = useState<HeroPulse | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    setData({ constellation: { state: "loading" }, summary: { state: "loading" }, claims: { state: "loading" }, card: { state: "loading" }, passport: { state: "loading" }, ledger: { state: "loading" }, claimsSummary: { state: "loading" } });
    api.publicLanding().then(
      (body) =>
        alive &&
        setData({
          constellation: ready(body.constellation),
          summary: ready(body.summary),
          claims: ready(body.claims),
          card: ready(body.card),
          passport: ready(body.sample_passport),
          ledger: ready(body.ledger),
          claimsSummary: ready(body.claims_summary),
        }),
      () =>
        alive &&
        setData({ constellation: { state: "error" }, summary: { state: "error" }, claims: { state: "error" }, card: { state: "error" }, passport: { state: "error" }, ledger: { state: "error" }, claimsSummary: { state: "error" } }),
    );
    return () => {
      alive = false;
    };
  }, [nonce]);

  const setSummary = (value: Loadable<PublicSummary>) => setData((d) => ({ ...d, summary: value }));

  // The stream says *that* something changed; the summary endpoint has the figures (median
  // time to decision is not on the stream). Refreshes are throttled to one per 2 s and wait
  // while the tab is hidden.
  const pending = useRef(false);
  const lastFetch = useRef(0);
  const visible = useTabVisible();
  const [refresh, setRefresh] = useState(0);
  const pulseId = useRef(0);

  const live = useLive<{ decision?: Decision; total_scores?: number }>("/api/public/stream", {
    events: ["decision", "summary"],
    pollUrl: "/api/public/summary",
    onEvent: (event) => {
      if (event.event === "decision" && event.data.decision) {
        pulseId.current += 1;
        setPulse({ id: pulseId.current, decision: event.data.decision });
      }
      if (event.event === "poll") {
        setSummary({ state: "ready", value: event.data as unknown as PublicSummary });
        return;
      }
      pending.current = true;
      setRefresh((k) => k + 1);
    },
  });

  useEffect(() => {
    if (!pending.current || !visible) return;
    const wait = Math.max(0, 2000 - (Date.now() - lastFetch.current));
    let alive = true;
    const timer = setTimeout(() => {
      pending.current = false;
      lastFetch.current = Date.now();
      api.publicSummary().then(
        (value) => alive && setSummary({ state: "ready", value }),
        () => undefined, // keep the last good figures; the live badge says what happened
      );
    }, wait);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [refresh, visible]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);
  return { ...data, live: live.status, pulse, retry };
}

/** "x / y fairness checks passing" from the registered claims, or null without any. */
export function fairnessChecks(rows: readonly ClaimRow[]): { passing: number; total: number } | null {
  const audit = rows.filter((row) => row.section === FAIRNESS_SECTION);
  if (!audit.length) return null;
  return { passing: audit.filter((row) => row.status === "PASS").length, total: audit.length };
}

/** Median time to decision in words: minutes under an hour, else hours to one decimal. */
export function formatDecisionTime(hours: number): string {
  if (!Number.isFinite(hours) || hours < 0) return "—";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  return `${hours.toFixed(1)} h`;
}
