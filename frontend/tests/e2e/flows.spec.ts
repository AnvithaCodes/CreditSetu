import { expect, test, e2eId } from "./base";
import { applicantId, DOC, stubFromFixtures } from "./fixture-api";

/**
 * Slice 21 flows on the recorded seeded demo: the decision memo, the Credit Passport,
 * consent, ledger verification over the real hash chain, and the live stream; plus the
 * resilience layer (404, API-error toast with Retry, offline banner, route error boundary).
 */

const DASH = applicantId("DEMO-DASH");
const APPROVE = applicantId("DEMO-APPROVE");

// --- memo -----------------------------------------------------------------------------------
test("memo: pick a case, read it, and recover from a failed load with the toast's Retry", async ({ page }) => {
  let failDetail = true;
  await stubFromFixtures(page, {
    persona: "officer",
    override: async (route, url) => {
      if (failDetail && url.pathname === `/api/applicants/${APPROVE}`) {
        await route.fulfill({ status: 503, json: { detail: "down for a moment" } });
        return true;
      }
      return false;
    },
  });
  await page.goto("/officer/memo");
  // With no ?case= the memo opens the first case waiting for an officer.
  await expect(page.getByRole("article", { name: /Decision memo for DEMO-/ })).toBeVisible();

  await page.getByRole("combobox", { name: "Case" }).selectOption(String(APPROVE));
  await expect(page.getByText("The memo did not load")).toBeVisible();
  const toast = page.locator(".cs-apitoast .cs-toast");
  await expect(toast).toContainText(`GET /api/applicants/${APPROVE}`);

  failDetail = false;
  await toast.getByRole("button", { name: "Retry" }).click();
  const memo = page.getByRole("article", { name: "Decision memo for DEMO-APPROVE" });
  await expect(memo).toBeVisible();
  await expect(memo.getByRole("heading", { name: "Reasons behind the score" })).toBeVisible();
  await expect(toast).toHaveCount(0);

  await page.getByRole("combobox", { name: "Case" }).selectOption(String(DASH));
  await expect(page.getByRole("article", { name: "Decision memo for DEMO-DASH" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`case=${DASH}`));
});

// --- passport -------------------------------------------------------------------------------
test("passport: a range, never one exact number; the code verifies, and a missing record says so", async ({ page }) => {
  let unknown = false;
  await stubFromFixtures(page, {
    persona: "applicant",
    override: async (route, url) => {
      if (unknown && url.pathname.startsWith("/api/verify/")) {
        await route.fulfill({ status: 404, json: { detail: "no such code" } });
        return true;
      }
      return false;
    },
  });
  await page.goto("/passport");
  const passport = page.getByRole("article", { name: "Credit Passport" });
  await expect(passport).toBeVisible();
  const p = (DOC.responses["GET /api/me/passport"] as { probability: number; probability_range: { low: number; high: number } });
  await expect(passport).not.toContainText(`${(p.probability * 100).toFixed(1)}%`);
  await expect(passport).toContainText(/\d+%\s*[–-]\s*\d+%/);

  await passport.getByRole("button", { name: "Check this code" }).click();
  await expect(passport.locator(".cs-passport__check-result")).toContainText("Matches a recorded decision");

  unknown = true;
  await passport.getByRole("button", { name: "Check this code" }).click();
  await expect(passport.locator(".cs-passport__check-result")).toHaveText("No recorded decision matches this code.");
});

// --- consent --------------------------------------------------------------------------------
test("consent: each switch writes the full state; a refused write rolls the switch back", async ({ page }) => {
  let refuse = false;
  const posted: unknown[] = [];
  await stubFromFixtures(page, {
    persona: "applicant",
    override: async (route, url) => {
      if (route.request().method() === "POST" && /\/consent$/.test(url.pathname)) {
        const body = route.request().postDataJSON() as Record<string, boolean>;
        posted.push(body);
        if (refuse) {
          await route.fulfill({ status: 403, json: { detail: "This is a read-only public demo" } });
          return true;
        }
        await route.fulfill({
          status: 201,
          json: { id: 50 + posted.length, applicant_id: DASH, created_at: "2026-11-27T10:00:00Z", actor: "asha@example.in", purposes: body },
        });
        return true;
      }
      return false;
    },
  });
  await page.goto("/consent");
  const research = page.getByRole("switch", { name: /Help improve the model/ });
  await expect(research).not.toBeChecked();
  await research.focus();
  await page.keyboard.press("Space");
  await expect(research).toBeChecked();
  await expect(page.locator(".cs-consent__status")).toContainText("Recorded in the tamper-evident ledger");
  expect(posted[0]).toEqual({ decision: true, human_review: true, research: true });

  refuse = true;
  await page.keyboard.press("Space");
  await expect(page.locator(".cs-consent__status")).toContainText("Not recorded");
  await expect(research).toBeChecked(); // rolled back to what the ledger holds
  // The data sources and the timeline come from the API (empty states are designed too).
  await expect(page.locator(".cs-sourcecard")).toHaveCount(3);
  await expect(page.locator(".cs-timeline__item").first()).toBeVisible();
});

// --- ledger verification ---------------------------------------------------------------------
test("ledger: the recorded chain links row to row, and Verify confirms every chain", async ({ page }) => {
  await stubFromFixtures(page, { persona: "officer" });
  await page.goto("/officer/audit");
  const items = page.locator(".cs-chain__item");
  await expect(items).toHaveCount(12);
  // Each row's prev_hash is the row_hash of the row below it (the real seeded chain).
  const hashes = await items.evaluateAll((els) =>
    els.map((el) => [...el.querySelectorAll(".cs-chain__hashes code")].map((c) => c.getAttribute("title"))),
  );
  for (let i = 0; i < hashes.length - 1; i += 1) expect(hashes[i][0]).toBe(hashes[i + 1][1]);
  expect(hashes[hashes.length - 1][0]).toBe("0".repeat(64)); // the first row chains to genesis

  await page.getByRole("button", { name: "Verify ledger" }).click();
  // Every chain the recorded verify answer covers (decisions, overrides, consent, case events
  // and the sign-ins made while recording: auth_events).
  const verified = DOC.responses["GET /api/ledger/verify"] as { tables: Record<string, { rows: number }> };
  const chains = Object.keys(verified.tables).length;
  const rows = Object.values(verified.tables).reduce((sum, t) => sum + t.rows, 0);
  expect(Object.keys(verified.tables)).toContain("auth_events");
  await expect(page.locator('[data-verify="ok"]')).toContainText(`Ledger intact: ${chains} chains, ${rows} rows`);
  await expect(page.locator('.cs-chain__item[data-verdict="ok"]')).toHaveCount(12);
});

// --- live stream ------------------------------------------------------------------------------
test("live stream: decisions and an override arrive on the officer's board", async ({ page }) => {
  const frame = (id: number, event: string, data: unknown) => `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const summary = DOC.responses["GET /api/portfolio/summary"];
  await stubFromFixtures(page, {
    persona: "officer",
    stream:
      frame(1, "summary", summary) +
      frame(2, "decision", { score_id: 900, applicant_id: e2eId(77), reference: "LIVE-1", decision: "APPROVE", probability: 0.81, model_version: DOC.model_version, scored_at: "2026-11-27T09:59:00Z", source: "live" }) +
      frame(3, "override", { event_id: 901, applicant_id: DASH, decision: "APPROVE", previous_decision: "REFER", actor: "rohan", created_at: "2026-11-27T09:59:30Z" }),
  });
  await page.goto("/officer/overview");
  const feed = page.getByRole("list", { name: "Decision feed" });
  await expect(feed.locator('[data-key="event-901"]')).toContainText("Override by rohan");
  await expect(feed.locator('[data-key="score-900"]')).toContainText("LIVE-1");
  await expect(feed.locator("li").first()).toHaveAttribute("data-key", "event-901");
});

// --- resilience -------------------------------------------------------------------------------
test("an unknown address shows a 404 with a way home", async ({ page }) => {
  await stubFromFixtures(page, { persona: "officer" });
  await page.goto("/officer/nowhere");
  await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeAttached();
  await expect(page.getByText("There is no page at /officer/nowhere.", { exact: false })).toBeVisible();
  await page.getByRole("link", { name: "Go to your home" }).click();
  await expect(page).toHaveURL(/\/officer\/overview$/);
});

test("going offline shows a banner; coming back hides it", async ({ page, context }) => {
  await stubFromFixtures(page, { persona: "applicant" });
  await page.goto("/home");
  await expect(page.locator(".cs-bento-page").first()).toBeVisible();
  await context.setOffline(true);
  await expect(page.locator('[data-network="offline"]')).toContainText("You are offline");
  await context.setOffline(false);
  await expect(page.locator('[data-network="offline"]')).toHaveCount(0);
});

test("a route whose code fails to load is caught by its error boundary", async ({ page }) => {
  await stubFromFixtures(page, { persona: "officer" });
  await page.route(/\/assets\/ComparePage-[^/]+\.js$/, (route) => route.abort("failed"));
  await page.goto("/officer/overview");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await page.goto("/officer/compare");
  const alert = page.getByRole("alert").filter({ hasText: "A newer version is available" });
  await expect(alert).toBeVisible();
  await expect(alert.getByRole("button", { name: "Reload" })).toBeVisible();
  // The shell around it still works.
  await expect(page.getByRole("navigation", { name: "Primary" }).first()).toBeVisible();
});
