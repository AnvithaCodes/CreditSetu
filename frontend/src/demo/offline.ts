/* ------------------------------------------------------------------------------------------
 * Resilient demo: when /api/health does not answer, /api/* is answered from fixtures recorded
 * from the seeded demo (scripts/record_demo_fixtures.py -> public/demo/fixtures.json) and the
 * app says "Offline demo data". Nothing is invented: a request with no recording gets a 503.
 * ---------------------------------------------------------------------------------------- */

import { apiUrl } from "../lib/apiUrl";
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

/** Same canonical body as the recorder: sorted keys, numbers rounded to 6 decimals. */
export function canonical(body: Record<string, unknown>): string {
  const out: Record<string, number> = {};
  for (const k of Object.keys(body).sort()) out[k] = Number(Number(body[k]).toFixed(6));
  return JSON.stringify(out);
}

/** "METHOD /path?sorted=query" (query parameters sorted by name, then value). */
export function fixtureKey(method: string, url: string): string {
  const u = new URL(url, "http://local");
  const pairs = [...u.searchParams.entries()].sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1));
  const query = new URLSearchParams(pairs).toString();
  return `${method.toUpperCase()} ${u.pathname}${query ? `?${query}` : ""}`;
}

/** The recorded answer for a request, or null. A what-if falls back to the applicant's own. */
export function lookup(doc: FixtureDoc, method: string, url: string, body?: string | null): unknown | null {
  const k = fixtureKey(method, url);
  if (method.toUpperCase() === "POST" && k === "POST /api/whatif") {
    try {
      const exact = doc.responses[`${k}#${canonical(JSON.parse(body ?? "{}"))}`];
      if (exact !== undefined) return exact;
    } catch {
      /* fall through to the default */
    }
    return doc.responses[k] ?? null;
  }
  return k in doc.responses ? doc.responses[k] : null;
}

let installed = false;

/** Answer /api/* from the fixtures from now on (idempotent). */
export function installFixtures(doc: FixtureDoc): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, window.location.origin).pathname;
    if (!path.startsWith("/api/")) return realFetch(input, init);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const body = typeof init?.body === "string" ? init.body : null;
    if (path.startsWith("/api/auth/")) return offlineAuth(doc, path, body);
    const answer = lookup(doc, method, url, body);
    if (method.toUpperCase() !== "GET" && method.toUpperCase() !== "POST") {
      return json({ detail: "Offline demo data: changes are not saved." }, 503);
    }
    if (method.toUpperCase() === "POST" && answer === null) {
      return json({ detail: "Offline demo data: changes are not saved." }, 503);
    }
    return answer === null ? json({ detail: "Not in the offline demo data." }, 503) : json(answer, 200);
  };
  // No live stream offline: useLive falls back to polling, which the fixtures answer.
  (window as unknown as { EventSource?: unknown }).EventSource = undefined;
  setStatus({ fixtures: true, api: "offline", recordedAt: doc.recorded_at, readOnly: true });
}

/* Offline sessions: only "Try demo" works (the recorded demo users' /auth/me answers,
 * "GET /api/auth/me#<persona>"); the persona lives in sessionStorage for this tab. Real
 * sign-in and registration need the server, and say so. */
const OFFLINE_PERSONA = "creditsetu-offline-persona";

function offlinePersona(): string | null {
  try {
    return sessionStorage.getItem(OFFLINE_PERSONA);
  } catch {
    return null;
  }
}

function offlineAuth(doc: FixtureDoc, path: string, body: string | null): Response {
  const me = (persona: string | null) => (persona ? (doc.responses[`GET /api/auth/me#${persona}`] ?? null) : null);
  const signedOut = json({ detail: "Sign in to continue" }, 401);
  switch (path) {
    case "/api/auth/me":
    case "/api/auth/refresh": {
      const account = me(offlinePersona());
      return account ? json(account, 200) : signedOut;
    }
    case "/api/auth/demo-login": {
      let persona: string | null = null;
      try {
        persona = (JSON.parse(body ?? "{}") as { persona?: string }).persona ?? null;
      } catch {
        persona = null;
      }
      const account = me(persona);
      if (!account || !persona) return json({ detail: "Not in the offline demo data." }, 404);
      try {
        sessionStorage.setItem(OFFLINE_PERSONA, persona);
      } catch {
        /* storage blocked: this answer still signs in for the page's lifetime */
      }
      return json(account, 200);
    }
    case "/api/auth/logout":
      try {
        sessionStorage.removeItem(OFFLINE_PERSONA);
      } catch {
        /* ignore */
      }
      return new Response(null, { status: 204 });
    default:
      return json({ detail: "Offline demo data: sign-in needs the server. Use Try demo." }, 503);
  }
}

function json(value: unknown, status: number): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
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
        const res = await fetch(apiUrl("/api/health"), {
          signal: controller.signal,
          credentials: "include",
        });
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
      installFixtures((await res.json()) as FixtureDoc);
    } catch {
      setStatus({ api: "offline" });
    }
    return status;
  })();
  return probing;
}
