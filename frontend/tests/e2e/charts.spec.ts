import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route } from "./base";
import { MOTION_ON, expectElementShot } from "./motion-helpers";

/**
 * Charts are checked as ELEMENT screenshots once they report a loaded state,
 * never as full-page captures: the waterfall waits for
 * data-waterfall-ready="true", Recharts charts for a sized surface.
 */

const FIXTURES = ["tests/e2e/fixtures", "frontend/tests/e2e/fixtures"]
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));
if (!FIXTURES) throw new Error(`fixtures folder not found from ${process.cwd()}`);
const fixture = (name: string) => JSON.parse(readFileSync(resolve(FIXTURES!, name), "utf8"));

const RESULTS = fixture("research-lab.json");
const MODEL_CARD = fixture("model-card.json");

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

async function boot(page: Page, role: string, theme: string) {
  await page.addInitScript(
    ({ role, theme }) => {
      localStorage.setItem("creditsetu-session", JSON.stringify({ name: "Tester", role }));
      localStorage.setItem("creditsetu-theme", theme);
      localStorage.setItem("creditsetu-tour", "1");
      localStorage.removeItem("creditsetu-density");
    },
    { role, theme },
  );
  await page.route(/\/api\//, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/model-card") return route.fulfill({ json: MODEL_CARD });
    if (path === "/api/research/results") return route.fulfill({ json: { ...RESULTS, source: "full" } });
    if (path === "/api/research/claims")
      return route.fulfill({ json: { source: "full", file: "results.json", claims: [] } });
    if (path === "/api/research/provenance") return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
}

for (const theme of ["day", "night"]) {
  for (const viewport of VIEWPORTS) {
    test(`research instruments are sized and captured as elements (${theme} ${viewport.width})`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await boot(page, "researcher", theme);
      // ?motion=off: no transitions -- deterministic element snapshots.
      await page.goto("/research/model?motion=off");
      await expect(page.getByRole("heading", { level: 1, name: "Model and calibration" })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);

      for (const [name, selector, svg] of [
        ["reliability", ".cs-scrub", ".cs-scrub__svg"],
        ["drift", ".cs-drift", ".cs-drift__svg"],
      ] as const) {
        const chart = page.locator(selector);
        await chart.scrollIntoViewIfNeeded();
        await expect(chart).toHaveAttribute("data-chart-settled", "true");
        const box = (await chart.locator(svg).boundingBox())!;
        expect(box.width).toBeGreaterThan(240);
        expect(box.height).toBeGreaterThanOrEqual(180);
        await expectElementShot(chart, `${name}-${theme}-${viewport.width}.png`);
      }
    });

    test(`the waterfall settles, then is captured as an element (${theme} ${viewport.width})`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await boot(page, "applicant", theme);
      await page.goto("/design?motion=off");
      // /design renders a day and a night panel; capture the one for this theme.
      const waterfall = page
        .locator(`.cs-theme-panel[data-theme="${theme}"] .cs-waterfall[data-waterfall-ready="true"]`)
        .first();
      await waterfall.scrollIntoViewIfNeeded();
      await expect(waterfall).toBeVisible();
      await expect(waterfall.locator(".cs-waterfall__label")).toHaveText([
        "Starting point (average applicant)",
        "Recharge regularity",
        "Requested amount",
        "Digital engagement",
        "Business vintage",
        "Final result (this applicant)",
      ]);
      const box = (await waterfall.boundingBox())!;
      expect(box.width).toBeGreaterThan(240);
      await expectElementShot(waterfall, `waterfall-${theme}-${viewport.width}.png`);
    });
  }
}

test("under reduced motion the waterfall is ready immediately", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await boot(page, "applicant", "day");
  await page.goto("/design");
  const figure = page.locator(".cs-waterfall").first();
  await expect(figure).toHaveAttribute("data-state", "ready");
  await expect(figure.locator(".cs-waterfall__bar--draw")).toHaveCount(0);
});


// Motion on (the config default is off): this test is about the motion.
test.describe(() => {
  test.use(MOTION_ON);

  test("with motion on, Recharts charts draw in behind a curtain and emit cs:chart-settled", async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { settled: number }).settled = 0;
      document.addEventListener("cs:chart-settled", () => {
        (window as unknown as { settled: number }).settled += 1;
      });
    });
    await boot(page, "applicant", "day");
    await page.goto("/design/motion");
    const chart = page.locator(".cs-chart-reveal").first();
    await expect(chart).toHaveAttribute("data-chart-settled", "true", { timeout: 5000 });
    await expect(chart.locator(".cs-chart-reveal__curtain")).toHaveCount(0);
    // The draw-in emitted its own bubbling event.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { settled: number }).settled))
      .toBeGreaterThanOrEqual(1);
  });
});
