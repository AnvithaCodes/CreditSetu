/**
 * Capture the v3 transparency, memo and passport pages for review.
 *
 * Run from `frontend/` (with the vite + uvicorn dev servers up):
 *   node scripts/capture-v3-pages.mjs
 * Writes PNGs (and memo/passport PDFs) into `screenshots/` at the repo root.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:5173";
const OUT = resolve(process.cwd(), "..", "screenshots");
mkdirSync(OUT, { recursive: true });

const SESSIONS = {
  researcher: JSON.stringify({ name: "Dr. Meera Nair", role: "researcher" }),
  officer: JSON.stringify({ name: "Rohan Iyer", role: "officer" }),
  applicant: JSON.stringify({ name: "Asha Verma", role: "applicant" }),
};

async function open(browser, { role, theme, viewport, path }) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(
    ({ session, theme }) => {
      localStorage.setItem("creditsetu-session", session);
      localStorage.setItem("creditsetu-theme", theme);
      localStorage.setItem("creditsetu-tour", "1");
      localStorage.removeItem("creditsetu-density");
    },
    { session: SESSIONS[role], theme },
  );
  const page = await context.newPage();
  await page.goto(`${BASE}${path}`);
  return { context, page };
}

async function shot(browser, { role, theme, viewport, path, ready, file, fullPage = true }) {
  const { context, page } = await open(browser, { role, theme, viewport, path });
  await page.getByRole("heading", { level: 1, name: ready }).waitFor();
  await page.waitForTimeout(900);
  await page.screenshot({ path: resolve(OUT, file), fullPage });
  console.log(`wrote ${file}`);
  await context.close();
}

async function pdf(browser, { role, theme, path, ready, file }) {
  const { context, page } = await open(browser, { role, theme, viewport: { width: 1280, height: 900 }, path });
  await page.getByRole("heading", { level: 1, name: ready }).waitFor();
  await page.waitForTimeout(700);
  await page.emulateMedia({ media: "print" });
  await page.pdf({ path: resolve(OUT, file), format: "A4", printBackground: true });
  const bytes = readFileSync(resolve(OUT, file));
  const pages = (bytes.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
  console.log(`wrote ${file} (${pages} page object${pages === 1 ? "" : "s"})`);
  await context.close();
}

const browser = await chromium.launch();
try {
  await shot(browser, {
    role: "researcher",
    theme: "night",
    viewport: { width: 1440, height: 900 },
    path: "/research/model",
    ready: "Transparency center",
    file: "transparency-night-1440.png",
  });
  await shot(browser, {
    role: "researcher",
    theme: "night",
    viewport: { width: 1024, height: 768 },
    path: "/research/model",
    ready: "Transparency center",
    file: "transparency-night-1024.png",
  });
  await shot(browser, {
    role: "researcher",
    theme: "day",
    viewport: { width: 1440, height: 900 },
    path: "/research/fairness",
    ready: "Transparency center",
    file: "fairness-day-1440.png",
    fullPage: false,
  });
  await shot(browser, {
    role: "officer",
    theme: "night",
    viewport: { width: 1440, height: 900 },
    path: "/officer/memo?case=9",
    ready: "DEMO-DASH",
    file: "memo-night-1440.png",
  });
  await shot(browser, {
    role: "applicant",
    theme: "day",
    viewport: { width: 1440, height: 900 },
    path: "/passport",
    ready: "Credit Passport",
    file: "passport-day-1440.png",
  });
  await shot(browser, {
    role: "applicant",
    theme: "day",
    viewport: { width: 1440, height: 900 },
    path: "/home",
    ready: "Home",
    file: "home-voice-day-1440.png",
  });
  await pdf(browser, {
    role: "officer",
    theme: "night",
    path: "/officer/memo?case=9",
    ready: "DEMO-DASH",
    file: "memo-a4.pdf",
  });
  await pdf(browser, {
    role: "applicant",
    theme: "day",
    path: "/passport",
    ready: "Credit Passport",
    file: "passport-a4.pdf",
  });
} finally {
  await browser.close();
}
