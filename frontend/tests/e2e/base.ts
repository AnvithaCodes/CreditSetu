import { test as base, expect, type Page, type Request, type Route } from "@playwright/test";
import { DOC } from "./fixture-api";
import { lookup } from "../../src/demo/offlineFixtures";

/**
 * The Playwright `test` every stubbed spec uses. The app's session is an httpOnly cookie
 * pair checked by GET /api/auth/me; the stubbed specs keep describing "who is signed in" the
 * way they always have -- `localStorage["creditsetu-session"] = {name, role}` in an init
 * script -- and this fixture answers /api/auth/* from that value, read from the page when
 * the request arrives:
 *
 *   GET  /api/auth/me, POST /api/auth/refresh  -> the persona as an account, or 401
 *   POST /api/auth/demo-login {persona}        -> writes that demo user, returns it
 *   POST /api/auth/logout                      -> removes it, 204
 *   GET  /api/auth/otp/status                  -> codes can be sent (email)
 *   other /api/auth/* (login, register, otp)   -> 503 unless a spec routes it itself
 *
 * Spec routes are registered after this one and win; a spec's catch-all (e.g. /\/api\//)
 * is wrapped so /api/auth/* falls through to here unless the spec matched /api/auth itself.
 * The integration project (integration.spec.ts) uses the real API and @playwright/test.
 */

export const SESSION_KEY = "creditsetu-session";

/** A ULID-shaped public id for stub data (26 Crockford characters; the app accepts no
 *  sequential integers in URLs). e2eId(9) === "01E2E000000000000000000009". */
export function e2eId(n: number): string {
  return `01E2E${String(n).padStart(21, "0")}`;
}

const DEMO = {
  "Asha Verma": { persona: "asha", role: "applicant" },
  "Rohan Iyer": { persona: "rohan", role: "officer" },
  "Dr. Meera Nair": { persona: "meera", role: "researcher" },
} as const;
const PERSONA_NAME = { asha: "Asha Verma", rohan: "Rohan Iyer", meera: "Dr. Meera Nair" } as const;

interface StoredSession {
  name: string;
  role: "applicant" | "officer" | "researcher";
  /** Stub only: an applicant without an application (new account). */
  application?: boolean;
}

export function accountFor(s: StoredSession) {
  const demo = DEMO[s.name as keyof typeof DEMO];
  const persona = demo && demo.role === s.role ? demo.persona : null;
  const n = s.role === "applicant" ? 1 : s.role === "officer" ? 2 : 3;
  return {
    id: e2eId(1000 + n),
    role: s.role,
    display_name: s.name,
    org_id: e2eId(1),
    language: null,
    mobile: s.role === "applicant" ? "••••••0001" : null,
    employee_id: s.role === "officer" ? "RM-114" : s.role === "researcher" ? "RS-201" : null,
    application_id: s.role === "applicant" && s.application !== false ? e2eId(9) : null,
    demo: persona,
  };
}

async function inPage<T>(req: Request, fn: (arg: string) => T, arg: string): Promise<T | null> {
  try {
    const frame = req.frame();
    return (await frame.evaluate(fn, arg)) as T;
  } catch {
    return null; // navigating: answer as signed out
  }
}

async function storedSession(req: Request): Promise<StoredSession | null> {
  try {
    const raw = await inPage(req, (key) => localStorage.getItem(key), SESSION_KEY);
    const s = raw ? (JSON.parse(raw) as StoredSession) : null;
    return s && ["applicant", "officer", "researcher"].includes(s.role) ? s : null;
  } catch {
    return null;
  }
}

async function authStub(route: Route) {
  const req = route.request();
  const path = new URL(req.url()).pathname;
  if (path === "/api/auth/me" || path === "/api/auth/refresh") {
    const s = await storedSession(req);
    return s ? route.fulfill({ json: accountFor(s) }) : route.fulfill({ status: 401, json: { detail: "Sign in to continue" } });
  }
  if (path === "/api/auth/demo-login") {
    const persona = (req.postDataJSON() as { persona?: keyof typeof PERSONA_NAME } | null)?.persona;
    if (!persona || !(persona in PERSONA_NAME)) return route.fulfill({ status: 422, json: { detail: "persona" } });
    const name = PERSONA_NAME[persona];
    const s: StoredSession = { name, role: DEMO[name].role };
    await inPage(req, (value) => localStorage.setItem("creditsetu-session", value), JSON.stringify(s));
    return route.fulfill({ json: accountFor(s) });
  }
  if (path === "/api/auth/otp/status") {
    // The sign-up and reset pages ask first whether this server can send codes. Unanswered,
    // the page showed a "server did not answer" toast, captured into the visual baselines.
    return route.fulfill({ json: { available: true, channel: "email", read_only: false } });
  }
  if (path === "/api/auth/logout") {
    await inPage(req, (key) => localStorage.removeItem(key), SESSION_KEY);
    return route.fulfill({ status: 204, body: "" });
  }
  return route.fulfill({ status: 503, json: { detail: "Not stubbed in this test" } });
}

// Serve background requests from the same recorded demo as the specialised fixtures.
// Keep the preview project isolated from both the development API and the integration DB.
async function recordedApi(route: Route) {
  const req = route.request();
  const url = new URL(req.url());
  if (req.method() === "GET") {
    if (url.pathname === "/api/health") {
      return route.fulfill({ json: { status:"healthy", model_loaded:true, model_version:DOC.model_version } });
    }
    if (url.pathname === "/api/platform/auth/me") {
      const session = await storedSession(req);
      return session
        ? route.fulfill({ json: { id:1, role:session.role, display_name:session.name } })
        : route.fulfill({ status:401, json: { detail:"Sign in to continue" } });
    }
    if (url.pathname === "/api/platform/enterprises") return route.fulfill({ json:[] });
    if (url.pathname === "/api/public/stream" || url.pathname === "/api/stream/decisions") {
      return route.fulfill({ contentType:"text/event-stream", body:"retry: 60000\n\n" });
    }
  }
  const answer = lookup(DOC, req.method(), url.pathname + url.search, req.postData());
  return answer === null
    ? route.fulfill({ status:404, json: { detail:"No recording for this test request" } })
    : route.fulfill({ json:answer });
}

const AUTH = /\/api\/auth\//;

function matchesAuthExplicitly(url: Parameters<Page["route"]>[0]): boolean {
  const text = url instanceof RegExp ? url.source : typeof url === "string" ? url : "";
  return text.includes("auth");
}

/** Install the auth stub and make later catch-all routes fall through for /api/auth/*. */
/** Idempotent: call it again after page.unrouteAll() (which removes the stub too). */
export async function installAuthStub(page: Page): Promise<void> {
  const holder = page as Page & { __csRoute?: Page["route"] };
  holder.__csRoute ??= page.route.bind(page);
  const route = holder.__csRoute;
  await route(/\/api\//, recordedApi);
  await route(AUTH, authStub);
  page.route = ((url: Parameters<Page["route"]>[0], handler: Parameters<Page["route"]>[1], options?: Parameters<Page["route"]>[2]) => {
    if (matchesAuthExplicitly(url)) return route(url, handler, options);
    return route(
      url,
      (r: Route, req: Request) => (AUTH.test(req.url()) ? r.fallback() : (handler as (r: Route, q: Request) => unknown)(r, req)),
      options,
    );
  }) as Page["route"];
}

export const test = base.extend({
  page: async ({ page }, use) => {
    await installAuthStub(page);
    await use(page);
  },
});

export { expect };
export type { Locator, Page, Route } from "@playwright/test";

/** The number behind an e2eId (stub lookups). */
export function e2eNum(id: string): number {
  return Number(id.slice(5));
}
