#!/usr/bin/env node
/**
 * Lighthouse on /, /home and /officer/queue, mobile and desktop, against a running server
 * (the production setup: FastAPI serving frontend/dist on a seeded demo database).
 *
 *   BASE=http://127.0.0.1:8018 node scripts/lighthouse.mjs [--json out.json]
 *
 * Thresholds: Performance >= 90 on desktop and >= 80 on mobile; Accessibility >= 95;
 * Best practices >= 95; LCP <= 2.5 s on the landing (desktop). Exits 1 if any page misses one.
 * (The e2e suite's own LCP stopwatch is quarantined: beside another worker it measured that
 * worker's load. See tests/e2e/QUARANTINE.md.)
 *
 * Signed-in pages need a session (httpOnly cookies), so Chromium is launched by Playwright
 * with a remote-debugging port and a persistent profile; the page signs in as a seeded demo
 * user first ("Try demo": POST /api/auth/demo-login), then Lighthouse audits in the same
 * profile with storage reset disabled.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import lighthouse from "lighthouse";
import desktopConfig from "lighthouse/core/config/desktop-config.js";

const BASE = (process.env.BASE ?? "http://127.0.0.1:8018").replace(/\/+$/, "");
const PORT = Number(process.env.LH_PORT ?? 9223);
const PAGES = [
  { path: "/", persona: null },
  { path: "/home", persona: "asha" },
  { path: "/officer/queue", persona: "rohan" },
];
const MIN = { mobile: { performance: 80 }, desktop: { performance: 90 }, accessibility: 95, "best-practices": 95 };
const CATEGORIES = ["performance", "accessibility", "best-practices"];
/** LCP budget (ms) per page and form factor: Core Web Vitals "good". */
const MAX_LCP_MS = { "/": { desktop: 2500 } };

const MEASURE_TIMEOUT_MS = 90_000;
const profile = mkdtempSync(join(tmpdir(), "cs-lh-"));
const launchOptions = {
  headless: true,
  channel: process.env.LH_BROWSER_CHANNEL,
  args: [`--remote-debugging-port=${PORT}`],
};
let context = await chromium.launchPersistentContext(profile, launchOptions);

async function resetContext() {
  await context.close().catch(() => undefined);
  context = await chromium.launchPersistentContext(profile, launchOptions);
}

/** Sign in as the page's demo user (or sign out) in a throwaway tab. */
async function prepareSession(persona) {
  const tab = await context.newPage();
  // Any same-origin document will do. Chrome sometimes aborts a navigation (net::ERR_ABORTED)
  // in the persistent profile right after a Lighthouse run, so retry and fall back.
  let opened = false;
  for (const path of ["/api/health", "/favicon.svg", "/api/health", "/"]) {
    try {
      await tab.goto(`${BASE}${path}`, { waitUntil: "commit" });
      opened = true;
      break;
    } catch {
      await tab.waitForTimeout(500);
    }
  }
  if (!opened) throw new Error(`could not open ${BASE} to prepare the session`);
  const ok = await tab.evaluate(async (who) => {
    localStorage.clear();
    localStorage.setItem("creditsetu-tour", "1");
    localStorage.setItem("creditsetu-onboarded", "1");
    const res = who
      ? await fetch("/api/auth/demo-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ persona: who }) })
      : await fetch("/api/auth/logout", { method: "POST" });
    return res.ok;
  }, persona);
  await tab.close();
  if (!ok) throw new Error(`could not ${persona ? `sign in as ${persona}` : "sign out"} at ${BASE}`);
}

/** One Lighthouse run; the page's session is already in the persistent profile. */
async function measure(path, formFactor) {
  const flags = {
    port: PORT,
    output: "json",
    logLevel: "error",
    onlyCategories: CATEGORIES,
    disableStorageReset: true,
    maxWaitForLoad: 60_000,
  };
  let timer;
  try {
    const runner = await Promise.race([
      lighthouse(`${BASE}${path}`, flags, formFactor === "desktop" ? desktopConfig : undefined),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Lighthouse timed out after ${MEASURE_TIMEOUT_MS / 1000}s`)), MEASURE_TIMEOUT_MS);
      }),
    ]);
    return runner.lhr;
  } finally {
    clearTimeout(timer);
  }
}

/** On a busy runner Lighthouse occasionally fails to attach or navigate and returns a report
 *  with no audits at all. That is a measurement failure, not a slow page, so retry once
 *  (the same policy Playwright applies to a flaky test) and name the reason if it recurs. */
function measurementError(lhr, path) {
  if (lhr.runtimeError) return `${lhr.runtimeError.code}: ${lhr.runtimeError.message}`;
  if (lhr.finalDisplayedUrl && new URL(lhr.finalDisplayedUrl).pathname !== path) return `audited ${new URL(lhr.finalDisplayedUrl).pathname} instead of ${path}`;
  if (!lhr.categories || Object.keys(lhr.audits ?? {}).length === 0) return "no audits were produced";
  return null;
}

async function measureOnce(path, formFactor) {
  try {
    const lhr = await measure(path, formFactor);
    return { lhr, problem: measurementError(lhr, path) };
  } catch (err) {
    return { lhr: {}, problem: err instanceof Error ? err.message : String(err) };
  }
}

const results = [];
try {
  for (const formFactor of ["mobile", "desktop"]) {
    for (const page of PAGES) {
      await prepareSession(page.persona);
      let { lhr, problem } = await measureOnce(page.path, formFactor);
      if (problem) {
        console.log(`        ${formFactor} ${page.path}: Lighthouse could not measure the page (${problem}); retrying once`);
        await resetContext();
        await new Promise((resolve) => setTimeout(resolve, 2000));
        await prepareSession(page.persona);
        ({ lhr, problem } = await measureOnce(page.path, formFactor));
      }

      // Performance varies run to run on a shared CI machine (the same page has scored 79 and 90 on
      // consecutive runs). If the first run is below the bar, measure twice more and judge the
      // median of the three: the threshold is unchanged, one slow run no longer fails the job.
      const perfOf = (r) => Math.round((r.categories?.performance?.score ?? 0) * 100);
      if (!problem && perfOf(lhr) < MIN[formFactor].performance) {
        const runs = [lhr];
        for (let extra = 0; extra < 2; extra += 1) {
          await prepareSession(page.persona);
          const again = await measureOnce(page.path, formFactor);
          if (!again.problem) runs.push(again.lhr);
        }
        runs.sort((x, y) => perfOf(x) - perfOf(y));
        console.log(`        ${formFactor} ${page.path}: performance ${runs.map(perfOf).join(", ")} over ${runs.length} runs; judging the median`);
        lhr = runs[Math.floor(runs.length / 2)];
      }

      const scores = Object.fromEntries(CATEGORIES.map((c) => [c, Math.round((lhr.categories?.[c]?.score ?? 0) * 100)]));
      const audits = {
        lcp: lhr.audits?.["largest-contentful-paint"]?.displayValue,
        tbt: lhr.audits?.["total-blocking-time"]?.displayValue,
        cls: lhr.audits?.["cumulative-layout-shift"]?.displayValue,
      };
      const failed = problem
        ? [`measurement failed (${problem})`]
        : [
            scores.performance < MIN[formFactor].performance ? `performance ${scores.performance} < ${MIN[formFactor].performance}` : null,
            scores.accessibility < MIN.accessibility ? `accessibility ${scores.accessibility} < ${MIN.accessibility}` : null,
            scores["best-practices"] < MIN["best-practices"] ? `best-practices ${scores["best-practices"]} < ${MIN["best-practices"]}` : null,
            lcpOver(page.path, formFactor, lhr),
          ].filter(Boolean);
      const failing = (cat) =>
        (lhr.categories?.[cat]?.auditRefs ?? [])
          .map((r) => lhr.audits[r.id])
          .filter((a) => a && a.score !== null && a.score < 1 && a.scoreDisplayMode !== "informative" && a.scoreDisplayMode !== "manual")
          .map((a) => a.id);
      results.push({
        path: page.path,
        formFactor,
        scores,
        audits,
        failed,
        runtimeError: problem,
        a11yIssues: failing("accessibility"),
        bpIssues: failing("best-practices"),
      });
      console.log(
        `${formFactor.padEnd(7)} ${page.path.padEnd(15)} perf ${String(scores.performance).padStart(3)}  a11y ${String(scores.accessibility).padStart(3)}  bp ${String(scores["best-practices"]).padStart(3)}   LCP ${audits.lcp ?? "-"}  TBT ${audits.tbt ?? "-"}  CLS ${audits.cls ?? "-"}${failed.length ? `   FAIL: ${failed.join("; ")}` : ""}`,
      );
      if (failed.length && !problem) console.log(`        a11y: ${failing("accessibility").join(", ") || "-"} | bp: ${failing("best-practices").join(", ") || "-"}`);
    }
  }
} finally {
  await context.close();
  // Windows can keep the closed browser's profile locked for a moment; a leftover temp folder
  // must not turn passing audits into exit 1.
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    console.warn(`could not remove the temporary profile ${profile}: ${error.code ?? error}`);
  }
}

function lcpOver(path, formFactor, lhr) {
  const max = MAX_LCP_MS[path]?.[formFactor];
  const ms = lhr.audits?.["largest-contentful-paint"]?.numericValue;
  return max && typeof ms === "number" && ms > max ? `LCP ${Math.round(ms)} ms > ${max} ms` : null;
}

const jsonAt = process.argv.indexOf("--json");
if (jsonAt > 0) writeFileSync(process.argv[jsonAt + 1], JSON.stringify({ base: BASE, thresholds: MIN, results }, null, 2));
const bad = results.filter((r) => r.failed.length);
if (bad.length) {
  console.error(`\n${bad.length} of ${results.length} Lighthouse runs below threshold`);
  process.exit(1);
}
console.log(`\nall ${results.length} Lighthouse runs meet the thresholds`);
