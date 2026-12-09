/* ------------------------------------------------------------------------------------------
 * Resilient demo: when /api/health does not answer, /api/* is answered from fixtures recorded
 * from the seeded demo (scripts/record_demo_fixtures.py -> public/demo/fixtures.json) and the
 * app says "Offline demo data". Nothing is invented: a request with no recording gets a 503.
 * ---------------------------------------------------------------------------------------- */

export interface FixtureDoc {
  recorded_at: string;
  model_version: string;
  seed: string;
  note: string;
  whatif_move: { feature: string; fraction: number };
  responses: Record<string, unknown>;
}

export interface DemoStatus {
  /** "checking" until the first health probe answers. */
  api: "checking" | "online" | "offline";
  /** Fixtures in use (offline demo data). */
  fixtures: boolean;
  demoMode: boolean;
  readOnly: boolean;
  recordedAt: string | null;
}

let status: DemoStatus = { api: "checking", fixtures: false, demoMode: false, readOnly: false, recordedAt: null };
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

let probing: Promise<DemoStatus> | null = null;

/**
 * Probe /api/health once (6 s timeout: long enough for a busy server, short enough for a talk). Online: record demo / read-only flags. Offline (or
 * ?offline=1): load the fixtures and answer from them. Resolves with the new status.
 */
export function probeApi(timeoutMs = 6000): Promise<DemoStatus> {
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
    if (!forced) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const res = await fetch("/api/health", { signal: controller.signal });
        clearTimeout(timer);
        if (res.ok) {
          const body = (await res.json()) as { demo?: { mode?: boolean; read_only?: boolean } };
          setStatus({ api: "online", demoMode: !!body.demo?.mode, readOnly: !!body.demo?.read_only });
          return status;
        }
      } catch {
        /* offline */
      }
    }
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
  })();
  return probing;
}
