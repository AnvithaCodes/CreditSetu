import { expect, test, type Page } from "./base";

/** App-page H1s cap at 32px; only the login hero headline is 64px. */

const PAGES = [
  { role: "applicant", path: "/home" },
  { role: "applicant", path: "/passport" },
  { role: "officer", path: "/officer/queue" },
  { role: "officer", path: "/officer/settings" },
  { role: "researcher", path: "/research/model" },
  { role: "applicant", path: "/welcome" },
  { role: "applicant", path: "/design" },
];

async function boot(page: Page, role: string | null) {
  await page.addInitScript((r) => {
    if (r) localStorage.setItem("creditsetu-session", JSON.stringify({ name: "Tester", role: r }));
    else localStorage.removeItem("creditsetu-session");
    localStorage.setItem("creditsetu-tour", "1");
  }, role);
  // Without a backend every page still renders its H1 (error / empty states).
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503, json: { detail: "offline" } }));
}

const h1Size = (page: Page) =>
  page.locator("h1").first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));

for (const width of [1440, 1024, 390]) {
  for (const { role, path } of PAGES) {
    test(`${path} title is at most 32px at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await boot(page, role);
      await page.goto(path);
      await expect(page.locator("h1")).toHaveCount(1);
      // Retried: a page that swaps its loading title for its error title can detach the H1
      // between finding it and reading its style (NaN once in CI).
      await expect.poll(() => h1Size(page)).toBeLessThanOrEqual(32);
    });
  }
}

test("the login hero headline is the one 64px title", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page, null);
  await page.goto("/login");
  const hero = page.locator("h1.cs-login__headline");
  await expect(hero).toBeVisible();
  expect(await hero.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(64);
});
