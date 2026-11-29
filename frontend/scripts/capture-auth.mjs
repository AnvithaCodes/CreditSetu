/**
 * Capture the sign-in pages (slice 23) for review, against the REAL API:
 *   python scripts/e2e_server.py --port 8019      (a fresh seeded database + frontend/dist)
 *   node scripts/capture-auth.mjs                  (from frontend/)
 * /login, /register (language step and form step with the demo code), /staff (form and
 * Try demo), and a new account's home before its application exists, at 1440 / 1024 / 390,
 * day and night. Writes PNGs into screenshots/auth/ at the repo root.
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const BASE = process.env.BASE ?? "http://127.0.0.1:8019";
const OUT = resolve(process.cwd(), "..", "screenshots", "auth");
mkdirSync(OUT, { recursive: true });
const WIDTHS = [1440, 1024, 390];
const THEMES = ["day", "night"];
let n = 0;

async function context(browser, width, theme) {
  const ctx = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 } });
  await ctx.addInitScript((t) => {
    localStorage.setItem("creditsetu-theme", t);
    localStorage.setItem("creditsetu-tour", "1");
    sessionStorage.setItem("creditsetu-greet", "0");
  }, theme);
  return ctx;
}

async function shot(page, name, width, theme) {
  await page.waitForTimeout(700);
  const file = `${name}-${width}-${theme}.png`;
  await page.screenshot({ path: resolve(OUT, file), fullPage: true });
  n++;
  console.log(`wrote ${file}`);
}

const browser = await chromium.launch();
try {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      const ctx = await context(browser, width, theme);
      const page = await ctx.newPage();

      await page.goto(`${BASE}/login`);
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      await page.locator("[data-card-state=ready]").waitFor();
      await shot(page, "login", width, theme);

      await page.goto(`${BASE}/register`);
      await page.getByRole("heading", { name: "First, choose your language" }).waitFor();
      await page.getByRole("button", { name: /English/ }).first().click();
      await shot(page, "register-language", width, theme);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByLabel("Your name").fill("Sunita Devi");
      const mobile = `9${String(Date.now()).slice(-9)}`;
      await page.getByLabel("Mobile number").fill(mobile);
      await page.getByRole("button", { name: "Send code" }).click();
      await page.getByText(/Your code is \d{6}/).waitFor();
      await shot(page, "register-form", width, theme);

      const code = (await page.getByText(/Your code is \d{6}/).textContent()).match(/(\d{6})/)[1];
      await page.getByLabel("One-time code").fill(code);
      await page.getByLabel("Password", { exact: true }).fill("Secret-123");
      await page.getByRole("button", { name: "Create account" }).click();
      await page.waitForURL(/\/welcome$/);
      await shot(page, "welcome-new", width, theme);
      await page.goto(`${BASE}/home`);
      await page.getByText("You have not started an application yet").waitFor();
      await shot(page, "home-new", width, theme);
      await page.evaluate(() => fetch("/api/auth/logout", { method: "POST" }));

      await page.goto(`${BASE}/staff`);
      await page.getByRole("heading", { name: "Staff sign-in" }).waitFor();
      await page.getByLabel("Employee ID").fill("RM-999");   // no such account: never locks a real one
      await page.getByLabel("Password").fill("wrong-password-1");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByRole("alert").waitFor();
      await shot(page, "staff-error", width, theme);
      await page.goto(`${BASE}/staff?demo=1`);
      await page.getByRole("heading", { name: "Try the demo" }).waitFor();
      await shot(page, "staff-demo", width, theme);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}
console.log(`${n} screenshots in ${OUT}`);
