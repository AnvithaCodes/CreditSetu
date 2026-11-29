/**
 * Capture the officer queue and settings pages for review.
 *
 * Run from `frontend/` (with the vite + uvicorn dev servers up):
 *   node scripts/capture-queue.mjs
 * Writes PNGs into `screenshots/` at the repository root.
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:5173";
const OUT = resolve(process.cwd(), "..", "screenshots");
mkdirSync(OUT, { recursive: true });

const SESSION = JSON.stringify({ name: "Rohan Iyer", role: "officer" });

async function shot(browser, { theme, viewport, path, ready, file }) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(
    ({ session, theme }) => {
      localStorage.setItem("creditsetu-session", session);
      localStorage.setItem("creditsetu-theme", theme);
      localStorage.removeItem("creditsetu-density");
    },
    { session: SESSION, theme },
  );

  const page = await context.newPage();
  await page.goto(`${BASE}${path}`);
  await page.getByRole("heading", { level: 1, name: ready }).waitFor();
  // Let the charts and case pane settle before the shot.
  await page.waitForTimeout(900);

  // Viewport, not fullPage: the queue keeps a sticky top bar and a sticky case
  // column, and a full-page capture paints them at the wrong offsets.
  await page.screenshot({ path: resolve(OUT, file) });
  console.log(`wrote ${file}`);
  await context.close();
}

const browser = await chromium.launch();
try {
  await shot(browser, {
    theme: "night",
    viewport: { width: 1440, height: 900 },
    path: "/officer/queue",
    ready: "Decision queue",
    file: "queue-night-1440x900.png",
  });
  await shot(browser, {
    theme: "night",
    viewport: { width: 1440, height: 900 },
    path: "/officer/queue?case=9",
    ready: "Decision queue",
    file: "queue-case-night-1440x900.png",
  });
  await shot(browser, {
    theme: "night",
    viewport: { width: 1024, height: 768 },
    path: "/officer/queue?case=9",
    ready: "Decision queue",
    file: "queue-case-night-1024x768.png",
  });
  await shot(browser, {
    theme: "day",
    viewport: { width: 1440, height: 900 },
    path: "/officer/queue?case=9",
    ready: "Decision queue",
    file: "queue-case-day-1440x900.png",
  });
  await shot(browser, {
    theme: "night",
    viewport: { width: 1440, height: 900 },
    path: "/officer/settings",
    ready: "Settings",
    file: "settings-night-1440x900.png",
  });
  await shot(browser, {
    theme: "day",
    viewport: { width: 1024, height: 768 },
    path: "/officer/settings",
    ready: "Settings",
    file: "settings-day-1024x768.png",
  });
} finally {
  await browser.close();
}
