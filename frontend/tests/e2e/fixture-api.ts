import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Page, Route } from "@playwright/test";
import type { FixtureDoc } from "../../src/demo/offline";
import { lookup } from "../../src/demo/offlineFixtures";

/**
 * Answer /api/* from the fixtures recorded from the seeded demo (public/demo/fixtures.json:
 * scripts/record_demo_fixtures.py), so tests and visual baselines see the same real data.
 * `override` handles a request first (return true when it fulfilled it).
 */

const PUBLIC = ["public", "frontend/public"].map((p) => resolve(process.cwd(), p)).find((p) => existsSync(p));
if (!PUBLIC) throw new Error("public folder not found");
export const DOC = JSON.parse(readFileSync(resolve(PUBLIC, "demo/fixtures.json"), "utf8")) as FixtureDoc;

/** The moment the fixtures describe (a week after the seeded decisions). */
export const FIXED_NOW = new Date("2026-11-27T10:00:00Z");

export type Persona = "applicant" | "officer" | "researcher" | null;
export const PERSONA: Record<Exclude<Persona, null>, { name: string; role: string }> = {
  applicant: { name: "Asha Verma", role: "applicant" },
  officer: { name: "Rohan Iyer", role: "officer" },
  researcher: { name: "Dr. Meera Nair", role: "researcher" },
};

export function applicantId(reference: string): string {
  const list = DOC.responses["GET /api/applicants?limit=10000"] as Array<{ applicant_id: string; reference: string }>;
  const row = list.find((a) => a.reference === reference);
  if (!row) throw new Error(`no ${reference} in the fixtures`);
  return row.applicant_id;
}

export interface Seen {
  posts: Array<{ path: string; body: unknown }>;
}

export async function stubFromFixtures(
  page: Page,
  opts: {
    persona?: Persona;
    theme?: "day" | "night";
    override?: (route: Route, url: URL) => Promise<boolean> | boolean;
    stream?: string | null;
  } = {},
): Promise<Seen> {
  const seen: Seen = { posts: [] };
  await page.addInitScript(
    ({ session, theme }) => {
      if (session) localStorage.setItem("creditsetu-session", JSON.stringify(session));
      else localStorage.removeItem("creditsetu-session");
      if (theme) localStorage.setItem("creditsetu-theme", theme);
      else localStorage.removeItem("creditsetu-theme");
      localStorage.setItem("creditsetu-tour", "1");
      localStorage.removeItem("creditsetu-density");
    },
    { session: opts.persona ? PERSONA[opts.persona] : null, theme: opts.theme ?? null },
  );
  await page.route(/\/api\//, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (opts.override && (await opts.override(route, url))) return;
    if (url.pathname === "/api/stream/decisions") {
      return opts.stream
        ? route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream" }, body: `retry: 60000\n\n${opts.stream}` })
        : route.fulfill({ status: 503, body: "" });
    }
    if (url.pathname === "/api/health") {
      return route.fulfill({ json: { status: "healthy", model_loaded: true, model_version: DOC.model_version, demo: { mode: false, read_only: false, rate_limit_per_min: 0 } } });
    }
    if (req.method() === "POST" && url.pathname !== "/api/whatif") {
      seen.posts.push({ path: url.pathname, body: req.postDataJSON() });
      return route.fulfill({ status: 201, json: {} });
    }
    const answer = lookup(DOC, req.method(), url.pathname + url.search, req.postData());
    return answer === null ? route.fulfill({ status: 404, json: { detail: "not recorded" } }) : route.fulfill({ json: answer });
  });
  return seen;
}
