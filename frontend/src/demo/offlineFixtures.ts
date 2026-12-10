/* The offline demo's fixture lookup and fetch stand-in. Its own chunk: offline.ts loads it only
 * when /api/health does not answer (or ?offline=1). */
import type { FixtureDoc } from "./offline";

/** Same canonical body as the recorder: sorted keys, numbers rounded to 6 decimals. */
export function canonical(body: Record<string, unknown>): string {
  const out: Record<string, number> = {};
  for (const k of Object.keys(body).sort()) out[k] = Number(Number(body[k]).toFixed(6));
  return JSON.stringify(out);
}

/** "METHOD /path?sorted=query" (query parameters sorted by name, then value). Date values
 *  (as_of=YYYY-MM-DD, today's date on the page) are left out, as the recorder does. */
export function fixtureKey(method: string, url: string): string {
  const u = new URL(url, "http://local");
  const pairs = [...u.searchParams.entries()].filter(([, v]) => !/^\d{4}-\d{2}-\d{2}$/.test(v)).sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1));
  const query = new URLSearchParams(pairs).toString();
  return `${method.toUpperCase()} ${u.pathname}${query ? `?${query}` : ""}`;
}

/** The recorded answer for a request, or null. A what-if falls back to the applicant's own.
 *  The signed-in demo account's own answer ("KEY#<persona>": the Platform pages differ per
 *  account) comes first, then the shared one. */
export function lookup(doc: FixtureDoc, method: string, url: string, body?: string | null, persona?: string | null): unknown | null {
  const k = fixtureKey(method, url);
  if (persona && `${k}#${persona}` in doc.responses) return doc.responses[`${k}#${persona}`];
  if (method.toUpperCase() === "POST" && k === "POST /api/whatif") {
    try {
      const exact = doc.responses[`${k}#${canonical(JSON.parse(body ?? "{}"))}`];
      if (exact !== undefined) return exact;
    } catch {
      /* fall through to the default */
    }
    return doc.responses[k] ?? null;
  }
  if (method.toUpperCase() === "POST" && k === "POST /api/platform/observatory/explore") {
    const base = doc.responses[k] as Record<string, unknown> | undefined;
    if (!base) return null;
    try {
      const req = JSON.parse(body ?? "{}") as { name?: string };
      return req.name ? { ...base, name: req.name } : base;
    } catch {
      return base;
    }
  }
  if (method.toUpperCase() === "GET" && k.startsWith("GET /api/platform/schemes?")) {
    const base = doc.responses["GET /api/platform/schemes?amount=50000&repaid_tarun=false"] as
      | Array<{ id: string; name: string; floor: number; ceiling: number; prior: boolean; source: string }>
      | undefined;
    if (!base) return null;
    const u = new URL(url, "http://local");
    const amount = Number(u.searchParams.get("amount") ?? "50000");
    const repaidTarun = u.searchParams.get("repaid_tarun") === "true";
    return base.map((s) => ({
      ...s,
      matches: (s.floor === 0 ? amount > 0 && amount <= s.ceiling : amount > s.floor && amount <= s.ceiling) && (!s.prior || repaidTarun),
    }));
  }
  return k in doc.responses ? doc.responses[k] : null;
}

let installed = false;

/** Answer /api/* from the fixtures from now on (idempotent). offline.ts updates the status. */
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
    if (path.startsWith("/api/auth/")) return offlineAuth(doc, path, body, init?.headers);
    if (method.toUpperCase() === "POST" && path === "/api/platform/legal/chat/ask") {
      const { answerLegalQuestion } = await import("./offlineLegal");
      return json(await answerLegalQuestion(doc, body), 200);
    }
    const answer = lookup(doc, method, url, body, offlinePersona());
    if (method.toUpperCase() === "GET" && path === "/api/platform/legal/chat/compare" && answer === null) {
      return json({ detail: "The earlier edition must precede the later edition." }, 422);
    }
    if (method.toUpperCase() !== "GET" && method.toUpperCase() !== "POST") {
      return json({ detail: "Demo data (the server is not reachable): changes are not saved." }, 503);
    }
    if (method.toUpperCase() === "POST" && answer === null) {
      return json({ detail: "Demo data (the server is not reachable): changes are not saved." }, 503);
    }
    return answer === null ? json({ detail: "Not in the offline demo data." }, 503) : json(answer, 200);
  };
  // No live stream offline: useLive falls back to polling, which the fixtures answer.
  (window as unknown as { EventSource?: unknown }).EventSource = undefined;
  // Nor a live socket (the review workflow): an API socket stays quietly unopened -- no close
  // event, so nothing retries -- and the page keeps its recorded snapshot.
  const RealWebSocket = window.WebSocket;
  if (RealWebSocket) {
    window.WebSocket = function OfflineWebSocket(url: string | URL, protocols?: string | string[]) {
      if (new URL(String(url), window.location.href).pathname.startsWith("/api/")) return new OfflineSocket() as unknown as WebSocket;
      return new RealWebSocket(url, protocols);
    } as unknown as typeof WebSocket;
  }
}

/** A WebSocket that never connects (offline demo). */
class OfflineSocket extends EventTarget {
  readonly readyState = 0;
  readonly protocol = "";
  onopen: unknown = null;
  onmessage: unknown = null;
  onclose: unknown = null;
  onerror: unknown = null;
  send(): void {}
  close(): void {}
}

/* Offline sessions: only "Try demo" works -- Asha, Rohan, Dr. Meera and the governance accounts
 * that were recorded (the demo users' /auth/me answers, "GET /api/auth/me#<persona>", where a
 * governance account's persona is its employee ID). The persona lives in sessionStorage for this
 * tab. Real sign-in and registration need the server, and say so. */
const OFFLINE_PERSONA = "creditsetu-offline-persona";

function offlinePersona(): string | null {
  try {
    return sessionStorage.getItem(OFFLINE_PERSONA);
  } catch {
    return null;
  }
}

function bearerOfflinePersona(headers?: HeadersInit): string | null {
  if (!headers) return null;
  const auth = new Headers(headers).get("Authorization");
  const match = auth?.match(/^Bearer\s+offline:(.+)$/i);
  return match?.[1] ?? null;
}

function offlineAuth(doc: FixtureDoc, path: string, body: string | null, headers?: HeadersInit): Response {
  const me = (persona: string | null) => (persona ? (doc.responses[`GET /api/auth/me#${persona}`] ?? null) : null);
  const signedOut = json({ detail: "Sign in to continue" }, 401);
  switch (path) {
    case "/api/auth/otp/status":
      return json({ available: false, channel: "console", read_only: true }, 200);
    case "/api/auth/me":
    case "/api/auth/refresh": {
      const persona = offlinePersona() ?? bearerOfflinePersona(headers);
      const account = me(persona);
      return account ? json(account, 200) : signedOut;
    }
    case "/api/auth/demo-login":
    case "/api/auth/demo-staff": {
      let persona: string | null = null;
      try {
        const asked = JSON.parse(body ?? "{}") as { persona?: string; employee_id?: string };
        persona = (path === "/api/auth/demo-staff" ? asked.employee_id : asked.persona) ?? null;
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
    case "/api/auth/token": {
      // The app's token mode, offline: "Try demo" (grant_type demo) and refreshing that
      // offline session work; the tokens are placeholders no server would accept.
      let grant: { grant_type?: string; persona?: string; employee_id?: string; refresh_token?: string } = {};
      try {
        grant = JSON.parse(body ?? "{}");
      } catch {
        grant = {};
      }
      let persona: string | null = null;
      if (grant.grant_type === "demo") persona = grant.persona ?? null;
      else if (grant.grant_type === "demo_staff") persona = grant.employee_id ?? null;
      else if (grant.grant_type === "refresh_token" && grant.refresh_token?.startsWith("offline:"))
        persona = grant.refresh_token.slice("offline:".length);
      else return json({ detail: "Demo data (the server is not reachable): sign-in needs the server. Use Try demo." }, 503);
      const account = me(persona);
      if (!account || !persona) {
        return grant.grant_type === "refresh_token"
          ? json({ detail: "Sign in to continue" }, 401)
          : json({ detail: "Not in the offline demo data." }, 404);
      }
      try {
        sessionStorage.setItem(OFFLINE_PERSONA, persona);
      } catch {
        /* storage blocked */
      }
      return json({ access_token: `offline:${persona}`, refresh_token: `offline:${persona}`, token_type: "bearer",
                    expires_in: 900, refresh_expires_in: 604800, user: account }, 200);
    }
    case "/api/auth/token/revoke":
    case "/api/auth/logout":
      try {
        sessionStorage.removeItem(OFFLINE_PERSONA);
      } catch {
        /* ignore */
      }
      return new Response(null, { status: 204 });
    default:
      return json({ detail: "Demo data (the server is not reachable): sign-in needs the server. Use Try demo." }, 503);
  }
}

function json(value: unknown, status: number): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}
