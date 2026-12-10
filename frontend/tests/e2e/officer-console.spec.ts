import AxeBuilder from "./axe";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route, e2eId, e2eNum } from "./base";
import { MOTION_ON, motionSettled } from "./motion-helpers";

/**
 * Slice 18 officer console: the live overview (SSE stubbed), the virtualised queue with live
 * inserts, saved views, bulk actions with an honest 10 s undo, review mode, the case pane's
 * neighbours, compare, and the audit chain with verification and JSONL export. Every API call
 * is answered here, so the assertions are deterministic.
 */

const FIXTURES = ["tests/e2e/fixtures", "frontend/tests/e2e/fixtures"]
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));
if (!FIXTURES) throw new Error(`fixtures folder not found from ${process.cwd()}`);
const fixture = <T,>(name: string): T => JSON.parse(readFileSync(resolve(FIXTURES!, name), "utf8")) as T;

type Json = Record<string, unknown>;
const APPLICANTS = fixture<Json[]>("applicants.json");
const APPLICANT = fixture<Json & { history: Json[] }>("applicant.json");
const MODEL_CARD = fixture<Json>("model-card.json");

const THRESHOLDS = { approve: 0.7566, refer: 0.7491 };
const bands = (counts: number[]) =>
  [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((lo, i) => ({
    label: `${lo.toFixed(1)}-${(lo + 0.1).toFixed(1)}`,
    lo,
    hi: Number((lo + 0.1).toFixed(1)),
    count: counts[i],
  }));
const SUMMARY = {
  generated_at: "2026-11-27T09:00:00Z",
  total_applicants: 9,
  total_scores: 10,
  simulation_scores: 0,
  pending_refers: 3,
  approval_rate: 4 / 9,
  median_decision_hours: 3.4,
  model_version: "cs-v2-isotonic-crossfit-bef6533e-241df2",
  model_versions: 1,
  drift: false,
  thresholds: THRESHOLDS,
  bands: bands([0, 0, 0, 0, 1, 0, 1, 2, 4, 1]),
};
const SUMMARY_AFTER = { ...SUMMARY, total_applicants: 11, total_scores: 12, simulation_scores: 2, pending_refers: 4, bands: bands([0, 0, 0, 0, 1, 0, 1, 3, 5, 1]) };

const ATTENTION = {
  generated_at: "2026-11-27T09:00:00Z",
  older_than_hours: 24,
  pending_refers: 3,
  aged_refers: 2,
  ageing: [
    { label: "Under 4 h", lo_hours: 0, hi_hours: 4, count: 1 },
    { label: "4–24 h", lo_hours: 4, hi_hours: 24, count: 0 },
    { label: "1–3 days", lo_hours: 24, hi_hours: 72, count: 1 },
    { label: "Over 3 days", lo_hours: 72, hi_hours: null, count: 1 },
  ],
  items: [
    { applicant_id: e2eId(6), reference: null, why: "escalated", since: "2026-11-27T08:00:00Z", hours: 1, detail: "Needs senior review: conflicting signals in the inputs" },
    { applicant_id: e2eId(9), reference: "DEMO-DASH", why: "review_request", since: "2026-11-27T07:00:00Z", hours: 2, detail: "Please check my GST months." },
    { applicant_id: e2eId(4), reference: "DEMO-REFER-1", why: "aged_refer", since: "2026-11-23T09:00:00Z", hours: 96, detail: null },
  ],
};

const decision = (id: number, applicant: number, ref: string, d: string, p: number, source = "simulation") =>
  `id: ${id}\nevent: decision\ndata: ${JSON.stringify({
    score_id: id, applicant_id: e2eId(applicant), reference: ref, decision: d, probability: p,
    model_version: SUMMARY.model_version, scored_at: "2026-11-27T09:00:0" + (id % 10) + "Z", source,
  })}\n\n`;
const summaryFrame = (id: number, data: Json) => `id: ${id}\nevent: summary\ndata: ${JSON.stringify(data)}\n\n`;

interface Stub {
  stream?: string;
  applicants?: Json[];
  simEnabled?: boolean;
  overrides: Json[];
  notes: Json[];
  simCalls: string[];
  summaryCalls: number;
  verify?: Json;
  entries?: Json[];
  ledgerQueries: string[];
}

function ledgerRow(table: string, index: number, kind = "decision"): Json {
  const h = (n: number) => (n < 0 ? "0".repeat(64) : `${n}`.padStart(4, "0").repeat(16));
  return {
    table, id: index + 1, index, at: `2026-11-2${index % 7}T09:00:00Z`, applicant_id: e2eId(9), reference: "DEMO-DASH",
    kind, decision: "REFER", summary: `REFER · P(repay) 74.9% · ${SUMMARY.model_version}`, actor: null,
    prev_hash: h(index - 1), row_hash: h(index),
  };
}

function detailFor(id: number): Json {
  if (id !== 5) return JSON.parse(JSON.stringify(APPLICANT));
  const b = JSON.parse(JSON.stringify(APPLICANT)) as Json & { history: Array<Json & { explanation: { contributions: Json[]; margin: number } }> };
  b.applicant_id = 5;
  b.reference = "DEMO-B";
  const last = b.history[b.history.length - 1];
  last.decision = "APPROVE";
  last.probability = 0.81;
  for (const c of last.explanation.contributions) {
    if (c.feature === "transaction_frequency") Object.assign(c, { value: 25, shap: 0.4, effect: "raises" });
    if (c.feature === "business_vintage_months") Object.assign(c, { value: 48, shap: 0.1, effect: "raises" });
  }
  last.explanation.margin = 1.3169633150100708 + last.explanation.contributions.reduce((s, c) => s + (c.shap as number), 0);
  return b;
}

async function stub(page: Page, patch: Partial<Stub> = {}): Promise<Stub> {
  const state: Stub = { overrides: [], notes: [], simCalls: [], summaryCalls: 0, ledgerQueries: [], simEnabled: true, ...patch };
  let simRunning = false;
  await page.route(/\/api\//, async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });

    if (path === "/api/stream/decisions") {
      return state.stream
        ? route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream" }, body: `retry: 60000\n\n${state.stream}` })
        : route.fulfill({ status: 503, body: "" });
    }
    if (path === "/api/applicants") return json(state.applicants ?? APPLICANTS);
    if (path === "/api/portfolio/summary") {
      state.summaryCalls += 1;
      return json(state.summaryCalls > 1 && state.stream ? SUMMARY_AFTER : SUMMARY);
    }
    if (path === "/api/officer/attention") return json(ATTENTION);
    if (path === "/api/audit") {
      return json([
        { kind: "decision", ref: "score-10", applicant_id: e2eId(9), reference: "DEMO-DASH", at: "2026-11-27T08:59:00Z", decision: "REFER", probability: 0.7488, model_version: "v", thresholds: THRESHOLDS, reason: null, actor: null, source: "live" },
      ]);
    }
    if (path === "/api/model-card") return json(MODEL_CARD);
    if (path === "/api/research/claims") return json({ source: "quick", file: "results_quick.json", claims: [] });
    if (path === "/api/research/results") return json({ source: "quick" });
    if (path.startsWith("/api/sim/")) {
      const verb = path.split("/").pop()!;
      if (verb !== "status") state.simCalls.push(verb);
      if (!state.simEnabled && verb !== "status") return json({ detail: "Simulator disabled; set LIVE_SIM=1" }, 403);
      if (verb === "start") simRunning = true;
      if (verb === "stop") simRunning = false;
      return json({ enabled: !!state.simEnabled, running: simRunning, seed: 7, interval_s: 1.5, emitted: simRunning ? 3 : 0, started_at: null, max_events: null });
    }
    if (/^\/api\/applicants\/[0-9A-Z]+\/override$/.test(path) && method === "POST") {
      const body = { ...(route.request().postDataJSON() as Json), id: Number(path.split("/")[3]), at: Date.now() };
      state.overrides.push(body);
      return json({ id: 100 + state.overrides.length, applicant_id: body.id, created_at: new Date().toISOString(), actor: "officer", kind: "override", decision: body.decision, reason: body.reason, model_version: "v", thresholds: THRESHOLDS, detail: {} });
    }
    if (/^\/api\/applicants\/[0-9A-Z]+\/note$/.test(path) && method === "POST") {
      const body = { ...(route.request().postDataJSON() as Json), id: Number(path.split("/")[3]), at: Date.now() };
      state.notes.push(body);
      return json({ id: 200 + state.notes.length, applicant_id: body.id, created_at: new Date().toISOString(), actor: "officer", kind: "note", decision: null, reason: body.reason, model_version: "v", thresholds: THRESHOLDS, detail: { action: body.action } }, 201);
    }
    if (/^\/api\/applicants\/[0-9A-Z]+\/access$/.test(path)) return json({}, 201);
    if (/^\/api\/applicants\/[0-9A-Z]+$/.test(path)) return json(detailFor(e2eNum(path.split("/").pop() ?? "")));
    if (path === "/api/constellation") {
      return json({
        note: "similarity map, not a risk map", model_version: "v", features: [], explained_variance_ratio: [0.4, 0.2], components: [], n_train: 8000,
        points: Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, x: Math.cos(i) * 3, y: Math.sin(i * 1.3) * 2, p: 0.5, band: ["APPROVE", "REFER", "REJECT"][i % 3] })),
      });
    }
    if (path === "/api/whatif") {
      return json({
        probability: 0.75, decision: "REFER", thresholds: THRESHOLDS, top_contributions: [], position: [0.2, 0.1],
        neighbours: Array.from({ length: 5 }, (_, i) => ({
          id: `n${i}`, distance: 0.1 * (i + 1), x: 0.2 + i * 0.2, y: 0.1 - i * 0.15, p: 0.7, band: i % 2 ? "APPROVE" : "REFER",
          deltas: [{ feature: "transaction_frequency", label: "Transaction frequency", applicant: 3, neighbour: 3 + i, delta: i }],
        })),
      });
    }
    if (path === "/api/ledger/entries") {
      state.ledgerQueries.push(url.search);
      const table = url.searchParams.get("table") ?? "score_logs";
      const entries = (state.entries ?? Array.from({ length: 5 }, (_, i) => ledgerRow("score_logs", 4 - i))).map((e) => ({ ...e, table }));
      return json({ table, rows: entries.length, matched: entries.length, entries, next_before_id: null });
    }
    if (path === "/api/ledger/verify") {
      return json(
        state.verify ?? {
          ok: true,
          tables: { score_logs: { rows: 5, head: "0004".repeat(16) }, audit_events: { rows: 0, head: "0".repeat(64) }, consent_events: { rows: 0, head: "0".repeat(64) }, case_events: { rows: 0, head: "0".repeat(64) } },
          first_broken: null,
          anchor: null,
        },
      );
    }
    if (path === "/api/ledger/export.jsonl") {
      return route.fulfill({
        status: 200,
        headers: { "Content-Type": "application/x-ndjson", "Content-Disposition": 'attachment; filename="creditsetu-ledger-score_logs.jsonl"' },
        body: [0, 1].map((i) => JSON.stringify({ table: "score_logs", id: i + 1, index: i, row_hash: "ab".repeat(32) })).join("\n") + "\n",
      });
    }
    return json({ detail: "not stubbed" }, 404);
  });
  await page.addInitScript(() => {
    localStorage.setItem("creditsetu-session", JSON.stringify({ name: "Rohan Iyer", role: "officer" }));
    localStorage.removeItem("creditsetu-theme");
  });
  return state;
}

async function axe(page: Page) {
  await motionSettled(page);
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(blocking.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

// --- overview --------------------------------------------------------------------------
test("overview: the live feed inserts streamed decisions and the bands update", async ({ page }) => {
  await stub(page, {
    stream:
      summaryFrame(1, SUMMARY) +
      decision(101, 21, "SIM-7-1", "APPROVE", 0.83) +
      decision(102, 22, "SIM-7-2", "REFER", 0.751) +
      summaryFrame(103, { ...SUMMARY_AFTER, simulation_running: true }),
  });
  await page.goto("/officer/overview");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();

  const feed = page.getByRole("list", { name: "Decision feed" });
  await expect(feed.locator('[data-key="score-102"]')).toBeVisible();
  await expect(feed.locator("li").first()).toHaveAttribute("data-key", "score-102"); // newest first
  await expect(feed.locator('[data-key="score-101"]')).toContainText("SIM-7-1");
  await expect(feed.locator('[data-key="score-101"]')).toContainText("simulation");
  await expect(feed.locator('[data-key="score-10"]')).toBeVisible(); // seeded from /api/audit

  // The histogram re-reads the summary after the stream: the 0.8 band grows from 4 to 5.
  await expect(page.locator('.cs-livehist__col[data-band="0.8-0.9"]')).toHaveAttribute("data-count", "5");
  await expect(page.locator('[data-kpi="Decisions written"]')).toContainText("12");

  // Ageing, needs attention, model health.
  await expect(page.locator(".cs-overview__overdue")).toHaveText("2 older than 24 h");
  await expect(page.locator(".cs-ageing__row--overdue")).toHaveCount(2);
  const attention = page.locator(".cs-attention__item");
  await expect(attention).toHaveCount(3);
  await expect(attention.first()).toHaveAttribute("data-why", "escalated");
  await expect(attention.nth(2)).toContainText("Refer waiting · 4 d");
  await expect(page.locator(".cs-overview__health")).toContainText("Stable");
  await axe(page);
});

test("overview: the simulation switch starts and stops the simulator", async ({ page }) => {
  const state = await stub(page);
  await page.goto("/officer/overview");
  const sim = page.getByRole("switch", { name: /Simulation/ });
  await expect(sim).toBeEnabled();
  await sim.focus();
  await page.keyboard.press("Space");
  await expect(sim).toBeChecked();
  await expect(page.locator(".cs-overview__sim")).toContainText("3 synthetic decisions written");
  await page.keyboard.press("Space");
  await expect(sim).not.toBeChecked();
  expect(state.simCalls).toEqual(["start", "stop"]);
});

test("overview: with LIVE_SIM off the switch is disabled and says why", async ({ page }) => {
  await stub(page, { simEnabled: false });
  await page.goto("/officer/overview");
  await expect(page.getByRole("switch", { name: /Simulation/ })).toBeDisabled();
  await expect(page.locator(".cs-overview__sim")).toContainText("LIVE_SIM=1");
});

// --- queue ------------------------------------------------------------------------------
const queueRows = (page: Page) => page.locator(".cs-queue__list tbody tr[data-row]");

test("queue: 10k rows are virtualised and the keyboard still reaches the end", async ({ page }) => {
  const many = Array.from({ length: 10_000 }, (_, i) => ({
    applicant_id: e2eId(i + 1), reference: `BULK-${i + 1}`, created_at: "2026-11-27T08:00:00Z", source: "simulation", n_scores: 1,
    latest: { score_id: i + 1, scored_at: "2026-11-27T08:00:00Z", model_version: "v", probability: 0.5 + (i % 50) / 100, decision: i % 3 ? "APPROVE" : "REFER", recourse_status: "found", source: "simulation" },
  }));
  await stub(page, { applicants: many });
  await page.goto("/officer/queue");
  await expect(page.locator(".cs-queue__hints")).toContainText("10000 of 10000 cases");
  const wrap = page.locator(".cs-queue__list .cs-table-wrap");
  await expect(wrap).toHaveAttribute("data-virtual", "true");
  await expect(page.locator(".cs-queue__list table")).toHaveAttribute("aria-rowcount", "10001");
  expect(await queueRows(page).count()).toBeLessThan(80);

  await wrap.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(page.locator('.cs-queue__list tr[aria-rowindex="10001"]')).toBeVisible();
  expect(await queueRows(page).count()).toBeLessThan(80);

  // Back to the top, then j walks the cursor and the window follows it.
  await wrap.evaluate((el) => (el.scrollTop = 0));
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  for (let i = 0; i < 30; i += 1) await page.keyboard.press("j");
  await expect(page.locator('.cs-queue__list tr[aria-selected="true"]')).toHaveAttribute("aria-rowindex", "32");
  // The cursor row sits inside the table's scroll box (the page itself does not scroll). The
  // table scrolls in an effect after the selection renders: retry until it has.
  const inBox = () =>
    page.evaluate(() => {
      const box = document.querySelector(".cs-queue__list .cs-table-wrap")?.getBoundingClientRect();
      // Mid-scroll the window may not have rendered the cursor row yet.
      const row = document.querySelector('.cs-queue__list tr[aria-selected="true"]')?.getBoundingClientRect();
      return !!box && !!row && row.top >= box.top - 1 && row.bottom <= box.bottom + 1;
    });
  await expect.poll(inBox).toBe(true);
});

test("queue: a streamed decision slides in highlighted", async ({ page }) => {
  await stub(page, { stream: summaryFrame(1, SUMMARY) + decision(301, 77, "LIVE-NEW", "REFER", 0.70, "live") });
  await page.goto("/officer/queue");
  const row = page.locator(`.cs-queue__list tr[data-row="${e2eId(77)}"]`);
  await expect(row).toBeVisible();
  await expect(row).toHaveClass(/cs-table__row--fresh/);
  await expect(row).toContainText("LIVE-NEW");
  await expect(row).not.toHaveClass(/cs-table__row--fresh/, { timeout: 6_000 }); // the highlight fades
});

test("queue: saved views keep a filter and a search across visits", async ({ page }) => {
  await stub(page);
  await page.goto("/officer/queue");
  await expect(queueRows(page).first()).toBeVisible();
  await page.getByRole("group", { name: "Filter by decision" }).getByRole("button", { name: /^Refer/ }).click();
  await page.getByRole("searchbox", { name: "Search queue by reference or ID" }).fill("demo");
  await page.getByRole("button", { name: "Save view" }).click();
  const name = page.getByRole("textbox", { name: "Name this view" });
  await name.fill("Demo refers");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Demo refers", exact: true })).toHaveAttribute("aria-pressed", "true");

  await page.reload();
  await expect(queueRows(page).first()).toBeVisible();
  const view = page.getByRole("button", { name: "Demo refers", exact: true });
  await expect(view).toHaveAttribute("aria-pressed", "false");
  await view.click();
  await expect(page.getByRole("searchbox", { name: "Search queue by reference or ID" })).toHaveValue("demo");
  await expect(page.locator(".cs-queue__hints")).toContainText("2 of 9 cases");
  await page.getByRole("button", { name: "Delete saved view Demo refers" }).click();
  await expect(page.getByRole("button", { name: "Demo refers", exact: true })).toHaveCount(0);
});

test("queue: bulk actions need a reason and write nothing until the 10 s undo closes", async ({ page }) => {
  const UNDO_MS = 10_000; // src/components/officer/useDeferredActions.ts
  // The page's clock is under test control: the undo window is measured in page time, not by
  // sleeping (a wall-clock sleep on a loaded runner says nothing about the page's timers).
  await page.clock.install();
  const state = await stub(page);
  await page.goto("/officer/queue");
  await expect(queueRows(page).first()).toBeVisible();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("x");
  await page.keyboard.press("j");
  await page.keyboard.press("x");
  const bulk = page.getByRole("group", { name: "Bulk actions" });
  await expect(bulk).toContainText("2 picked");

  await bulk.getByRole("button", { name: "Approve" }).click();
  const picker = page.getByRole("group", { name: "Approve 2 cases: choose a reason" });
  await expect(picker).toBeVisible();
  await page.keyboard.press("1");
  const toast = page.locator(".cs-undo .cs-toast");
  await expect(toast).toContainText("Approve 2 cases · saves in");
  await expect(page.locator('[data-acted="approve"]')).toHaveCount(2);
  // Most of the window passes: still nothing written.
  await page.clock.runFor(UNDO_MS - 1_000);
  expect(state.overrides).toHaveLength(0);
  await toast.getByRole("button", { name: /Undo/ }).click();
  await expect(toast).toHaveCount(0);
  await expect(page.locator("[data-acted]")).toHaveCount(0);

  // Again, and let the window close: both overrides are written with the template text.
  await page.keyboard.press("x");
  await page.keyboard.press("k");
  await page.keyboard.press("x");
  await bulk.getByRole("button", { name: "Decline" }).click();
  await page.getByRole("button", { name: /Repayment capacity below policy/ }).click();
  await expect(toast).toContainText("Decline 2 cases · saves in");
  await page.clock.runFor(UNDO_MS - 1_000);
  expect(state.overrides).toHaveLength(0);
  await page.clock.runFor(1_000);
  await expect.poll(() => state.overrides.length).toBe(2);
  expect(state.overrides.map((o) => o.decision)).toEqual(["REJECT", "REJECT"]);
  expect(state.overrides[0].reason).toBe("Repayment capacity below policy after manual review");
});

// --- review mode ------------------------------------------------------------------------
test("review mode: j/k, 1/2/3 with a reason template, u undoes, the ring tracks the backlog", async ({ page }) => {
  // The page's clock is under test control: the undo window is measured in page time, not by
  // sleeping (a wall-clock sleep on a loaded runner says nothing about the page's timers).
  await page.clock.install();
  const state = await stub(page);
  await page.goto("/officer/queue");
  await expect(queueRows(page).first()).toBeVisible();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("r");

  const review = page.getByRole("dialog", { name: "Review mode" });
  await expect(review).toBeVisible();
  await expect(review.locator(".cs-demo-strip")).toBeVisible(); // the synthetic strip stays
  const ring = review.locator(".cs-ring");
  await expect(ring).toHaveAttribute("data-total", "3");
  await expect(ring).toHaveAttribute("data-done", "0");
  await expect(review.locator(".cs-review__pos")).toHaveText("Case 1 of 3");
  await page.keyboard.press("j");
  await expect(review.locator(".cs-review__pos")).toHaveText("Case 2 of 3");
  await page.keyboard.press("k");
  await expect(review.locator(".cs-review__pos")).toHaveText("Case 1 of 3");
  // Moving between cases crossfades; read the case once the outgoing view has left.
  await expect(review.locator('[data-leaving="true"]')).toHaveCount(0);
  await expect(review.locator(".cs-waterfall")).toBeVisible();

  // 1 = approve: a reason is required, then the ring moves and the next case opens.
  await page.keyboard.press("1");
  await expect(review.getByRole("group", { name: "Approve: choose a reason" })).toBeVisible();
  await page.keyboard.press("2");
  await expect(ring).toHaveAttribute("data-done", "1");
  await expect(review.locator(".cs-review__pos")).toHaveText("Case 2 of 3");
  await expect(page.locator(".cs-undo .cs-toast")).toContainText("saves in");

  // u takes it back inside the window: nothing was written.
  await page.keyboard.press("u");
  await expect(ring).toHaveAttribute("data-done", "0");
  expect(state.overrides).toHaveLength(0);
  await expect(page.locator(".cs-undo .cs-toast")).toHaveCount(0);

  // 3 = escalate (writes a note), 2 = decline (an override), after the 10 s window.
  await page.keyboard.press("3");
  await expect(review.getByRole("group", { name: "Escalate: choose a reason" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(review.getByRole("group", { name: "Escalate: choose a reason" })).toHaveCount(0);
  await page.keyboard.press("3");
  await page.keyboard.press("1");
  await page.keyboard.press("2");
  await page.keyboard.press("1");
  await expect(ring).toHaveAttribute("data-done", "2");
  await expect.poll(() => state.notes.length + state.overrides.length, { timeout: 15_000 }).toBe(2);
  expect(state.notes[0]).toMatchObject({ action: "escalate", reason: "Needs senior review: conflicting signals in the inputs" });
  expect(state.overrides[0]).toMatchObject({ decision: "REJECT", reason: "Repayment capacity below policy after manual review" });
  await axe(page);

  await page.keyboard.press("Escape");
  await expect(review).toHaveCount(0);
});

// --- case pane --------------------------------------------------------------------------
test("case pane: neighbours on the similarity map", async ({ page }) => {
  await stub(page);
  await page.goto(`/officer/queue?case=${e2eId(9)}`);
  const pane = page.locator(".cs-case");
  await pane.getByRole("tab", { name: "Neighbours" }).click();
  const map = pane.locator(".cs-peoplemap");
  await expect(map).toBeVisible();
  await expect(map.locator(".cs-peoplemap__item")).toHaveCount(5);
  await expect(map.locator(".cs-peoplemap__you")).toHaveText("This case");
  await map.locator(".cs-peoplemap__item").nth(2).focus();
  await expect(map.locator(".cs-peoplemap__deltas")).toContainText("this case 3/mo · them 5/mo");
  await expect(map).toContainText("not a risk map");
});

// --- compare ----------------------------------------------------------------------------
test("compare: feature diff, overlaid waterfalls and one sentence on why", async ({ page }) => {
  await stub(page);
  await page.goto(`/officer/compare?a=${e2eId(9)}&b=${e2eId(5)}`);
  await expect(page.getByRole("heading", { level: 1, name: "Compare cases" })).toBeVisible();
  const why = page.getByTestId("why-differ");
  await expect(why).toHaveText(
    /^DEMO-DASH was referred and DEMO-B approved mainly because of .*\(3\/mo vs 25\/mo\), which gave DEMO-B 0\.56 more log-odds of repayment, then .* \(0\.24\)\.$/,
  );
  await expect(page.locator(".cs-fdiff tbody tr").first()).toHaveAttribute("data-feature", "transaction_frequency");
  await expect(page.locator(".cs-owf .cs-owf__bar--a")).toHaveCount(7);
  await expect(page.locator(".cs-owf .cs-owf__bar--b")).toHaveCount(7);
  await axe(page);

  await page.getByRole("button", { name: "Swap A and B" }).click();
  await expect(page).toHaveURL(new RegExp(`a=${e2eId(5)}&b=${e2eId(9)}`));
  await expect(page.locator(`[data-view="ready-${e2eId(5)}-${e2eId(9)}"]`)).toBeVisible();
  await expect(page.locator('[data-leaving="true"]')).toHaveCount(0);
  await expect(why).toHaveText(/^DEMO-B was approved and DEMO-DASH referred/);
});

// --- audit ------------------------------------------------------------------------------
// Motion on (the config default is off): this test is about the motion.
test.describe(() => {
  test.use(MOTION_ON);

  test("audit: verify animates a check along every link of an intact chain", async ({ page }) => {
    await stub(page);
    await page.goto("/officer/audit");
    const items = page.locator(".cs-chain__item");
    await expect(items).toHaveCount(5);
    await expect(items.first()).toHaveAttribute("data-index", "4"); // newest on top
    await page.getByRole("button", { name: "Verify ledger" }).click();
    await expect(page.locator('[data-verify="ok"]')).toContainText("Ledger intact: 4 chains, 5 rows");
    await expect(page.locator('.cs-chain__item[data-verdict="ok"]')).toHaveCount(5);
    // The check travels up from the oldest row: the top row's check starts last.
    const delays = await items.evaluateAll((els) => els.map((el) => getComputedStyle(el.querySelector(".cs-chain__check")!).transitionDelay));
    expect(delays[0]).not.toBe(delays[4]);
    await motionSettled(page);
    await expect(items.first().locator(".cs-chain__check")).toHaveCSS("opacity", "1");
    await axe(page);
  });
});

test("audit: a broken link is marked where it breaks, later rows unverified", async ({ page }) => {
  await stub(page, {
    verify: {
      ok: false,
      tables: { score_logs: { rows: 2, head: "0001".repeat(16) }, audit_events: { rows: 0, head: "0".repeat(64) }, consent_events: { rows: 0, head: "0".repeat(64) }, case_events: { rows: 0, head: "0".repeat(64) } },
      first_broken: { table: "score_logs", index: 2, id: 3, reason: "row_hash does not match the row's contents (the row was edited)" },
      anchor: null,
    },
  });
  await page.goto("/officer/audit");
  await page.getByRole("button", { name: "Verify ledger" }).click();
  await expect(page.locator('[data-verify="broken"]')).toContainText("Break in score_logs at position 2 (row id 3)");
  await expect(page.locator('.cs-chain__item[data-index="2"]')).toHaveAttribute("data-verdict", "broken");
  await expect(page.locator('.cs-chain__item[data-index="2"]')).toContainText("the row was edited");
  for (const i of ["3", "4"]) await expect(page.locator(`.cs-chain__item[data-index="${i}"]`)).toHaveAttribute("data-verdict", "unchecked");
  for (const i of ["0", "1"]) await expect(page.locator(`.cs-chain__item[data-index="${i}"]`)).toHaveAttribute("data-verdict", "ok");
});

test("audit: filters query the chain and JSONL exports it", async ({ page }) => {
  const state = await stub(page);
  await page.goto("/officer/audit");
  await expect(page.locator(".cs-chain__item")).toHaveCount(5);
  await page.getByRole("group", { name: "Chain" }).getByRole("button", { name: /Officer actions/ }).click();
  await expect.poll(() => state.ledgerQueries.at(-1)).toContain("table=audit_events");
  await page.getByRole("group", { name: "Kind" }).getByRole("button", { name: /Escalations/ }).click();
  await expect.poll(() => state.ledgerQueries.at(-1)).toContain("kind=escalate");
  await page.getByRole("searchbox", { name: "Filter by case reference" }).fill("DEMO");
  await expect.poll(() => state.ledgerQueries.at(-1)).toContain("reference=DEMO");

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export JSONL" }).click()]);
  const text = readFileSync((await download.path())!, "utf8");
  const lines = text.trim().split("\n").map((l) => JSON.parse(l) as Json);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatchObject({ table: "score_logs", index: 0 });
});
