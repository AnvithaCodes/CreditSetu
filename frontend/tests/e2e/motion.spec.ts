import AxeBuilder from "@axe-core/playwright";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { expect, test, type Page, type Route } from "./base";
import { motionSettled } from "./motion-helpers";

/**
 * Motion system acceptance tests (src/motion). They run against the production build.
 */

const FIXTURES = ["tests/e2e/fixtures", "frontend/tests/e2e/fixtures"]
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));
if (!FIXTURES) throw new Error(`fixtures folder not found from ${process.cwd()}`);
const fixture = (name: string) => JSON.parse(readFileSync(resolve(FIXTURES!, name), "utf8"));
const APPLICANT = fixture("applicant.json");
const MODEL_CARD = fixture("model-card.json");
const APPLICANTS = fixture("applicants.json");

async function asApplicant(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("creditsetu-session", JSON.stringify({ name: "Asha Verma", role: "applicant" }));
    localStorage.setItem("creditsetu-tour", "1");
  });
  await page.route(/\/api\//, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me/applicant") return route.fulfill({ json: APPLICANT });
    if (path === "/api/model-card") return route.fulfill({ json: MODEL_CARD });
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
}

/** Per-frame log of the shared gauge(s): [ms, transform, x, y] while `action` runs. */
async function recordGauge(page: Page, action: () => Promise<void>, ms = 1200) {
  await page.evaluate((duration) => {
    const w = window as unknown as { gaugeLog: Array<[number, string, number, number, number]> };
    w.gaugeLog = [];
    const t0 = performance.now();
    const ids = new WeakMap<Element, number>();
    let nextId = 0;
    const tick = () => {
      for (const el of document.querySelectorAll<HTMLElement>(".cs-shared-gauge")) {
        if (!ids.has(el)) ids.set(el, nextId++);
        const r = el.getBoundingClientRect();
        w.gaugeLog.push([performance.now() - t0, getComputedStyle(el).transform, r.x, r.y, ids.get(el)!]);
      }
      if (performance.now() - t0 < duration) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, ms);
  await action();
  await page.waitForTimeout(ms + 200);
  return page.evaluate(
    () => (window as unknown as { gaugeLog: Array<[number, string, number, number, number]> }).gaugeLog,
  );
}

const moving = (transform: string) => transform !== "none" && transform !== "matrix(1, 0, 0, 1, 0, 0)";

test("?motion=off disables animation for deterministic snapshots", async ({ page }) => {
  await asApplicant(page);
  await page.goto("/home?motion=off");
  await expect(page.locator("html")).toHaveAttribute("data-motion", "reduce");
  // The hero gauge is settled on its first frame; transitions are effectively zero.
  await expect(page.locator('.cs-bandgauge[data-gauge-settled="true"]').first()).toBeVisible();
  const duration = await page
    .locator(".cs-btn")
    .first()
    .evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration));
  expect(duration).toBeLessThan(0.001);
  // A route change is instant too: no frame ever shows the gauge mid-flight.
  const log = await recordGauge(page, () => page.getByRole("link", { name: "My result" }).first().click());
  await expect(page.getByRole("heading", { level: 1, name: "My result" })).toBeVisible();
  expect(log.filter(([, t]) => moving(t))).toEqual([]);
  // ...and nothing else animates either: no running Web Animations / CSS transitions, and no
  // Framer element mid-way through an opacity fade (reduced motion skips Framer entirely).
  const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length);
  expect(running).toBe(0);
  const fading = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("[style*='opacity']")).filter((el) => {
      const o = parseFloat(el.style.opacity);
      return o > 0 && o < 1;
    }).length,
  );
  expect(fading).toBe(0);
  // ?motion=off sticks for the session, across client-side navigation.
  await expect(page.locator("html")).toHaveAttribute("data-motion", "reduce");
});

test("the gauge travels from /home to /result as a shared element, inside the UI budget", async ({ page }) => {
  await asApplicant(page);
  await page.goto("/home");
  await expect(page.locator('.cs-bandgauge[data-gauge-settled="true"]').first()).toBeVisible();
  await motionSettled(page);
  const rangeText = (text: string | null) => (text ?? "").replace(/\s+/g, "");
  const homeRange = rangeText(await page.locator(".cs-bandgauge__numeral").first().textContent());

  const log = await recordGauge(page, () => page.getByRole("link", { name: "My result" }).first().click());
  await expect(page.getByRole("heading", { level: 1, name: "My result" })).toBeVisible();

  const inFlight = log.filter(([, t]) => moving(t));
  expect(inFlight.length, "the gauge must be seen mid-flight").toBeGreaterThan(2);
  // Budget per element: the incoming gauge's hop, and the outgoing one's while its page fades.
  // The configured duration (--motion-shared, 360ms < 400ms) is enforced exactly by
  // motion.test.ts; measured from rendered frames, allow two frames of delivery jitter.
  const FRAME_JITTER_MS = 2 * 17;
  for (const id of new Set(inFlight.map((e) => e[4]))) {
    const frames = inFlight.filter((e) => e[4] === id);
    const span = frames[frames.length - 1][0] - frames[0][0];
    expect(span, `shared hop of gauge ${id}`).toBeLessThan(400 + FRAME_JITTER_MS);
  }
  // Position only: never a scale (a stretched gauge would distort its numerals).
  for (const [, t] of inFlight) {
    const [a, , , d] = t.replace(/matrix\(|\)/g, "").split(",").map(Number);
    expect(a).toBeCloseTo(1, 3);
    expect(d).toBeCloseTo(1, 3);
  }
  await expect(page.locator(".cs-shared-gauge")).toHaveCount(1);
  expect(rangeText(await page.locator(".cs-bandgauge__numeral").first().textContent())).toBe(homeRange);
  expect(homeRange).toMatch(/^\d+–\d+%$/);                 // a range, never one exact number
});

test("the Reduce motion switch is in the Accessibility popover and persists", async ({ page }) => {
  await asApplicant(page);
  await page.goto("/home");
  await expect(page.locator("html")).not.toHaveAttribute("data-motion", "reduce");
  await page.getByRole("button", { name: "Accessibility" }).click();
  const toggle = page.getByRole("switch", { name: /Reduce motion/ });
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(toggle).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-motion", "reduce");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-motion", "reduce");
  await page.getByRole("button", { name: "Accessibility" }).click();
  await expect(page.getByRole("switch", { name: /Reduce motion/ })).toBeChecked();
});

test("trace: no long task over 200ms during the hero animation", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const w = window as unknown as { longTasks: Array<{ start: number; duration: number }> };
    w.longTasks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) w.longTasks.push({ start: entry.startTime, duration: entry.duration });
    }).observe({ type: "longtask", buffered: true });
  });
  await asApplicant(page);
  // A Chromium performance trace of the run is kept as an artifact for diagnosis.
  const browser = page.context().browser();
  const traceDir = testInfo.outputPath();
  mkdirSync(traceDir, { recursive: true });
  const tracing = browser && browser.browserType() === chromium;
  if (tracing) await browser!.startTracing(page, { path: resolve(traceDir, "hero-trace.json"), screenshots: false });

  await page.goto("/home");
  await page.waitForFunction(() => performance.getEntriesByName("cs:hero-settled").length > 0, undefined, {
    timeout: 15_000,
  });
  await page.waitForTimeout(300);                          // let the observer flush
  if (tracing) await browser!.stopTracing();

  const { start, settled, tasks } = await page.evaluate(() => ({
    start: performance.getEntriesByName("cs:hero-start")[0].startTime,
    settled: performance.getEntriesByName("cs:hero-settled")[0].startTime,
    tasks: (window as unknown as { longTasks: Array<{ start: number; duration: number }> }).longTasks,
  }));
  expect(settled - start, "hero animation length").toBeLessThanOrEqual(1200);
  const during = tasks.filter((t) => t.start + t.duration >= start && t.start <= settled);
  expect(during.filter((t) => t.duration > 200), JSON.stringify(during)).toEqual([]);
});

test("/design/motion shows every preset with a working replay button", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("creditsetu-session", JSON.stringify({ name: "Asha Verma", role: "applicant" }));
  });
  await page.goto("/design/motion");
  await expect(page.getByRole("heading", { level: 1, name: "Motion presets" })).toBeVisible();
  for (const name of ["fadeRise", "crossfade", "scaleIn", "page", "toast", "Stagger", "NumberTicker", "ChartReveal", "sharedLayout"]) {
    await expect(page.getByRole("button", { name: `Replay ${name}`, exact: true })).toBeVisible();
  }
  // Replaying the chart reveal runs the curtain again and settles again.
  const chart = page.locator(".cs-motion-demo", { hasText: "ChartReveal" }).locator(".cs-chart-reveal");
  await expect(chart).toHaveAttribute("data-chart-settled", "true");
  await page.getByRole("button", { name: "Replay ChartReveal" }).click();
  await expect(chart).toHaveAttribute("data-chart-settled", "false");
  await expect(chart).toHaveAttribute("data-chart-settled", "true");
  // Replaying the ticker ends on its next value exactly.
  await page.getByRole("button", { name: "Replay NumberTicker" }).click();
  await expect(page.locator(".cs-motion-number")).toHaveText("512");

  await motionSettled(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
});

test("the queue falls back from the live stream to 5s polling", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("creditsetu-session", JSON.stringify({ name: "Rohan Iyer", role: "officer" }));
  });
  let polls = 0;
  await page.route(/\/api\//, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/stream/decisions") return route.fulfill({ status: 503, body: "" });
    if (path === "/api/applicants") return route.fulfill({ json: APPLICANTS });
    if (path === "/api/portfolio/summary") {
      polls += 1;
      return route.fulfill({
        json: { generated_at: "2026-11-26T00:00:00Z", total_applicants: 1, total_scores: 1, pending_refers: 0,
                approval_rate: 1, median_decision_hours: null, model_version: "v", model_versions: 1,
                drift: false, thresholds: { approve: 0.75, refer: 0.7 }, bands: [] },
      });
    }
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
  await page.goto("/officer/queue");
  const badge = page.locator(".cs-live");
  await expect(badge).toHaveText("Connecting…");
  // 3 failed reconnects (1s, 2s, 4s) then polling.
  await expect(badge).toHaveText("Updating every 5 s", { timeout: 20_000 });
  const before = polls;
  await expect.poll(() => polls, { timeout: 12_000 }).toBeGreaterThan(before);
});

test("the FPS overlay never ships in a production build", async ({ page }) => {
  await asApplicant(page);
  await page.goto("/home?fps=1");
  await expect(page.getByRole("heading", { level: 1, name: /^Namaste/ })).toBeVisible();
  await expect(page.locator(".cs-fps")).toHaveCount(0);
});
