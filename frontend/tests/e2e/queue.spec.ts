import AxeBuilder from "@axe-core/playwright";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route, e2eId } from "./base";
import { motionSettled } from "./motion-helpers";

/**
 * Officer queue + settings acceptance tests.
 *
 * All API calls are answered from the fixtures in `tests/e2e/fixtures` plus a
 * small inline portfolio/claims payload, so the assertions are deterministic
 * and independent of the live FastAPI service.
 */

const FIXTURES = ["tests/e2e/fixtures", "frontend/tests/e2e/fixtures"]
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));

if (!FIXTURES) throw new Error(`fixtures folder not found from ${process.cwd()}`);

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(resolve(FIXTURES!, name), "utf8")) as T;
}

const APPLICANTS = fixture<Array<Record<string, unknown>>>("applicants.json");
const APPLICANT = fixture<Record<string, unknown>>("applicant.json");
const MODEL_CARD = fixture<Record<string, unknown>>("model-card.json");
const RESULTS = fixture<Record<string, unknown>>("research-results.json");

const SUMMARY = {
  generated_at: "2026-11-13T09:00:00Z",
  total_applicants: 9,
  total_scores: 10,
  pending_refers: 3,
  approval_rate: 4 / 9,
  median_decision_hours: 3.4,
  model_version: "cs-v2-isotonic-crossfit-bef6533e-241df2",
  model_versions: 1,
  drift: false,
  thresholds: { approve: 0.7566, refer: 0.7491 },
  bands: [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((lo, index) => ({
    label: `${lo.toFixed(1)}-${(lo + 0.1).toFixed(1)}`,
    lo,
    hi: Number((lo + 0.1).toFixed(1)),
    count: [0, 0, 0, 0, 1, 0, 1, 2, 4, 1][index],
  })),
};

const CLAIMS = [
  {
    id: "RQ4-1",
    section: "C / RQ4",
    statement: "Scenario 3: the protected group gets less recourse coverage, in every seed.",
    status: "PASS",
    evidence:
      "rural - urban coverage [-0.061, -0.011]; rural higher in 0/10 seeds (a deliberately long evidence string used to check wrapping)",
  },
  {
    id: "AUD-2",
    section: "D / RQ5",
    statement: "The audit flags every scenario with introduced disparity.",
    status: "PASS",
    evidence: "10/10 disparity scenarios flagged",
  },
];

interface StubState {
  detail: Record<string, unknown> & { audit: Array<Record<string, unknown>> };
  overrides: Array<Record<string, unknown>>;
  failQueue?: boolean;
}

async function stubApi(page: Page, state: StubState) {
  await page.route(/\/api\//, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();

    if (path === "/api/applicants") {
      if (state.failQueue) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ detail: "the scoring service did not answer" }),
        });
        return;
      }
      await route.fulfill({ json: APPLICANTS });
      return;
    }

    if (path === "/api/portfolio/summary") {
      await route.fulfill({ json: SUMMARY });
      return;
    }

    if (path === "/api/research/claims") {
      await route.fulfill({ json: { source: "quick", file: "results_quick.json", claims: CLAIMS } });
      return;
    }

    if (path === "/api/research/results") {
      await route.fulfill({ json: { ...RESULTS, source: "quick" } });
      return;
    }

    if (path === "/api/model-card") {
      await route.fulfill({ json: MODEL_CARD });
      return;
    }

    if (/^\/api\/applicants\/[0-9A-Z]+\/override$/.test(path) && method === "POST") {
      const body = route.request().postDataJSON() as {
        decision: string;
        reason: string;
        actor: string | null;
      };
      state.overrides.push(body);
      const event = {
        id: 100 + state.overrides.length,
        applicant_id: e2eId(9),
        created_at: new Date().toISOString(),
        actor: body.actor || "officer",
        kind: "override",
        decision: body.decision,
        reason: body.reason,
        model_version: SUMMARY.model_version,
        thresholds: SUMMARY.thresholds,
        detail: { previous_decision: "REFER", previous_score_id: 9 },
      };
      state.detail.audit.push(event);
      await route.fulfill({ json: event });
      return;
    }

    if (/^\/api\/applicants\/[0-9A-Z]+\/rescore$/.test(path)) {
      const history = state.detail.history as Array<Record<string, unknown>>;
      await route.fulfill({ json: history[history.length - 1] });
      return;
    }

    if (/^\/api\/applicants\/[0-9A-Z]+$/.test(path)) {
      await route.fulfill({ json: state.detail });
      return;
    }

    await route.fallback();
  });
}

async function openQueue(page: Page, patch: (state: StubState) => void = () => {}) {
  const state: StubState = {
    detail: JSON.parse(JSON.stringify(APPLICANT)) as StubState["detail"],
    overrides: [],
  };
  patch(state);

  await page.addInitScript(() => {
    localStorage.setItem(
      "creditsetu-session",
      JSON.stringify({ name: "Rohan Iyer", role: "officer" }),
    );
    localStorage.removeItem("creditsetu-theme");
    localStorage.removeItem("creditsetu-density");
  });
  await stubApi(page, state);
  await page.goto("/officer/queue");
  await expect(page.getByRole("heading", { level: 1, name: "Decision queue" })).toBeVisible();
  // Keyboard flow starts once the rows are on screen (pages are lazily loaded chunks now).
  await expect(page.locator('.cs-queue__list tbody tr[aria-selected="true"]')).toHaveCount(1);
  return state;
}

const rows = (page: Page) => page.locator(".cs-queue__list tbody tr");

test("the overview strip shows four KPIs, a band histogram and the fairness watch", async ({
  page,
}) => {
  await openQueue(page);

  for (const label of [
    "Pending refers",
    "Approval rate",
    "Median time to decision",
    "Model version",
    "Calibrated score bands",
    "Fairness watch",
  ]) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }

  await expect(page.locator(".cs-kpi__value")).toHaveCount(4);
  const kpi = (label: string) => page.locator(".cs-kpi").filter({ hasText: label });
  // 3 pending refers, 44.4% approval, 3.4 h median, one model version.
  await expect(kpi("Pending refers").locator(".cs-kpi__value")).toHaveText("3");
  await expect(kpi("Approval rate").locator(".cs-kpi__value")).toHaveText("44.4%");
  await expect(kpi("Median time to decision").locator(".cs-kpi__value")).toHaveText("3.4 h");
  await expect(kpi("Model version").getByText("Stable")).toBeVisible();

  await expect(page.locator(".cs-histogram")).toBeVisible();
  await expect(page.locator(".cs-fairness__evidence").first()).toContainText("rural − urban -4.7 pts");
  await expect(
    page.locator(".cs-fairness__evidence").filter({ hasText: "rural - urban coverage" }),
  ).toBeVisible();

  // One fairness finding (served coverage gap) and two claims, each in its own words.
  await expect(page.locator(".cs-fairness .cs-verdict--finding")).toHaveText(["No gap"]);
  await expect(page.locator(".cs-fairness .cs-verdict--claim")).toHaveCount(2);
  await expect(page.locator(".cs-fairness")).not.toContainText(/(PASS|FAIL)/);
  await expect(page.locator(".cs-fairness")).toContainText("RQ4-1");
  await expect(page.locator(".cs-fairness")).toContainText("AUD-2");
  // The claims came from a quick run, so the watch says so.
  await expect(page.locator(".cs-queue__fairness").getByTestId("quick-run-chip")).toBeVisible();
});

test("rows are refer-first and selecting one opens the case inline beside the queue", async ({
  page,
}) => {
  await openQueue(page);

  const first = rows(page).first();
  await expect(first).toContainText("DEMO-DASH");
  // Refer-first ordering: applicant 9 (0.7502) before 6 (0.7541) before 4 (0.7541).
  const refs = await rows(page).evaluateAll((elements) =>
    elements.map((element) => element.textContent ?? ""),
  );
  expect(refs[0]).toContain("DEMO-DASH");
  expect(refs[1]).toContain("#000006");

  await first.click();

  await expect(page).toHaveURL(new RegExp(`/officer/queue\\?case=${e2eId(9)}$`));
  const pane = page.locator(".cs-case");
  await expect(pane).toBeVisible();
  await expect(pane.getByText("Case #000009")).toBeVisible();
  await expect(pane.getByRole("heading", { name: "DEMO-DASH" })).toBeVisible();

  // Inline, not a drawer: the queue is still on screen and no overlay exists.
  await expect(page.locator(".cs-queue__list")).toBeVisible();
  await expect(page.locator(".cs-overlay")).toHaveCount(0);
  await expect(page.locator(".cs-drawer")).toHaveCount(0);

  // The selected row is visibly highlighted (accent-soft, not transparent).
  const selected = page.locator('.cs-queue__list tbody tr[aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  const backgrounds = await page.evaluate(() => {
    const row = document.querySelector('.cs-queue__list tbody tr[aria-selected="true"]');
    const other = document.querySelector('.cs-queue__list tbody tr:not([aria-selected="true"])');
    return {
      selected: row ? getComputedStyle(row).backgroundColor : "",
      other: other ? getComputedStyle(other).backgroundColor : "",
    };
  });
  expect(backgrounds.selected).not.toBe("rgba(0, 0, 0, 0)");
  expect(backgrounds.selected).not.toBe(backgrounds.other);
});

test("the case pane tabs cover decision, explanation, recourse and audit", async ({ page }) => {
  await openQueue(page);
  await rows(page).first().click();

  const pane = page.locator(".cs-case");
  // Decision: the large policy bar with both probabilities and thresholds.
  const readout = pane.locator(".cs-thresholdbar__readout");
  await expect(readout).toContainText("75.0% calibrated P(repay)");
  await expect(readout).toContainText("75.4% raw model score");
  await expect(pane.locator(".cs-thresholdbar__legend")).toContainText("Approve at 75.7% or above");
  await expect(pane.locator(".cs-thresholdbar__marker")).toHaveCount(1);

  await pane.getByRole("tab", { name: "Explain" }).click();
  await expect(pane.locator(".cs-waterfall")).toBeVisible();
  await expect(pane.getByRole("tabpanel")).toContainText(/All \d+ factors, base margin to this applicant's margin/);
  // True waterfall: baseline, one plain-word step per factor, final value.
  const waterfall = pane.locator('.cs-waterfall[data-waterfall-ready="true"]');
  await expect(waterfall).toBeVisible();
  await expect(waterfall.locator(".cs-waterfall__label").first()).toHaveText("Base margin (average applicant)");
  await expect(waterfall.locator(".cs-waterfall__label").last()).toHaveText("This applicant's margin");
  // Every factor is drawn (none folded into "Other"), then margin → raw P → calibrated P.
  await expect(waterfall.locator(".cs-waterfall__label").filter({ hasText: /^Other factors/ })).toHaveCount(0);
  await expect(pane.locator(".cs-truechain__node")).toHaveCount(5);
  await expect(pane.locator(".cs-truechain__node--end")).toContainText("75.0%");
  await expect(waterfall.locator(".cs-waterfall__value").filter({ hasText: /^(raises|lowers) / })).not.toHaveCount(0);
  await expect(pane.locator(".cs-case__table tbody tr").first()).toBeVisible();

  await pane.getByRole("tab", { name: "Recourse" }).click();
  await expect(pane.getByRole("tabpanel")).toContainText("found");

  await pane.getByRole("tab", { name: "Audit" }).click();
  await expect(pane.locator(".cs-timeline")).toBeVisible();
  await expect(pane.locator(".cs-timeline")).toContainText("Model decision");
});

test("an override needs a reason and is posted as a new audit event", async ({ page }) => {
  const state = await openQueue(page);
  await rows(page).first().click();

  const pane = page.locator(".cs-case");
  await pane.getByRole("button", { name: "Decline" }).click();

  const dialog = page.getByRole("dialog", { name: /Decline this case/ });
  await expect(dialog).toBeVisible();
  const submit = dialog.getByRole("button", { name: "Log override" });
  await expect(submit).toBeDisabled();

  await dialog.getByLabel(/Reason/).fill("Documents verified at the branch.");
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect(dialog).toBeHidden();
  await expect(page.locator(".cs-toast")).toContainText("Override recorded: Decline.");

  expect(state.overrides).toHaveLength(1);
  expect(state.overrides[0]).toMatchObject({
    decision: "REJECT",
    reason: "Documents verified at the branch.",
  });

  // The audit tab now lists the appended officer event.
  await pane.getByRole("tab", { name: "Audit" }).click();
  await expect(pane.locator(".cs-timeline")).toContainText("Officer override");
  await expect(pane.locator(".cs-timeline")).toContainText("Documents verified at the branch.");
});

test("j/k/Enter/x/e keep the keyboard flow and export only picked rows", async ({ page }) => {
  const state = await openQueue(page);

  await page.keyboard.press("j");
  const second = page.locator('.cs-queue__list tbody tr[aria-selected="true"]');
  await expect(second).toContainText("#000006");

  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`case=${e2eId(6)}`));

  await page.keyboard.press("x");
  const picked = page.locator('.cs-queue__list .cs-queue__pick[aria-pressed="true"]');
  await expect(picked).toHaveCount(1);

  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("e")]);
  expect(download.suggestedFilename()).toMatch(/^creditsetu-queue-\d{4}-\d{2}-\d{2}\.csv$/);

  const csv = readFileSync(await download.path(), "utf8");
  const lines = csv.trim().split("\n");
  expect(lines[0]).toContain("applicant_id");
  expect(lines).toHaveLength(2); // header + the one picked row
  expect(state.overrides).toHaveLength(0);
});

test("status chips and search filter the queue", async ({ page }) => {
  await openQueue(page);

  await page.getByRole("button", { name: /^Approve/ }).click();
  await expect(rows(page)).toHaveCount(4);

  await page.getByRole("button", { name: /^All/ }).click();
  await expect(rows(page)).toHaveCount(9);

  await page.getByLabel("Search queue by reference or ID").fill("DEMO-REFER-1");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("DEMO-REFER-1");
});

test("the command palette jumps to a case, switches theme, exports and opens the memo", async ({
  page,
}) => {
  const state = {
    detail: JSON.parse(JSON.stringify(APPLICANT)) as StubState["detail"],
    overrides: [],
  };
  await page.addInitScript(() => {
    localStorage.setItem(
      "creditsetu-session",
      JSON.stringify({ name: "Rohan Iyer", role: "officer" }),
    );
    localStorage.removeItem("creditsetu-theme");
  });
  await stubApi(page, state);
  await page.goto("/officer/overview");
  // The shell is a lazily loaded chunk: Ctrl+K exists once the chrome is on screen.
  await expect(page.getByRole("navigation", { name: "Primary" }).first()).toBeVisible();

  const openPalette = async (query: string) => {
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await palette.getByRole("combobox", { name: "Search commands" }).fill(query);
    return palette;
  };

  // Jump to a case by its officer reference.
  let palette = await openPalette("DEMO-DASH");
  await expect(palette.getByRole("option", { name: /Open case DEMO-DASH/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/officer/queue\\?case=${e2eId(9)}$`));

  // Switch theme (officer defaults to night).
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
  palette = await openPalette("Switch theme");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "day");

  // Export the queue as CSV.
  palette = await openPalette("Export queue CSV");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.keyboard.press("Enter"),
  ]);
  expect(download.suggestedFilename()).toMatch(/creditsetu-queue/);

  // Open the memo page.
  palette = await openPalette("Open decision memo");
  await expect(palette.getByRole("option", { name: /Open decision memo/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/officer\/memo(?:\?case=[0-9A-Z]+)?$/);
});

test("1440 and 1024 keep the two-pane ratio, no overflow and untruncated role names", async ({
  page,
}) => {
  await openQueue(page);

  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/officer/queue?case=${e2eId(9)}`);
    await expect(page.locator(".cs-case")).toBeVisible();

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      `horizontal overflow @ ${width}`,
    ).toBe(false);

    const ratio = await page.evaluate(() => {
      const left = document.querySelector(".cs-queue__list")?.getBoundingClientRect().width ?? 0;
      const right =
        document.querySelector(".cs-queue__case-column")?.getBoundingClientRect().width ?? 0;
      return { left, right, share: left / (left + right) };
    });
    expect(ratio.left, `left pane @ ${width}`).toBeGreaterThan(280);
    expect(ratio.right, `right pane @ ${width}`).toBeGreaterThan(280);
    expect(Math.abs(ratio.share - 0.58), `58/42 split @ ${width}`).toBeLessThan(0.03);

    await expect(page.getByRole("tab", { name: "Decision" })).toBeVisible();
    await expect(page.locator(".cs-thresholdbar")).toBeVisible();
  }

  // Role names in the chrome are not ellipsized at the wide viewport.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/officer/queue");
  const clipped = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        ".cs-sidebar__text, .cs-user-btn__name, .cs-user-btn__role",
      ),
    )
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .map((element) => element.textContent ?? ""),
  );
  expect(clipped).toEqual([]);
  await expect(page.locator(".cs-user-btn__role")).toHaveText("Officer");
});

test("settings shows the live approve/refer thresholds and wraps long policy text", async ({
  page,
}) => {
  await openQueue(page);
  // Settings is a section of the Governance hub (simplified navigation).
  await page.locator(".cs-sidebar").getByRole("link", { name: "Governance" }).click();
  await page.getByRole("navigation", { name: "Governance sections" }).getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/officer\/settings$/);
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();

  // Live values come from card.thresholds (75.66 / 74.91), not the training snapshot.
  await expect(page.locator(".cs-settings__threshold-value").nth(0)).toHaveText("75.7%");
  await expect(page.locator(".cs-settings__threshold-value").nth(1)).toHaveText("74.9%");
  await expect(page.getByRole("heading", { name: "Decision policy" })).toBeVisible();

  const wrapping = await page.evaluate(() => {
    const nodes = Array.from(
      document.querySelectorAll<HTMLElement>(".cs-settings__facts dd, .cs-settings__note"),
    );
    return {
      count: nodes.length,
      clipped: nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).length,
      nowrap: nodes.filter((node) => getComputedStyle(node).whiteSpace === "nowrap").length,
    };
  });
  expect(wrapping.count).toBeGreaterThan(2);
  expect(wrapping.clipped).toBe(0);
  expect(wrapping.nowrap).toBe(0);

  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/officer/settings");
    await expect(page.locator(".cs-settings__threshold-value").first()).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      `horizontal overflow @ ${width}`,
    ).toBe(false);
  }
});

test("the queue shows an empty state when no case matches", async ({ page }) => {
  await openQueue(page, (state) => {
    state.failQueue = false;
  });
  await page.getByLabel("Search queue by reference or ID").fill("nothing-matches");
  await expect(page.getByText("No cases match")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows(page)).toHaveCount(9);
});

test("axe: zero serious or critical issues on the queue", async ({ page }) => {
  await openQueue(page);
  await rows(page).first().click();
  await expect(page.locator(".cs-case")).toBeVisible();

  await motionSettled(page);
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  );

  expect(
    blocking,
    blocking
      .map(
        (violation) =>
          `${violation.id} (${violation.impact}): ${violation.help}\n${violation.nodes
            .map((node) => `  ${node.target.join(" ")}`)
            .join("\n")}`,
      )
      .join("\n"),
  ).toEqual([]);
});
