import AxeBuilder from "./axe";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route } from "./base";
import type { FixtureDoc } from "../../src/demo/offline";
import { lookup } from "../../src/demo/offlineFixtures";
import { DEMO_SCRIPT } from "../../src/demo/script";
import { nextFrames } from "./motion-helpers";

/**
 * Slice 20: the 90-second demo. API calls are answered from the fixtures recorded from the
 * seeded demo (public/demo/fixtures.json), the same file the offline mode uses.
 */

const PUBLIC = ["public", "frontend/public"].map((p) => resolve(process.cwd(), p)).find((p) => existsSync(p));
if (!PUBLIC) throw new Error("public folder not found");
const DOC = JSON.parse(readFileSync(resolve(PUBLIC, "demo/fixtures.json"), "utf8")) as FixtureDoc;

interface Seen {
  writes: string[];
  paths: string[];
  reads: string[];
  whatifs: Array<Record<string, number>>;
}

async function boot(page: Page, opts: { speed?: number; offline?: boolean; session?: Record<string, string> | null } = {}): Promise<Seen> {
  const seen: Seen = { writes: [], paths: [], reads: [], whatifs: [] };
  await page.addInitScript(
    ({ speed, session }) => {
      if (speed) localStorage.setItem("creditsetu-tour-speed", String(speed));
      if (session) localStorage.setItem("creditsetu-session", JSON.stringify(session));
      else localStorage.removeItem("creditsetu-session");
      localStorage.setItem("creditsetu-tour", "1");
      localStorage.setItem("creditsetu-offline", "auto"); // let the health probe decide (off by default under automation)
    },
    { speed: opts.speed ?? 0, session: opts.session ?? null },
  );
  await page.route(/\/api\//, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (opts.offline) return route.abort("connectionrefused");
    if (url.pathname === "/api/health") {
      return route.fulfill({ json: { status: "healthy", model_loaded: true, model_version: DOC.model_version, demo: { mode: true, read_only: true, rate_limit_per_min: 120 } } });
    }
    if (url.pathname === "/api/stream/decisions") return route.fulfill({ status: 503, body: "" });
    if (req.method() !== "GET" && url.pathname !== "/api/whatif") {
      seen.writes.push(`${req.method()} ${url.pathname}`);
      return route.fulfill({ status: 403, json: { detail: "read-only demo" } });
    }
    if (url.pathname === "/api/whatif") seen.whatifs.push(JSON.parse(req.postData() ?? "{}"));
    seen.reads.push(url.pathname);
    const answer = lookup(DOC, req.method(), url.pathname + url.search, req.postData());
    return answer === null ? route.fulfill({ status: 404, json: { detail: "not recorded" } }) : route.fulfill({ json: answer });
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) seen.paths.push(new URL(frame.url()).pathname);
  });
  return seen;
}

const tour = (page: Page) => page.locator(".cs-demotour");

test("the landing starts the demo: spotlight, captions, notes (N), pause, skip, restart, exit", async ({ page }) => {
  // Tour time runs at 1/20: the landing's spotlight moves on at 4 s of tour time, 80 s here,
  // past this test's budget, so the spotlight check cannot race it. (At full speed a slow
  // start left the poll looking at the hero while the hole had moved to the showcase.)
  // The page clock is under test control for the "pause holds" check.
  await page.clock.install();
  await boot(page, { speed: 0.05 });
  await page.goto("/");
  await page.getByRole("button", { name: "Run the 90-second demo" }).first().click();

  await expect(tour(page)).toHaveAttribute("data-step", "landing");
  await expect(tour(page)).toHaveAttribute("data-ready", "true");
  await expect(page.locator(".cs-demotour__caption")).toHaveText(DEMO_SCRIPT[0].caption);
  await expect(page.locator(".cs-demotour__step")).toHaveText("1 / 8 · The promise");

  // The spotlight sits on the hero copy.
  const hole = page.locator(".cs-demotour__hole");
  await expect(hole).toBeVisible();
  await expect
    .poll(async () => {
      const h = (await hole.boundingBox())!;
      const t = (await page.locator(".cs-landing__hero-copy").boundingBox())!;
      return Math.abs(h.x + 10 - t.x) < 2 && Math.abs(h.y + 10 - t.y) < 2;
    })
    .toBe(true);

  // N shows the speaker notes; Space pauses the clock.
  await page.keyboard.press("n");
  await expect(page.getByRole("complementary", { name: "Speaker notes" })).toContainText("Thin-file borrowers");
  const fill = page.locator(".cs-demotour__fill").first();
  const progress = () => fill.evaluate((el) => (el as HTMLElement).style.transform);
  await page.keyboard.press(" ");
  await expect(tour(page)).toHaveAttribute("data-paused", "true");
  const held = await progress();
  await page.clock.runFor(2_000);
  await nextFrames(page);
  expect(await progress()).toBe(held);
  await expect(tour(page)).toHaveAttribute("data-step", "landing");
  await page.keyboard.press(" ");
  await expect(tour(page)).toHaveAttribute("data-paused", "false");
  // ...and the same page time moves it once resumed.
  await page.clock.runFor(2_000);
  await expect.poll(progress).not.toBe(held);

  // → skips to Asha's result, signed in as the applicant.
  await page.keyboard.press("ArrowRight");
  await expect(tour(page)).toHaveAttribute("data-step", "theater");
  await expect(page).toHaveURL(/\/result$/);
  await expect(page.locator("[data-theater]")).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Speaker notes" })).toContainText("Decision Theater");

  // R restarts from the landing (signed out); Esc leaves and restores the signed-out state.
  await page.keyboard.press("r");
  await expect(tour(page)).toHaveAttribute("data-step", "landing");
  await expect(page).toHaveURL(/\/$/);
  await page.keyboard.press("Escape");
  await expect(tour(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: "Fair credit, explained in your language" })).toBeVisible();
});

test("the whole 90-second path plays through, writes nothing, and ends on the closing card", async ({ page }) => {
  test.setTimeout(120_000);
  const seen = await boot(page, { speed: 6 });
  await page.goto("/");
  await page.getByRole("button", { name: "Run the 90-second demo" }).first().click();

  await expect(tour(page)).toHaveAttribute("data-step", "close", { timeout: 90_000 });
  const close = page.getByRole("dialog", { name: "CreditSetu" });
  await expect(close).toBeVisible();
  await expect(close.getByRole("button", { name: /Watch again/ })).toBeVisible();
  await expect(page).toHaveURL(/\/research\/fairness$/);

  // Every beat fired, in order.
  await expect(tour(page)).toHaveAttribute(
    "data-fired",
    "replay-theater,move-whatif,verify-passport,simulate,open-override,close-override,replay-rule",
  );
  // The what-if moved the slider (re-scored, nothing saved); the passport code was checked.
  expect(seen.whatifs.some((b) => b.transaction_frequency !== undefined && b.transaction_frequency !== 3)).toBe(true);
  expect(seen.reads.some((p) => p.startsWith("/api/verify/"))).toBe(true);

  for (const path of ["/", "/result", "/improve", "/passport", "/officer/overview", "/officer/queue", "/research/fairness"]) {
    expect(seen.paths).toContain(path);
  }
  // The override is shown, never submitted. Opening the case records that an officer viewed
  // Asha's reasons (the queue does that for every case it opens; read-only demos refuse it).
  expect(seen.writes.filter((w) => !/^POST \/api\/applicants\/[0-9A-Z]+\/access$/.test(w))).toEqual([]);
  expect(seen.writes.some((w) => w.includes("/override"))).toBe(false);
  await new AxeBuilder({ page }).include(".cs-demotour").analyze().then((r) => {
    expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
  });
});

test("with the API down, the demo runs on bundled fixtures and says so", async ({ page }) => {
  await boot(page, { offline: true });
  await page.goto("/");
  // The app first gives the server time to wake (tests/e2e/deployment.spec.ts covers the wait);
  // the visitor can skip it.
  await page.getByRole("button", { name: "Use demo data now" }).click();
  // Where the page has the synthetic-data strip, the badge docks in it and the floating one hides.
  const badge = page.locator('[data-offline="true"]:visible');
  await expect(badge).toBeVisible({ timeout: 10_000 });
  await expect(badge).toContainText("Demo data");
  // The impact band's live figures render from the recorded answer.
  await expect(page.locator('.cs-landing__counter[data-state="ready"]').first()).toBeVisible({ timeout: 10_000 });

  await page.getByRole("button", { name: "Run the 90-second demo" }).first().click();
  // The tour is its own chunk: its keys work once it is running (a key pressed before that
  // went nowhere, 1 run in 5).
  await expect(tour(page)).toHaveAttribute("data-ready", "true");
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/\/result$/);
  await expect(page.locator("[data-theater]")).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press("Escape");
});

test("the Demo menu runs the demo and shows a QR code that opens it on a phone", async ({ page }) => {
  await boot(page, { session: { name: "Rohan Iyer", role: "officer" } });
  await page.goto("/officer/overview");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  const avatar = page.getByRole("button", { name: /Rohan Iyer/ }).first();

  await avatar.click();
  await page.getByRole("menuitem", { name: /Open on your phone/ }).click();
  const dialog = page.getByRole("dialog", { name: "Open the demo on your phone" });
  await expect(dialog.locator(".cs-qr")).toHaveAttribute("data-url", /\/\?tour=1$/);
  await expect(dialog.getByRole("img", { name: /QR code for/ })).toBeVisible();
  const modules = await dialog.locator(".cs-qr__ink").getAttribute("d");
  expect((modules ?? "").length).toBeGreaterThan(500);
  await page.keyboard.press("Escape");

  await avatar.click();
  await page.getByRole("menuitem", { name: /Run the 90-second demo/ }).click();
  await expect(tour(page)).toHaveAttribute("data-step", "landing");
  await page.keyboard.press("Escape");
  // Leaving restores the officer session.
  await expect(page).toHaveURL(/\/officer\/overview$/);
});

test("?tour=1 (the QR link) starts the demo on arrival", async ({ page }) => {
  await boot(page);
  await page.goto("/?tour=1");
  await expect(tour(page)).toHaveAttribute("data-step", "landing");
  await expect(page.locator(".cs-demotour__caption")).toHaveText(DEMO_SCRIPT[0].caption);
});
