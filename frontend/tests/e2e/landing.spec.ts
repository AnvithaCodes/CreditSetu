import AxeBuilder from "@axe-core/playwright";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route, e2eId, installAuthStub } from "./base";
import { motionSettled } from "./motion-helpers";

/**
 * Public landing ("/") and the /login hero. API answers are stubbed (fixtures + generated
 * constellation points), so every figure asserted here is one the page received.
 */

const FIXTURES = ["tests/e2e/fixtures", "frontend/tests/e2e/fixtures"]
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));
if (!FIXTURES) throw new Error(`fixtures folder not found from ${process.cwd()}`);
const MODEL_CARD = JSON.parse(readFileSync(resolve(FIXTURES, "model-card.json"), "utf8"));

const BANDS = ["APPROVE", "REFER", "REJECT"] as const;
const N_POINTS = 420;
const POINTS = Array.from({ length: N_POINTS }, (_, i) => ({
  id: `n${i.toString(16)}`,
  x: Math.cos(i * 0.7) * (1 + (i % 9) / 3),
  y: Math.sin(i * 1.1) * (1 + (i % 7) / 3),
  p: 0.6 + (i % 35) / 100,
  band: BANDS[i % 3],
  loan_amount: 15000 + (i % 40) * 2500,
}));

const SUMMARY = {
  generated_at: "2026-11-26T10:00:00Z",
  total_applicants: 900,
  total_scores: 1234,
  simulation_scores: 0,
  pending_refers: 12,
  approval_rate: 0.6,
  median_decision_hours: 0.5,
  model_version: "v",
  model_versions: 1,
  drift: false,
  thresholds: MODEL_CARD.thresholds,
  bands: [],
};

const CLAIMS = {
  source: "full",
  file: "outputs/results.json",
  claims: [
    { id: "AUD-1", section: "D / RQ5", statement: "The audit raises no false alarm.", status: "PASS", evidence: "10/10" },
    { id: "AUD-2", section: "D / RQ5", statement: "The audit flags every disparity.", status: "PASS", evidence: "10/10" },
    { id: "AUD-3", section: "D / RQ5", statement: "Bias is attributed correctly.", status: "FAIL", evidence: "4/10" },
    { id: "CAL-1", section: "B / RQ1", statement: "Not a fairness claim.", status: "PASS", evidence: "" },
  ],
};

/** One SSE frame per connection; EventSource reconnects (retry) and receives it again. */
const STREAM =
  "retry: 400\n\n" +
  `id: 1\nevent: decision\ndata: ${JSON.stringify({
    score_id: 1, applicant_id: e2eId(1), decision: "REFER", probability: 0.74, model_version: "v",
    scored_at: "2026-11-26T10:00:00Z", source: "simulation",
  })}\n\n`;

/** The sample passport GET /api/public/landing carries: scored from a synthetic sample,
 *  held by nobody, so no verification code. */
const SAMPLE_PASSPORT = {
  label: "Borderline (refer)", decision: "REFER",
  band: { label: "70%–75%", mean_predicted: 0.7488, observed: 0.67, n: 600 },
  probability_range: { low: 0.7126, high: 0.7818, estimate: 0.7488, n: 600, confidence: 0.95 },
  verification_code: null, synthetic: true, sample: true,
};
const signedOutCalls: string[] = [];

async function stub(page: Page, options: { stream?: boolean } = {}) {
  await page.route(/\/api\//, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    signedOutCalls.push(path);
    if (path === "/api/public/landing") {
      return route.fulfill({
        json: {
          summary: { total_scores: SUMMARY.total_scores, simulation_scores: 0, median_decision_hours: SUMMARY.median_decision_hours },
          claims: { source: CLAIMS.source, rows: CLAIMS.claims },
          card: MODEL_CARD,
          constellation: { note: "similarity map, not a risk map", model_version: "v", features: [], explained_variance_ratio: [0.4, 0.2], components: [], n_train: 8000, points: POINTS },
          sample_passport: SAMPLE_PASSPORT,
        },
      });
    }
    if (path === "/api/public/summary") {
      return route.fulfill({ json: { total_scores: SUMMARY.total_scores, simulation_scores: 0, median_decision_hours: SUMMARY.median_decision_hours } });
    }
    if (path === "/api/public/stream") {
      return options.stream
        ? route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream" }, body: STREAM })
        : route.fulfill({ status: 503, body: "" });
    }
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
}

const card = (page: Page) => page.locator(".cs-landing__showcase .cs-passport-card");

test("signed out, / is the landing: hero, live figures from the API, five sections", async ({ page }) => {
  await stub(page);
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night"); // night-first
  await expect(page.getByRole("heading", { level: 1, name: "Credit decisions you can understand." })).toBeVisible();
  await expect(page.locator(".cs-landing__strip")).toHaveText("Demo: synthetic data");

  const strip = page.getByRole("region", { name: "Live figures" });
  await expect(strip).toContainText("1,234"); // total_scores
  await expect(strip).toContainText("30 min"); // median_decision_hours 0.5
  await expect(strip.locator(".cs-livestrip__cell").nth(2)).toContainText("2/ 3"); // 2 of 3 audit claims pass

  // The hero card is a SAMPLE passport from the public API: range and state, no code, nobody's.
  await expect(card(page)).toHaveAttribute("data-card-state", "ready");
  await expect(card(page)).toContainText("71–78%");
  await expect(card(page)).toContainText("In review");
  await expect(card(page)).toContainText("Specimen");
  await expect(card(page)).toContainText("Not issued");
  // Signed out, the landing reads only the public endpoints (and asks who is signed in).
  expect(signedOutCalls.filter((p) => !p.startsWith("/api/public/") && p !== "/api/health")).toEqual([]);
  // Never one exact number anywhere on the card.
  expect(await card(page).textContent()).not.toMatch(/74\.9|0\.7488|75%(?!\s*–)/);

  for (const id of ["problem", "how", "uncertainty", "fairness", "demo"]) {
    await expect(page.locator(`section#${id}`)).toHaveCount(1);
  }
  // The model's own inputs only (the card also describes age, which the model does not use).
  await expect(page.locator(".cs-landing__signals li")).toHaveCount(MODEL_CARD.model.features.length);
  await expect(page.locator("#fairness .cs-landing__claim")).toHaveCount(3);
  await expect(page.locator(".cs-landing__caption")).toContainText("sample Credit Passport");
});

test("/login: sample passport hero, language chips, the applicant form, voice switch, links", async ({ page }) => {
  await stub(page);
  await page.goto("/login");
  await expect(page.locator(".cs-login__showcase .cs-passport-card")).toHaveAttribute("data-card-state", "ready");
  await expect(page.getByLabel("Mobile number")).toBeVisible();
  await expect(page.getByLabel("Password")).toHaveAttribute("type", "password");
  await expect(page.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/register");
  await expect(page.getByRole("link", { name: /Sign in with your employee ID/ })).toHaveAttribute("href", "/staff");
  await expect(page.getByRole("link", { name: /Try the demo/ })).toHaveAttribute("href", "/staff?demo=1");
  await expect(page.getByRole("region", { name: "Live figures" })).toContainText("1,234");
  // Glass where supported (Chromium), with --surface underneath as the fallback.
  expect(await page.locator(".cs-login__card").evaluate((el) => getComputedStyle(el).backdropFilter)).toContain("blur");

  // Choosing a language switches the panel at once, and is remembered.
  await page.getByRole("button", { name: "हिन्दी" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "साइन इन करें" })).toBeVisible();
  await expect(page.getByRole("button", { name: "हिन्दी" })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => localStorage.getItem("creditsetu-lang"))).toBe("hi");

  // The voice greeting is on by default; switching it off is remembered at sign-in.
  const voice = page.getByRole("switch", { name: /आवाज़ में स्वागत करें/ });
  await expect(voice).toBeChecked();
  await voice.focus();
  await page.keyboard.press("Space");
  await expect(voice).not.toBeChecked();
  await page.route(/\/api\/auth\/login$/, (route) =>
    route.fulfill({
      json: { id: e2eId(1001), role: "applicant", display_name: "Asha Verma", org_id: e2eId(1), language: "hi",
              mobile: "••••••0001", employee_id: null, application_id: e2eId(9), demo: null },
    }),
  );
  await page.getByLabel("मोबाइल नंबर").fill("9000000001");
  await page.getByLabel("पासवर्ड").fill("Secret-123");
  await page.getByRole("button", { name: "साइन इन करें", exact: true }).click();
  await expect(page).toHaveURL(/\/welcome$/);           // first time on this device: the wizard
  expect(await page.evaluate(() => localStorage.getItem("creditsetu-greet-voice"))).toBe("off");
});

test("the passport card tilts toward the pointer, and holds still under reduced motion", async ({ page, browser }) => {
  await stub(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(card(page)).toHaveAttribute("data-card-state", "ready");
  const box = (await card(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.2);
  await expect.poll(() => card(page).evaluate((el) => getComputedStyle(el).transform)).not.toBe("none");
  const tilted = await card(page).evaluate((el) => (el as HTMLElement).style.transform);
  expect(tilted).toMatch(/rotateX|rotateY/);

  const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
  const still = await context.newPage();
  await installAuthStub(still);
  await stub(still);
  await still.goto("/");
  const stillCard = still.locator(".cs-landing__showcase .cs-passport-card");
  await expect(stillCard).toHaveAttribute("data-card-state", "ready");
  const b = (await stillCard.boundingBox())!;
  await still.mouse.move(b.x + b.width * 0.9, b.y + b.height * 0.2);
  await still.waitForTimeout(300);
  expect(await stillCard.evaluate((el) => (el as HTMLElement).style.transform)).toBe("");
  // No ambient loops either: the aurora and the card float are still.
  expect(await still.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
  await context.close();
});
/** Scroll every landing section into view once, so scroll-triggered entrances have run. */
async function revealAll(page: Page) {
  for (const id of ["problem", "how", "uncertainty", "fairness", "demo"]) {
    await page.locator(`section#${id}`).scrollIntoViewIfNeeded();
    await page.waitForTimeout(450);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
}

test("axe: zero serious or critical issues on the landing and /login", async ({ page }) => {
  await stub(page);
  await page.goto("/");
  await expect(page.locator(".cs-livestrip")).toContainText("1,234");
  await revealAll(page);
  await motionSettled(page);
  const landing = await new AxeBuilder({ page }).analyze();
  await page.goto("/login");
  await motionSettled(page);
  const login = await new AxeBuilder({ page }).analyze();
  const blocking = [...landing.violations, ...login.violations].filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(blocking, JSON.stringify(blocking.map((v) => [v.id, v.nodes.map((n) => n.target)]))).toEqual([]);
});

test("web vitals: LCP under 2.5s and CLS under 0.05 on the landing", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { vitals: { lcp: number; cls: number } };
    w.vitals = { lcp: 0, cls: 0 };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) w.vitals.lcp = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>) {
        if (!entry.hadRecentInput) w.vitals.cls += entry.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  await stub(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.locator(".cs-livestrip")).toContainText("1,234");
  await expect(card(page)).toHaveAttribute("data-card-state", "ready");
  await page.waitForTimeout(1500);
  const vitals = await page.evaluate(() => (window as unknown as { vitals: { lcp: number; cls: number } }).vitals);
  test.info().annotations.push({ type: "vitals", description: JSON.stringify(vitals) });
  expect(vitals.lcp).toBeGreaterThan(0);
  expect(vitals.lcp).toBeLessThan(2500);
  expect(vitals.cls).toBeLessThan(0.05);
});

test("the landing paints before the bundle runs (build-time prerender), only on / signed out", async ({ page }) => {
  await stub(page);
  // Hold the entry bundle back: what shows meanwhile is the prerendered HTML alone.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/assets\/index-[^/]*\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  await expect(page.getByRole("heading", { level: 1, name: "Credit decisions you can understand." })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
  await expect(page.locator(".cs-landing__strip")).toHaveText("Demo: synthetic data");
  await expect(page.locator(".cs-passport-card")).toHaveAttribute("data-card-state", "loading"); // no JS yet
  release();
  // React renders the same page over it: one landing, now live.
  await expect(card(page)).toHaveAttribute("data-card-state", "ready");
  await expect(page.locator(".cs-landing")).toHaveCount(1);
});

test("the prerendered landing never shows on other routes or for a signed-in visitor", async ({ page }) => {
  await page.route(/\/assets\/index-[^/]*\.js$/, (route) => route.abort());
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".cs-landing")).toHaveCount(0);
  // The session is an httpOnly cookie; the app leaves a non-secret "signed in" hint for this.
  await page.addInitScript(() => localStorage.setItem("creditsetu-signed-in", "1"));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".cs-landing")).toHaveCount(0);
});
