import AxeBuilder from "./axe";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route, e2eId, installAuthStub } from "./base";
import { freezePageTime, motionSettled } from "./motion-helpers";
import { MOTION } from "../../src/motion/tokens";

/**
 * Slice 19 research lab: /research/model (reliability scrubber, drift timeline), the Fairness
 * Lab, the claims register and the read-only audit ledger. Every API call is answered from
 * fixtures cut from the full outputs/results.json, so the numbers are the real ones.
 */

const FIXTURES = ["tests/e2e/fixtures", "frontend/tests/e2e/fixtures"]
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));
if (!FIXTURES) throw new Error(`fixtures folder not found from ${process.cwd()}`);
const fixture = <T,>(name: string): T => JSON.parse(readFileSync(resolve(FIXTURES!, name), "utf8")) as T;

type Json = Record<string, unknown>;
const MODEL_CARD = fixture<Json>("model-card.json");
const LAB = fixture<Json>("research-lab.json");
const CLAIMS = fixture<Json & { claims: Json[] }>("research-claims.json");
const PROVENANCE = fixture<Json>("research-provenance.json");

async function open(page: Page, path: string, opts: { source?: "full" | "quick"; offline?: boolean } = {}) {
  const source = opts.source ?? "full";
  await page.addInitScript(() => {
    localStorage.setItem("creditsetu-session", JSON.stringify({ name: "Dr. Meera Nair", role: "researcher" }));
    localStorage.removeItem("creditsetu-theme");
    localStorage.removeItem("creditsetu-density");
  });
  await page.route(/\/api\//, async (route: Route) => {
    if (opts.offline) return route.fulfill({ status: 503, json: { detail: "service unavailable" } });
    const p = new URL(route.request().url()).pathname;
    const file = source === "quick" ? "results_quick.json" : "results.json";
    if (p === "/api/model-card") return route.fulfill({ json: MODEL_CARD });
    if (p === "/api/research/results") return route.fulfill({ json: { ...LAB, source, meta: { ...(LAB.meta as Json), file, source } } });
    if (p === "/api/research/claims") return route.fulfill({ json: { ...CLAIMS, source, file } });
    if (p === "/api/research/provenance") return route.fulfill({ json: { ...PROVENANCE, source, file } });
    if (p === "/api/ledger/entries") {
      const entries = [1, 0].map((i) => ({
        table: "score_logs", id: i + 1, index: i, at: "2026-11-27T09:00:00Z", applicant_id: e2eId(9), reference: "DEMO-DASH", kind: "decision",
        decision: "REFER", summary: "REFER · P(repay) 74.9% · v", actor: null,
        prev_hash: i ? "a".repeat(64) : "0".repeat(64), row_hash: i ? "b".repeat(64) : "a".repeat(64),
      }));
      return route.fulfill({ json: { table: "score_logs", rows: 2, matched: 2, entries, next_before_id: null } });
    }
    if (p === "/api/ledger/verify") {
      return route.fulfill({ json: { ok: true, tables: { score_logs: { rows: 2, head: "b".repeat(64) } }, first_broken: null, anchor: null } });
    }
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
  await page.goto(path);
}

async function axe(page: Page) {
  await motionSettled(page);
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(blocking.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

// --- /research/model ----------------------------------------------------------------------
test("model: health row and the 'what does 70% mean?' scrubber read the real bins", async ({ page }) => {
  await open(page, "/research/model");
  await expect(page.getByRole("heading", { level: 1, name: "Model and calibration" })).toBeVisible();
  await expect(page.locator(".cs-sourcechip").first()).toHaveText("Source: full run · results.json");

  const health = page.locator("section.cs-health").first();
  await expect(health.getByText("Held-out AUC")).toBeVisible();
  await expect(health.getByText("0.622")).toBeVisible();

  const slider = page.getByRole("slider", { name: /What does this percentage mean/ });
  await expect(slider).toBeVisible();
  const start = Number(await slider.getAttribute("aria-valuenow"));
  const readout = page.locator(".cs-scrub__sentence");
  await expect(readout).toHaveText(/^When the model said about \d+%, [\d.]+% actually repaid: roughly \d+ in 10 \(n = [\d,]+\)\.$/);
  await expect(slider).toHaveAttribute("aria-valuetext", (await readout.textContent())!);

  // Keyboard: one band up.
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuenow", String(start + 1));

  // Drag: pointer down at the far left of the plot snaps to the lowest band.
  const hit = page.locator(".cs-scrub__hit");
  const box = (await hit.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 2, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(slider).toHaveAttribute("aria-valuenow", "0");
  await expect(page.locator(".cs-scrub__big")).toContainText("repaid");
});

test("model: the drift timeline plays, pauses, and alerts past the stated limit", async ({ page }) => {
  // Page time is under test control: each quarter shows for one 700 ms step, too short for
  // a busy runner to be sure of seeing it, and "pause holds" is checked in page time.
  await page.clock.install();
  await open(page, "/research/model");
  const drift = page.locator(".cs-drift");
  await expect(drift).toHaveAttribute("data-quarter", "2027Q4");
  await expect(drift.locator(".cs-chart__caption")).toContainText("5 of 15 quarters are over the ±3-pt limit.");

  // Scrub to 2027Q2: over the limit, the model over-predicts.
  const range = page.getByRole("slider", { name: "Quarter" });
  await range.fill("12");
  await expect(drift).toHaveAttribute("data-quarter", "2027Q2");
  const readout = drift.locator(".cs-drift__readout");
  await expect(readout).toHaveAttribute("data-alert", "true");
  await expect(readout).toContainText("Over the stated 3-pt limit: the model over-predicts repayment this quarter.");

  // A quarter inside the limit says so.
  await range.fill("10");
  await expect(readout).toHaveAttribute("data-alert", "false");
  await expect(readout).toContainText("Within the stated 3-pt limit.");

  // Play from the start steps one quarter at a time; pause holds.
  await range.fill("14");
  await freezePageTime(page);
  await page.getByRole("button", { name: "Play the timeline" }).click();
  await expect(drift).toHaveAttribute("data-quarter", "2024Q1");
  await expect(drift).toHaveAttribute("data-playing", "true");
  await page.clock.runFor(MOTION.step);
  await expect(drift).toHaveAttribute("data-quarter", "2024Q2");
  await page.clock.runFor(MOTION.step);
  await expect(drift).toHaveAttribute("data-quarter", "2024Q3");
  await page.getByRole("button", { name: "Pause the timeline" }).click();
  await expect(drift).toHaveAttribute("data-playing", "false");
  // Playing, this much page time would have stepped three more quarters.
  await page.clock.runFor(MOTION.step * 3);
  await expect(drift).toHaveAttribute("data-quarter", "2024Q3");
  await expect(drift).toHaveAttribute("data-playing", "false");
});

test("model: every panel keeps its 'What this means' and 'does NOT show'; provenance is listed", async ({ page }) => {
  await open(page, "/research/model");
  for (const title of ["Model card", "Does a 70% prediction really repay 70% of the time?", "Calibration over time"]) {
    const panel = page.locator(".cs-tpanel", { has: page.getByRole("heading", { name: title }) });
    await expect(panel.getByText("What this means:")).toBeVisible();
    await expect(panel.getByText("What this does NOT show:").first()).toBeVisible();
  }
  const prov = page.locator(".cs-provenance");
  await expect(prov.locator("[data-synthetic]")).toContainText("Synthetic data.");
  await expect(prov).toContainText("0.125 log-odds / year worsening");
  await expect(prov).toContainText("1000, 1001, 1002, 1003, 1004");
  await expect(prov).toContainText("Statlog German credit");
  await axe(page);
});

test("model: technical mode reveals the model card technical table", async ({ page }) => {
  await open(page, "/research/model");
  await page.getByRole("button", { name: "Technical" }).click();
  await expect(page.getByRole("rowheader", { name: "Family / calibration" })).toBeVisible();
  await expect(page.getByText("2026-10-11 → 2027-12-30")).toBeVisible();
});

// --- /research/fairness -------------------------------------------------------------------
test("fairness lab: switching worlds moves the DP / EOD / CAL bars", async ({ page }) => {
  await open(page, "/research/fairness");
  await expect(page.getByRole("heading", { level: 1, name: "Fairness lab" })).toBeVisible();
  const dp = page.locator('.cs-gapbars__row[data-metric="dp"]');
  await expect(page.getByRole("button", { name: /Measurement bias/ })).toHaveAttribute("aria-pressed", "true");
  await expect(dp).toHaveAttribute("data-value", "-0.1046");
  await expect(dp.locator(".cs-gapbars__value")).toHaveText("−0.105");

  await page.getByRole("button", { name: /No disparity/ }).click();
  await expect(dp).toHaveAttribute("data-value", "-0.0017");
  // The bar animates by transform to the new value (no geometry change).
  await expect
    .poll(async () => dp.locator(".cs-gapbars__bar").evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a))
    .toBeGreaterThan(-0.02);
  await expect(dp.locator(".cs-gapbars__bar")).not.toHaveClass(/--over/);
});

test("fairness lab: the frozen rule replays step by step", async ({ page }) => {
  // Page time is under test control: each step shows for 700 ms, too short for a busy runner
  // to be sure of seeing the first one.
  await page.clock.install();
  await open(page, "/research/fairness");
  const replay = page.locator(".cs-replay");
  await expect(replay.locator('[data-step="dp"]')).toHaveText(
    /\|DP\| = 0\.106 > 0\.05 and its 95% CI \[−0\.117, −0\.097\] excludes 0 \(p < 0\.05\), so DP flags\./,
  );
  await expect(replay.locator('[data-step="verdict"]')).toContainText("Verdict: indirect (indirect takes precedence over disparity). The oracle expected “indirect”: match.");
  await expect(replay).toContainText("Indirect ×3, Disparity ×2 · matched the oracle in 60% of runs.");

  await freezePageTime(page);
  await page.getByRole("button", { name: "Replay the rule" }).click();
  await expect(replay).toHaveAttribute("data-shown", "0");
  for (const shown of ["1", "2", "3", "4", "5"]) {
    await page.clock.runFor(MOTION.step);
    await expect(replay).toHaveAttribute("data-shown", shown);
  }

  await page.getByRole("button", { name: /No disparity/ }).click();
  await expect(replay.locator('[data-fires="true"]')).toHaveCount(0);
  await expect(replay.locator('[data-step="verdict"]')).toContainText("Verdict: none. The oracle expected “none”: match.");
});

test("fairness lab: M0 / M1 / M2 show the trade-off in the approved rural default rate", async ({ page }) => {
  await open(page, "/research/fairness");
  await page.getByRole("button", { name: /Real outcome gap/ }).click();
  const kpi = page.getByTestId("rural-default");
  const m0 = await kpi.textContent();
  const methods = page.getByRole("group", { name: "Mitigation method" });
  await methods.getByRole("button", { name: /M2/ }).click();
  await expect(kpi).not.toHaveText(m0!);
  await expect(page.locator(".cs-mitig__hero .cs-caption")).toHaveText(/^\+[\d.]+ pts vs no mitigation \(mean of 10 seeds\)\.$/); // MIT-4
  await expect(page.locator(".cs-mitig")).toHaveAttribute("data-method", "M2_equal_opportunity_thresholds");
  await expect(page.getByText("Expectations stated before running")).toBeVisible();

  await page.getByRole("button", { name: /Compensating proxy/ }).click();
  await expect(page.locator('[data-mitigation="not-run"]')).toBeVisible();

  for (const title of ["Audit gaps", "The flag rule, replayed", "Mitigation trade-off", "Recourse coverage by group"]) {
    const panel = page.locator(".cs-tpanel", { has: page.getByRole("heading", { name: title }) });
    await expect(panel.getByText("What this means:")).toBeVisible();
    await expect(panel.getByText("What this does NOT show:").first()).toBeVisible();
  }
  await axe(page);
});

// --- /research/claims ---------------------------------------------------------------------
test("claims: 34/34 ring with its source, strand filters, evidence and code location", async ({ page }) => {
  await open(page, "/research/claims");
  await expect(page.getByRole("heading", { level: 1, name: "Claims register" })).toBeVisible();
  const ring = page.locator(".cs-claims__top .cs-ring");
  await expect(ring).toHaveAttribute("aria-label", "Claims verified: 34 of 34");
  await expect(ring).toContainText("34/34");
  await expect(page.locator(".cs-claims__source")).toHaveText("Checked against the full run (results.json).");
  await expect(page.locator(".cs-claimcard")).toHaveCount(34);
  await expect(page.locator('[data-verdict="Verified"]')).toHaveCount(34);
  await expect(page.getByText(/^(PASS|FAIL)$/)).toHaveCount(0);

  const strands = page.getByRole("group", { name: "Filter by strand" });
  await strands.getByRole("button", { name: /^D · Fairness audit/ }).click();
  await expect(page.locator(".cs-claimcard")).toHaveCount(3);
  await strands.getByRole("button", { name: /^E · Explanations/ }).click();
  await expect(page.locator(".cs-claimcard")).toHaveCount(2);
  await strands.getByRole("button", { name: /^All/ }).click();

  await page.locator('[data-claim="AUD-2"]').click();
  const drawer = page.getByRole("dialog", { name: /AUD-2/ });
  await expect(drawer).toBeVisible();
  await expect(drawer.locator(".cs-claimdetail__evidence")).not.toBeEmpty();
  await expect(drawer.locator(".cs-claimdetail__loc")).toContainText(/src\/claims\.py:\d+ · c_\w+\(\)/);
  await expect(drawer.locator(".cs-claimdetail__src")).toContainText("def c_");
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
});

test("a quick run is flagged on every lab page; the full run is not", async ({ page }) => {
  await open(page, "/research/claims", { source: "quick" });
  await expect(page.getByTestId("quick-run-chip")).toHaveText("Quick run, under-powered");
  await expect(page.locator(".cs-claims__source")).toContainText("quick");
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await installAuthStub(page);                      // unrouteAll removed the session stub too
  await open(page, "/research/model");
  await expect(page.getByRole("heading", { level: 1, name: "Model and calibration" })).toBeVisible();
  await expect(page.getByTestId("quick-run-chip")).toHaveCount(0);
});

// --- /research/audit ----------------------------------------------------------------------
test("audit: the shared ledger viewer, read-only for researchers", async ({ page }) => {
  await open(page, "/research/audit");
  await expect(page.getByRole("heading", { level: 1, name: "Audit ledger" })).toBeVisible();
  await expect(page.locator('[data-readonly="true"]')).toHaveText("Read only");
  await expect(page.locator(".cs-chain__item")).toHaveCount(2);
  await expect(page.locator('a[href*="/officer/"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Verify ledger" }).click();
  await expect(page.locator('[data-verify="ok"]')).toBeVisible();
  await axe(page);
});

test("without a backend every lab page degrades to a readable state", async ({ page }) => {
  await open(page, "/research/model", { offline: true });
  await expect(page.getByRole("heading", { level: 1, name: "Model and calibration" })).toBeVisible();
  await expect(page.getByText("The model card did not load")).toBeVisible();
  await expect(page.getByText("Quarterly calibration timeline unavailable.", { exact: false })).toBeVisible();
  await expect(page.getByText("Provenance is unavailable", { exact: false })).toBeVisible();
  await page.goto("/research/fairness");
  await expect(page.getByText("The oracle results are unavailable", { exact: false })).toBeVisible();
  await page.goto("/research/claims");
  await expect(page.getByText("The claims register is unavailable", { exact: false })).toBeVisible();
});
