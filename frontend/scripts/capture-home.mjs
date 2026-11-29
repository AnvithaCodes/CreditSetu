/**
 * Capture the applicant bento dashboard for review.
 *
 * Run from `frontend/`:  node scripts/capture-home.mjs
 * Writes PNGs into `screenshots/` at the repository root.
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:5173";
const OUT = resolve(process.cwd(), "..", "screenshots");
mkdirSync(OUT, { recursive: true });

const SESSION = JSON.stringify({ name: "Asha Verma", role: "applicant" });

async function shot(browser, { theme, viewport, tour, file }) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(
    ({ session, showTour, theme }) => {
      localStorage.setItem("creditsetu-session", session);
      localStorage.setItem("creditsetu-theme", theme);
      if (showTour) localStorage.removeItem("creditsetu-tour");
      else localStorage.setItem("creditsetu-tour", "1");
    },
    { session: SESSION, showTour: tour, theme },
  );

  const page = await context.newPage();
  await page.goto(`${BASE}/home`);
  await page.getByRole("heading", { level: 1, name: "Home" }).waitFor();
  await page.locator(".cs-tile--consent").waitFor();
  // Let the gauge finish its count-up before the shot.
  await page.waitForTimeout(900);

  await page.screenshot({ path: resolve(OUT, file), fullPage: true });
  console.log(`wrote ${file}`);
  await context.close();
}

const browser = await chromium.launch();
try {
  await shot(browser, {
    theme: "day",
    viewport: { width: 1440, height: 900 },
    tour: false,
    file: "home-bento-day-1440x900.png",
  });
  await shot(browser, {
    theme: "night",
    viewport: { width: 1440, height: 900 },
    tour: false,
    file: "home-bento-night-1440x900.png",
  });
  await shot(browser, {
    theme: "day",
    viewport: { width: 1440, height: 900 },
    tour: true,
    file: "home-bento-tour-1440x900.png",
  });
  await shot(browser, {
    theme: "day",
    viewport: { width: 390, height: 844 },
    tour: false,
    file: "home-bento-day-390x844.png",
  });
} finally {
  await browser.close();
}
