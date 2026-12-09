import { expect, installAuthStub, test, type Page } from "./base";
import { applicantId, FIXED_NOW, stubFromFixtures, type Persona } from "./fixture-api";
import { motionSettled } from "./motion-helpers";

/**
 * Visual regression: every route x theme x viewport, plus element snapshots of the gauge,
 * the waterfall and the ledger. Deterministic by construction: ?motion=off, CSS animations
 * disabled, the API answered from the recorded seeded demo, and the clock pinned to the
 * fixtures' date (relative ages such as "waiting 7 d" never drift). The live-connection
 * badge is masked (its state depends on retry timing). Fails on > 0.2% differing pixels.
 *
 * Baselines: `npx playwright test visual --update-snapshots` (they are per platform).
 */

const DASH = applicantId("DEMO-DASH");
const ROUTES: Array<{ name: string; path: string; persona: Persona }> = [
  { name: "landing", path: "/", persona: null },
  { name: "login", path: "/login", persona: null },
  { name: "register", path: "/register", persona: null },
  { name: "staff", path: "/staff?demo=1", persona: null },
  { name: "not-found", path: "/no-such-page", persona: "applicant" },
  { name: "home", path: "/home", persona: "applicant" },
  { name: "result", path: "/result", persona: "applicant" },
  { name: "improve", path: "/improve", persona: "applicant" },
  { name: "consent", path: "/consent", persona: "applicant" },
  { name: "help", path: "/help", persona: "applicant" },
  { name: "passport", path: "/passport", persona: "applicant" },
  { name: "overview", path: "/officer/overview", persona: "officer" },
  { name: "queue", path: "/officer/queue", persona: "officer" },
  { name: "compare", path: "/officer/compare", persona: "officer" },
  { name: "audit", path: "/officer/audit", persona: "officer" },
  { name: "memo", path: `/officer/memo?case=${DASH}`, persona: "officer" },
  { name: "settings", path: "/officer/settings", persona: "officer" },
  { name: "model", path: "/research/model", persona: "researcher" },
  { name: "fairness", path: "/research/fairness", persona: "researcher" },
  { name: "claims", path: "/research/claims", persona: "researcher" },
  { name: "research-audit", path: "/research/audit", persona: "researcher" },
];
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];
const THEMES = ["day", "night"] as const;
const SHOT = { maxDiffPixelRatio: 0.002, animations: "disabled" as const };

async function open(page: Page, path: string, persona: Persona, theme: "day" | "night") {
  await page.clock.setFixedTime(FIXED_NOW);
  await stubFromFixtures(page, { persona, theme });
  await page.goto(`${path}${path.includes("?") ? "&" : "?"}motion=off`);
  await expect(page.locator("h1").first()).toBeAttached();
  await page.evaluate(() => document.fonts.ready);
  // Loading states have resolved: no skeleton and no "Loading" status left.
  await expect(page.locator('.cs-skeleton, [aria-label^="Loading"]')).toHaveCount(0, { timeout: 10_000 });
  // The constellation's drawing loop is its own chunk: wait for its first frame.
  await expect(page.locator("canvas.cs-constellation:not([data-painted])")).toHaveCount(0, { timeout: 10_000 });
  // The hero card (landing, login) and its live figures load after the page: wait for them.
  if (path === "/") {
    // The landing's live counters, and the sections that skip painting while off-screen.
    await expect(page.locator('.cs-landing__counter[data-state="ready"]').first()).toBeVisible({ timeout: 10_000 });
  }
  if (path.startsWith("/login") || path.startsWith("/register") || path.startsWith("/staff")) {
    await expect(page.locator('[data-card-state="ready"]').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".cs-livestrip__cell").first()).toBeVisible();
  }
  // Charts have reported settled and nothing is still mid-transition.
  await motionSettled(page);
}

test.describe("routes @visual", () => {
  for (const theme of THEMES) {
    for (const viewport of VIEWPORTS) {
      for (const route of ROUTES) {
        test(`${route.name} ${theme} ${viewport.width}`, async ({ page }) => {
          await page.setViewportSize(viewport);
          await open(page, route.path, route.persona, theme);
          await expect(page).toHaveScreenshot(`${route.name}-${theme}-${viewport.width}.png`, {
            ...SHOT,
            mask: [page.locator("[data-live]")],
          });
        });
      }
    }
  }
});

test.describe("elements @visual", () => {
  for (const theme of THEMES) {
    for (const viewport of VIEWPORTS) {
      test(`gauge, waterfall and ledger ${theme} ${viewport.width}`, async ({ page }) => {
        await page.setViewportSize(viewport);

        await open(page, "/home", "applicant", theme);
        const gauge = page.locator(".cs-bandgauge").first();
        await gauge.scrollIntoViewIfNeeded();
        await expect(gauge).toHaveScreenshot(`gauge-${theme}-${viewport.width}.png`, SHOT);

        await page.unrouteAll({ behavior: "ignoreErrors" });
        await installAuthStub(page);
        await open(page, `/officer/queue?case=${DASH}`, "officer", theme);
        await page.locator(".cs-case").getByRole("tab", { name: "Explain" }).click();
        const waterfall = page.locator('.cs-case .cs-waterfall[data-waterfall-ready="true"]');
        await waterfall.scrollIntoViewIfNeeded();
        await expect(waterfall).toHaveScreenshot(`waterfall-${theme}-${viewport.width}.png`, SHOT);

        await page.unrouteAll({ behavior: "ignoreErrors" });
        await installAuthStub(page);
        await open(page, "/officer/audit", "officer", theme);
        const ledger = page.locator(".cs-chain");
        await expect(ledger.locator(".cs-chain__item")).toHaveCount(12);
        // The chain is taller than the viewport. Captured by scrolling, it landed at a varying
        // offset (scrollbar present or not, sticky chrome over it), so the shot was flaky. Make
        // the viewport as tall as the page: nothing scrolls, no scrollbar, the same pixels every run.
        const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
        await page.setViewportSize({ width: viewport.width, height: Math.min(pageHeight + 16, 6000) });
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect(ledger).toHaveScreenshot(`ledger-${theme}-${viewport.width}.png`, SHOT);
      });
    }
  }
});
