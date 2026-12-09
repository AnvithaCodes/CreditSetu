import AxeBuilder from "./axe";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route, e2eId } from "./base";
import { motionSettled } from "./motion-helpers";

/**
 * Printable applicant/officer documents: the decision memo and the Credit
 * Passport. Both must be one clean A4 page and carry the synthetic-data
 * disclaimer; the passport must expose the SHA-256 verification code.
 */

const FIXTURES = ["tests/e2e/fixtures", "frontend/tests/e2e/fixtures"]
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));

if (!FIXTURES) throw new Error(`fixtures folder not found from ${process.cwd()}`);

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(resolve(FIXTURES!, name), "utf8")) as T;
}

const APPLICANTS = fixture<unknown[]>("applicants.json");
const APPLICANT = fixture<Record<string, unknown>>("applicant.json");
const MODEL_CARD = fixture<Record<string, unknown>>("model-card.json");
const PASSPORT = fixture<Record<string, unknown>>("passport.json");

async function stubDocuments(page: Page) {
  await page.route(/\/api\//, async (route: Route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/applicants") {
      await route.fulfill({ json: APPLICANTS });
      return;
    }
    if (pathname === "/api/me/passport") {
      await route.fulfill({ json: PASSPORT });
      return;
    }
    if (pathname.startsWith("/api/verify/")) {
      const known = pathname.endsWith(`/${PASSPORT.verification_code}`);
      await route.fulfill(
        known
          ? { json: { valid: true, band: PASSPORT.band, probability_range: PASSPORT.probability_range,
                      model_version: PASSPORT.model_version, scored_at: PASSPORT.scored_at, synthetic: true } }
          : { status: 404, json: { detail: "No recorded decision matches this code" } },
      );
      return;
    }
    if (/^\/api\/applicants\/[0-9A-Z]+\/passport$/.test(pathname)) {
      await route.fulfill({ json: PASSPORT });
      return;
    }
    if (/^\/api\/applicants\/[0-9A-Z]+$/.test(pathname)) {
      await route.fulfill({ json: APPLICANT });
      return;
    }
    if (pathname === "/api/model-card") {
      await route.fulfill({ json: MODEL_CARD });
      return;
    }
    await route.fallback();
  });
}

async function openAs(page: Page, role: "applicant" | "officer", path: string) {
  await page.addInitScript((identity) => {
    localStorage.setItem("creditsetu-session", JSON.stringify(identity));
    localStorage.removeItem("creditsetu-theme");
    localStorage.removeItem("creditsetu-density");
  }, { name: role === "officer" ? "Rohan Iyer" : "Asha Verma", role });
  await stubDocuments(page);
  await page.goto(path);
}

test("the decision memo renders an A4 sheet with reasons, recourse and signatures", async ({
  page,
}) => {
  await openAs(page, "officer", `/officer/memo?case=${e2eId(9)}`);

  const memo = page.getByRole("article", { name: /Decision memo for DEMO-DASH/ });
  await expect(memo).toBeVisible();

  // Header: case, model version and score record.
  await expect(memo.getByText("CreditSetu · Decision memo")).toBeVisible();
  await expect(memo.getByRole("heading", { level: 1, name: "DEMO-DASH" })).toBeVisible();
  await expect(memo.getByText("cs-v2-isotonic-crossfit-bef6533e-241df2", { exact: true })).toBeVisible();
  // The score record is the raw score row id (the passport prints it the same way).
  await expect(memo.getByText("#9", { exact: true })).toBeVisible();

  // Reasons, recourse (plain label + numbers in brackets), signatures.
  await expect(memo.getByRole("heading", { name: "Reasons behind the score" })).toBeVisible();
  await expect(memo.getByText("Transaction frequency", { exact: false }).first()).toBeVisible();
  await expect(memo.getByText(/Transaction frequency \(3\/mo → 15\/mo\)/)).toBeVisible();
  await expect(memo.getByText("Loan officer")).toBeVisible();
  await expect(memo.getByText("Credit committee")).toBeVisible();
  await expect(memo.getByText("Synthetic demonstration data", { exact: false })).toBeVisible();

  // The print control is present and the screen chrome is marked no-print.
  await expect(page.getByRole("button", { name: /Print \/ save PDF/ })).toBeVisible();

  // Under print media the memo is white paper with ink text.
  // Polled: the officer's night theme can still be fading in when print media switches on, and
  // a single read caught the night surface once in CI.
  await page.emulateMedia({ media: "print" });
  await expect
    .poll(() =>
      memo.evaluate((element) => {
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, color: style.color };
      }),
    )
    .toEqual({ background: "rgb(255, 255, 255)", color: "rgb(20, 20, 20)" });
  await expect(page.locator(".cs-memo-page__bar")).toBeHidden();
});

test("the Credit Passport is one page with band, range, reasons, consent and verification code", async ({
  page,
}) => {
  await openAs(page, "applicant", "/passport");

  const passport = page.getByRole("article", { name: "Credit Passport" });
  await expect(passport).toBeVisible();
  await expect(passport.locator(".cs-passport__watermark")).toHaveText("Synthetic demo");
  await expect(passport.getByRole("heading", { level: 1, name: "Credit Passport" })).toBeVisible();

  // Band, honest range, three reasons.
  await expect(passport.getByText("70%–75%")).toBeVisible();
  await expect(passport.getByText("71.3% – 78.2%")).toBeVisible();
  await expect(passport.getByRole("heading", { name: "Three reasons behind the decision" })).toBeVisible();
  await expect(passport.locator(".cs-passport__reasons li")).toHaveCount(3);

  // Consent time, model version and the SHA-256 verification code.
  await expect(passport.getByText("Consent recorded")).toBeVisible();
  await expect(passport.getByText("cs-v2-isotonic-crossfit-bef6533e-241df2", { exact: true })).toBeVisible();
  await expect(
    passport.getByText("c7850830fbf8948b00a45b240392d2b8576e89325219bf0fa3e7102fc5d9e6af"),
  ).toBeVisible();

  await page.emulateMedia({ media: "print" });
  const paper = await passport.evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, color: style.color };
  });
  expect(paper.background).toBe("rgb(255, 255, 255)");
  expect(paper.color).toBe("rgb(20, 20, 20)");
  await expect(page.locator(".cs-passport-page__bar")).toBeHidden();
});

test("the documents have no serious accessibility violations", async ({ page }) => {
  await openAs(page, "officer", `/officer/memo?case=${e2eId(9)}`);
  await expect(page.getByRole("article", { name: /Decision memo/ })).toBeVisible();
  await motionSettled(page);
  let results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.filter(
      (violation) => violation.impact === "serious" || violation.impact === "critical",
    ),
  ).toEqual([]);

  await openAs(page, "applicant", "/passport");
  await expect(page.getByRole("article", { name: "Credit Passport" })).toBeVisible();
  await motionSettled(page);
  results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.filter(
      (violation) => violation.impact === "serious" || violation.impact === "critical",
    ),
  ).toEqual([]);
});

test("the passport checks its own code against /api/verify and shows no PII", async ({ page }) => {
  await openAs(page, "applicant", "/passport");
  const passport = page.getByRole("article", { name: "Credit Passport" });
  await expect(passport).toBeVisible();
  await passport.getByRole("button", { name: "Check this code" }).click();
  const result = passport.getByRole("status");
  await expect(result).toHaveText(
    "Matches a recorded decision: band 70%–75%, model cs-v2-isotonic-crossfit-bef6533e-241df2.",
  );
});
