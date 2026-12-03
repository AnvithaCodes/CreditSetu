#!/usr/bin/env node
/**
 * Landing self-check: full-page screenshots at 1440, 1024 and 390, day and night, plus the
 * page's own layout-shift (CLS) and LCP while it loads and is scrolled top to bottom.
 *
 *   BASE=http://127.0.0.1:8050 OUT=dir node scripts/capture-landing.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const BASE = (process.env.BASE ?? "http://127.0.0.1:8050").replace(/\/+$/, "");
const OUT = process.env.OUT ?? "landing-shots";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const results = [];
for (const vp of [{ w: 1440, h: 900 }, { w: 1024, h: 768 }, { w: 390, h: 844 }]) {
  for (const theme of ["day", "night"]) {
    const context = await browser.newContext({ viewport: { width: vp.w, height: vp.h } });
    await context.addInitScript((t) => {
      localStorage.setItem("creditsetu-theme", t);
      sessionStorage.setItem("creditsetu-splash", "1");
      window.__cls = 0;
      window.__lcp = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__cls += entry.value;
      }).observe({ type: "layout-shift", buffered: true });
      new PerformanceObserver((list) => {
        const all = list.getEntries();
        window.__lcp = all[all.length - 1].startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
    }, theme);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    // The public stream keeps a connection open: wait for the load, then the live counters.
    await page.goto(`${BASE}/`, { waitUntil: "load" });
    await page.locator('.cs-landing__counter[data-state="ready"]').first().waitFor({ timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(800);
    // Scroll through, so lazy and below-the-fold content renders (and any shift is counted).
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < height; y += vp.h / 2) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(600);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => ({
      cls: window.__cls, lcp: window.__lcp,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      h1: [...document.querySelectorAll("h1")].map((h) => h.textContent.trim()),
    }));
    // Sections skip painting while off-screen (content-visibility: auto); a full-page capture
    // from the top would show them blank, so paint everything for the screenshot only.
    await page.addStyleTag({ content: ".cs-landing__section { content-visibility: visible !important; }" });
    await page.waitForTimeout(300);
    const file = join(OUT, `landing-${theme}-${vp.w}.png`);
    await page.screenshot({ path: file, fullPage: true });
    results.push({ viewport: `${vp.w}x${vp.h}`, theme, ...m, errors, screenshot: file });
    console.log(`${vp.w} ${theme}: CLS ${m.cls.toFixed(4)} · LCP ${Math.round(m.lcp)} ms · overflow ${m.overflowX}px · errors ${errors.length}`);
    await context.close();
  }
}
await browser.close();
writeFileSync(join(OUT, "landing-metrics.json"), JSON.stringify(results, null, 1));
