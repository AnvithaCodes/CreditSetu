import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Locator, type Page, type Route } from "./base";
import { expectElementShot } from "./motion-helpers";

/**
 * The "Why a range?" popover under the applicant BandGauge: applicant copy only
 * (no developer notes), at least 280px wide, never overflowing, and placed to
 * avoid the viewport edges. Element screenshots are compared to baselines.
 */

const FIXTURES = ["tests/e2e/fixtures", "frontend/tests/e2e/fixtures"]
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));
if (!FIXTURES) throw new Error(`fixtures folder not found from ${process.cwd()}`);
const fixture = (name: string) => JSON.parse(readFileSync(resolve(FIXTURES!, name), "utf8"));

const APPLICANTS = fixture("applicants.json");
const APPLICANT = fixture("applicant.json");
const MODEL_CARD = fixture("model-card.json");

async function openHome(page: Page, theme: "day" | "night") {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((value: string) => {
    localStorage.setItem("creditsetu-session", JSON.stringify({ name: "Asha Verma", role: "applicant" }));
    localStorage.setItem("creditsetu-theme", value);
    localStorage.setItem("creditsetu-tour", "1");
    localStorage.removeItem("creditsetu-density");
  }, theme);
  await page.route(/\/api\//, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me/applicant") return route.fulfill({ json: APPLICANT });
    if (path === "/api/applicants") return route.fulfill({ json: APPLICANTS });
    if (/^\/api\/applicants\/[0-9A-Z]+$/.test(path)) return route.fulfill({ json: APPLICANT });
    if (path === "/api/model-card") return route.fulfill({ json: MODEL_CARD });
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
  await page.goto("/home?motion=off");      // deterministic element snapshots
  await expect(page.getByRole("heading", { level: 1, name: /^Namaste/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function openPopover(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Why a range?" }).click();
  const panel = page.getByRole("dialog", { name: "Why you see a range" });
  await expect(panel).toBeVisible();
  return panel;
}

async function expectFits(page: Page, panel: Locator) {
  const box = (await panel.boundingBox())!;
  const vw = page.viewportSize()!.width;
  expect(box.width).toBeGreaterThanOrEqual(Math.min(280, vw - 32));
  expect(box.x).toBeGreaterThanOrEqual(16 - 0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(vw - 16 + 0.5);
  const overflows = await panel.evaluate((el) =>
    [el, ...el.querySelectorAll("*")].some((node) => node.scrollWidth > node.clientWidth + 1),
  );
  expect(overflows).toBe(false);
}

for (const theme of ["day", "night"] as const) {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    test(`gauge popover fits and reads as applicant copy (${theme} ${viewport.width})`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openHome(page, theme);
      const panel = await openPopover(page);

      await expectFits(page, panel);
      await expect(panel).toContainText("similar past cases");
      await expect(panel).not.toContainText(/callout|anchor|developer|illustrative only/i);
      // Honesty: no single exact percentage inside the explanation.
      await expect(panel).not.toContainText(/\d+(\.\d+)?%/);

      await expectElementShot(panel, `gauge-popover-${theme}-${viewport.width}.png`);
    });
  }
}

test("the popover flips above the trigger when there is no room below", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openHome(page, "day");
  const trigger = page.getByRole("button", { name: "Why a range?" });
  // Put the trigger near the bottom edge of the viewport.
  await trigger.evaluate((el) => {
    const r = el.getBoundingClientRect();
    window.scrollBy(0, r.bottom - window.innerHeight + 24);
  });
  const panel = await openPopover(page);
  await expect(panel).toHaveAttribute("data-placement", "top");
  const panelBox = (await panel.boundingBox())!;
  const triggerBox = (await trigger.boundingBox())!;
  expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(triggerBox.y);
  await expectFits(page, panel);

  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();
});
