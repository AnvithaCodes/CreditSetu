import AxeBuilder from "./axe";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route } from "./base";
import type { FixtureDoc } from "../../src/demo/offline";
import { lookup } from "../../src/demo/offlineFixtures";

/**
 * What the deployment is, said on screen (src/demo/DeploymentStatus.tsx): a slow server gets the
 * "Waking the server" screen, a server that never answers leaves the app on the bundled demo
 * data (with its badge), and the hosted demo says whether it is read-only or a sandbox.
 */

const PUBLIC = ["public", "frontend/public"].map((p) => resolve(process.cwd(), p)).find((p) => existsSync(p));
if (!PUBLIC) throw new Error("public folder not found");
const DOC = JSON.parse(readFileSync(resolve(PUBLIC, "demo/fixtures.json"), "utf8")) as FixtureDoc;

type Health = "hang" | { read_only: boolean };

/** Every /api read is answered from the recorded demo; /api/health as `health()` says. */
async function serve(page: Page, health: () => Health) {
  await page.addInitScript(() => localStorage.setItem("creditsetu-offline", "auto")); // run the start-up check
  await page.route(/\/api\//, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === "/api/health") {
      const h = health();
      if (h === "hang") return; // a sleeping server: the request is held until the app gives up on it
      return route.fulfill({
        json: { status: "healthy", model_loaded: true, model_version: DOC.model_version, demo: { mode: true, read_only: h.read_only, rate_limit_per_min: 120 } },
      });
    }
    if (url.pathname.startsWith("/api/stream/") || url.pathname === "/api/public/stream") return route.fulfill({ status: 503, body: "" });
    const answer = lookup(DOC, req.method(), url.pathname + url.search, req.postData());
    return answer === null ? route.fulfill({ status: 404, json: { detail: "not recorded" } }) : route.fulfill({ json: answer });
  });
}

const waking = (page: Page) => page.getByRole("dialog", { name: "Waking the server (up to a minute)" });
const badge = (page: Page) => page.locator('[data-offline="true"]:visible');
const banner = (page: Page) => page.locator("[data-demo-banner]");

test("a slow server gets the waking screen; once it answers, the app carries on", async ({ page }) => {
  let awake = false;
  await serve(page, () => (awake ? { read_only: true } : "hang"));
  await page.goto("/");
  await expect(waking(page)).toBeVisible();
  await expect(waking(page).getByRole("progressbar")).toBeVisible();
  await expect(waking(page).getByRole("button", { name: "Try again now" })).toBeFocused();
  const scan = await new AxeBuilder({ page }).include(".cs-waking").analyze();
  expect(scan.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  awake = true;
  await waking(page).getByRole("button", { name: "Try again now" }).click();
  await expect(waking(page)).toHaveCount(0);
  await expect(badge(page)).toHaveCount(0);
  await expect(banner(page)).toHaveAttribute("data-demo-banner", "read-only");
});

test("a server that never answers: after a minute the app runs on the demo data and says so", async ({ page }) => {
  await page.clock.install();
  await serve(page, () => "hang");
  await page.goto("/");
  await expect(waking(page)).toBeVisible();
  await page.clock.runFor(61_000);
  await expect(waking(page)).toHaveCount(0);
  await expect(badge(page)).toContainText("Demo data");
  await expect(banner(page)).toHaveCount(0); // the badge says what it is; the server's mode is unknown
  await expect(page.locator('.cs-landing__counter[data-state="ready"]').first()).toBeVisible({ timeout: 10_000 });
});

test("the public demo says it is read-only by design; dismissed, it stays away for the session", async ({ page }) => {
  await serve(page, () => ({ read_only: true }));
  await page.goto("/");
  await expect(banner(page)).toHaveAttribute("data-demo-banner", "read-only");
  await expect(banner(page)).toContainText("Public demo, read-only by design.");
  await expect(banner(page)).toContainText("changes are not saved");
  await expect(waking(page)).toHaveCount(0);
  await banner(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(banner(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.cs-landing__counter[data-state="ready"]').first()).toBeVisible({ timeout: 10_000 });
  await expect(banner(page)).toHaveCount(0);
});

test("the sandbox says its changes last until the server restarts", async ({ page }) => {
  await serve(page, () => ({ read_only: false }));
  await page.goto("/");
  await expect(banner(page)).toHaveAttribute("data-demo-banner", "sandbox");
  await expect(banner(page)).toContainText("Changes are saved until the server restarts");
});
