#!/usr/bin/env node
// Quick screenshot helper: node scripts/shot.mjs <url> <out.png> [width] [height] [theme] [fullPage]
import { chromium } from "@playwright/test";

const [url = "http://localhost:4173/", out = "shot.png", w = "1440", h = "900", theme = "day", full = "1"] = process.argv.slice(2);
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: Number(w), height: Number(h) },
  deviceScaleFactor: 1,
  reducedMotion: "reduce",
});
await context.addInitScript((t) => {
  try {
    localStorage.setItem("creditsetu-theme", t);
    localStorage.setItem("creditsetu-onboarded", "1");
    localStorage.setItem("creditsetu-tour", "1");
    sessionStorage.setItem("creditsetu-splash", "1");
  } catch {}
}, theme);
const page = await context.newPage();
page.on("console", (m) => { if (m.type() === "error") console.log("console:", m.text().slice(0, 300)); });
page.on("pageerror", (e) => console.log("pageerror:", String(e).slice(0, 300)));
await page.goto(url, { waitUntil: "domcontentloaded" });
await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(1200);
await page.screenshot({ path: out, fullPage: full === "1" });
console.log("saved", out);
await browser.close();
