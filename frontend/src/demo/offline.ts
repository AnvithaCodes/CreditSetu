/* ------------------------------------------------------------------------------------------
 * Resilient demo. The app asks /api/health once at start:
 *   - answered: online (and the demo / read-only flags are recorded for the mode banner);
 *   - slow (no answer after WAKE_AFTER_MS): "Waking the server" while it keeps asking, for up to
 *     WAKE_LIMIT_MS (a free Render instance takes about a minute to wake); the visitor can retry
 *     at once or switch to demo data;
 *   - no API at all (404, or a static host answering with its HTML page), offline, still asleep
 *     after a minute, or ?offline=1: /api/* is answered from fixtures recorded from the seeded
 *     demo (scripts/record_demo_fixtures.py -> public/demo/fixtures.json) and the app shows a
 *     "Demo data" badge. Nothing is invented: a request with no recording gets a 503.
 * ---------------------------------------------------------------------------------------- */

import { apiCredentials, apiUrl } from "../lib/apiUrl";
export interface FixtureDoc {
  recorded_at: string;
  model_version: string;
  seed: string;
  note: string;
  whatif_move: { feature: string; fraction: number };
  responses: Record<string, unknown>;
}

export interface DemoStatus {
  /** "checking" until the first answer; "waking" while a slow server is given time to start. */
  api: "checking" | "waking" | "online" | "offline";
  /** Fixtures in use (bundled demo data). */
  fixtures: boolean;
  demoMode: boolean;
  readOnly: boolean;
  recordedAt: string | null;
  /** When the app started waiting for a slow server (epoch ms); stays set once it happened. */
  wakingSince: number | null;
}

/** Show the waking screen when /api/health has not answered by then. */
export const WAKE_AFTER_MS = 2_500;
/** Then fall back to the bundled demo data. */
export const WAKE_LIMIT_MS = 60_000;
const ATTEMPT_TIMEOUT_MS = 20_000;
const RETRY_GAP_MS = 3_000;

let status: DemoStatus = {
  api: "checking", fixtures: false, demoMode: false, readOnly: false, recordedAt: null, wakingSince: null,
};
const listeners = new Set<() => void>();

export function getDemoStatus(): DemoStatus {
  return status;
}

export function subscribeDemoStatus(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setStatus(patch: Partial<DemoStatus>) {
  status = { ...status, ...patch };
  for (const fn of listeners) fn();
}

/* The waking screen's two buttons interrupt whatever the probe is waiting on. */
type WakeAction = "retry-now" | "demo";
let onAction: ((action: WakeAction) => void) | null = null;

function nextAction(): Promise<WakeAction> {
  return new Promise((resolve) => {
    onAction = resolve;
  });
}

/** "Try again now": ask the server again at once. */
export function retryNow(): void {
  onAction?.("retry-now");
}

/** "Use demo data now": stop waiting and switch to the bundled demo data. */
export function switchToDemoData(): void {
  onAction?.("demo");
}

type Outcome = "online" | "no-api" | "retry";

async function askHealth(controller: AbortController, timeoutMs: number): Promise<Outcome> {
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl("/api/health"), {
      signal: controller.signal,
      cache: "no-store",
      credentials: apiCredentials(),
    });
    if (res.status === 404) return "no-api";
    if (!res.ok) return "retry"; // 502/503 while a platform proxy waits for the instance
    let body: { status?: string; demo?: { mode?: boolean; read_only?: boolean } };
    try {
      body = await res.json();
    } catch {
      return "no-api"; // a static host answered with its own page: there is no API behind it
    }
    if (typeof body?.status !== "string") return "no-api";
    setStatus({ api: "online", demoMode: !!body.demo?.mode, readOnly: !!body.demo?.read_only });
    return "online";
  } catch {
    return "retry"; // timed out, refused or aborted
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms: number): Promise<"slept"> {
  return new Promise((resolve) => setTimeout(() => resolve("slept"), ms));
}

async function useFixtures(): Promise<DemoStatus> {
  try {
    const res = await fetch("/demo/fixtures.json");
    if (!res.ok) throw new Error(String(res.status));
    const doc = (await res.json()) as FixtureDoc;
    const { installFixtures } = await import("./offlineFixtures");
    installFixtures(doc);
    setStatus({ fixtures: true, api: "offline", recordedAt: doc.recorded_at, readOnly: true });
  } catch {
    setStatus({ api: "offline" });
  }
  return status;
}

let probing: Promise<DemoStatus> | null = null;

/** Run the start-up check once (see the top of this file). Resolves with the final status. */
export function probeApi(): Promise<DemoStatus> {
  if (probing) return probing;
  probing = (async () => {
    const forced = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("offline") === "1";
    // Under automation the fallback is off (tests stub only the endpoints they use, so a
    // missing /api/health must not swap their stubs for fixtures), unless a test opts in.
    let optedIn = false;
    try {
      optedIn = localStorage.getItem("creditsetu-offline") === "auto";
    } catch {
      optedIn = false;
    }
    if (!forced && typeof navigator !== "undefined" && navigator.webdriver && !optedIn) {
      setStatus({ api: "online" });
      return status;
    }
    if (forced) return useFixtures();

    const started = Date.now();
    const wakeTimer = setTimeout(() => {
      if (status.api === "checking") setStatus({ api: "waking", wakingSince: Date.now() });
    }, WAKE_AFTER_MS);
    try {
      for (;;) {
        const remaining = WAKE_LIMIT_MS - (Date.now() - started);
        if (remaining <= 0) break;
        const action = nextAction();
        const controller = new AbortController();
        const first = await Promise.race([askHealth(controller, Math.min(ATTEMPT_TIMEOUT_MS, remaining)), action]);
        if (first === "online") return status;
        if (first === "no-api" || first === "demo") {
          controller.abort();
          break;
        }
        if (first === "retry-now") {
          controller.abort(); // the visitor pressed "Try again now": ask again at once
          continue;
        }
        // "retry": the server is not answering yet. Give up at once when the device is offline.
        if (typeof navigator !== "undefined" && navigator.onLine === false) break;
        const gap = await Promise.race([sleep(Math.min(RETRY_GAP_MS, Math.max(0, WAKE_LIMIT_MS - (Date.now() - started)))), action]);
        if (gap === "demo") break;
      }
    } finally {
      clearTimeout(wakeTimer);
      onAction = null;
    }
    return useFixtures();
  })();
  return probing;
}
