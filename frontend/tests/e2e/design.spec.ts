import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./base";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { motionSettled } from "./motion-helpers";

const SCREENSHOT_DIR = fileURLToPath(new URL("../../../screenshots/", import.meta.url));

const ROUTES = [
  { name: "root", path: "/" },
  { name: "design", path: "/design" },
] as const;
const THEMES = ["day", "night"] as const;
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
] as const;

type Theme = (typeof THEMES)[number];

async function prepare(page: Page, theme: Theme) {
  await page.addInitScript((value: string) => {
    localStorage.setItem("creditsetu-theme", value);
  }, theme);
}

async function settle(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForLoadState("networkidle");
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

mkdirSync(SCREENSHOT_DIR, { recursive: true });

for (const route of ROUTES) {
  for (const theme of THEMES) {
    for (const viewport of VIEWPORTS) {
      test(`screenshot ${route.name} ${theme} ${viewport.width}x${viewport.height}`, async ({ page }) => {
        await prepare(page, theme);
        await page.setViewportSize(viewport);
        await page.goto(route.path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await settle(page);

        await page.screenshot({
          path: `${SCREENSHOT_DIR}${theme}-${route.name}-${viewport.width}x${viewport.height}.png`,
          fullPage: true,
          animations: "disabled",
        });
      });
    }
  }
}

for (const theme of THEMES) {
  test(`axe: zero serious or critical issues (${theme})`, async ({ page }) => {
    await prepare(page, theme);
    await page.goto("/design");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await settle(page);

    await motionSettled(page);
    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter(
      (violation) => violation.impact === "serious" || violation.impact === "critical",
    );

    expect(
      blocking,
      blocking
        .map(
          (violation) =>
            `${violation.id} (${violation.impact}): ${violation.help}\n${violation.nodes
              .map((node) => `  ${node.target.join(" ")}`)
              .join("\n")}`,
        )
        .join("\n"),
    ).toEqual([]);
  });
}

test("axe: dialog and drawer open states", async ({ page }) => {
  await page.goto("/design");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await settle(page);

  await page.getByRole("button", { name: "Open dialog" }).first().click();
  await expect(page.getByRole("dialog", { name: "Override this decision?" })).toBeVisible();
  await motionSettled(page);
  const dialog = await new AxeBuilder({ page }).analyze();
  const dialogBlocking = dialog.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  );
  expect(dialogBlocking.map((violation) => violation.id)).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Open drawer" }).first().click();
  await expect(page.getByRole("dialog", { name: "Applicant summary" })).toBeVisible();
  await motionSettled(page);
  const drawer = await new AxeBuilder({ page }).analyze();
  const drawerBlocking = drawer.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  );
  expect(drawerBlocking.map((violation) => violation.id)).toEqual([]);
});

test("mobile header: logomark only and nav collapses to a menu drawer", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/design");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await expect(page.locator(".cs-brand__text")).toBeHidden();
  await expect(page.locator(".cs-applicant__bar .cs-nav")).toBeHidden();

  const toggle = page.getByRole("button", { name: "Open menu" });
  await expect(toggle).toBeVisible();
  await toggle.click();
  const drawer = page.getByRole("dialog", { name: "Menu" });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("link", { name: "Home" })).toBeVisible();
  await expect(drawer.getByRole("link", { name: "Consent" })).toBeVisible();
});

test("BandGauge always reads as a range and flags a threshold overlap", async ({ page }) => {
  await page.goto("/design");
  await expect(page.getByText("about 72% to 79%").first()).toBeVisible();
  await expect(page.getByText("Too close to call").first()).toBeVisible();
});

test("demo menu lives inside the user dropdown and switches role + theme", async ({ page }) => {
  await page.goto("/design");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.locator(".cs-topbar").getByRole("button", { name: /Guest|Asha|Rohan|Meera/ }).click();
  const menu = page.locator(".cs-topbar").getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByText("Demo", { exact: true })).toBeVisible();

  await menu.getByRole("menuitemradio", { name: /Officer/ }).click();

  await expect(page.getByRole("button", { name: /Rohan Iyer/ })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");

  const role = await page.evaluate(() => {
    const raw = localStorage.getItem("creditsetu-session");
    return raw ? (JSON.parse(raw) as { role?: string }).role : null;
  });
  expect(role).toBe("officer");
});
