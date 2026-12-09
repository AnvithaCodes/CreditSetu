import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

/**
 * End to end against the REAL API (no stubs): FastAPI on a fresh seeded database
 * (scripts/e2e_server.py), serving the built dashboard. Cookie sessions, argon2id
 * passwords, the emailed one-time code (read from the demo console provider's log), the
 * welcome wizard creating the applicant's own application, the officer queue and signing
 * out. The "integration" Playwright project; on with E2E_INTEGRATION=1.
 */

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD ?? "CreditSetu-demo-2026";
/** Where scripts/e2e_server.py mirrors the demo console provider's log (the one place codes go). */
const OTP_LOG = fileURLToPath(new URL("../../test-results/e2e-otp.log", import.meta.url));

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("creditsetu-tour", "1");
    sessionStorage.setItem("creditsetu-greet", "0");
  });
});

test("register -> welcome wizard -> home: a new applicant gets their own application", async ({ page }, testInfo) => {
  // A fresh address and mobile per run and per worker: the database lives as long as the
  // server, so repeats (--repeat-each, a retry) and the other worker register into the same one.
  const stamp = `${String(Date.now()).slice(-7)}${testInfo.parallelIndex % 10}${testInfo.repeatEachIndex % 10}`;
  const email = `sunita.${stamp}@example.in`;
  const mobile = `9${stamp}`;

  await page.goto("/register");
  await expect(page.getByRole("heading", { name: "First, choose your language" })).toBeVisible();
  await page.getByRole("button", { name: /English/ }).first().click();
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  // The page never shows the code. The e2e server runs the demo-only console provider, which
  // prints it to the server log; scripts/e2e_server.py mirrors that logger to OTP_LOG.
  await expect(page.getByText(/a 6-digit code is on its way/)).toBeVisible();
  let code = "";
  await expect
    .poll(() => {
      const lines = existsSync(OTP_LOG) ? readFileSync(OTP_LOG, "utf-8").trim().split(/\r?\n/) : [];
      code = /: (\d{6}) /.exec(lines.at(-1) ?? "")?.[1] ?? "";
      return code;
    })
    .toMatch(/^\d{6}$/);
  await page.getByLabel("One-time code").fill(code);
  await page.getByLabel("Your name").fill("Sunita Devi");
  await page.getByLabel("Mobile number (optional)").fill(mobile);
  await page.getByLabel("Password", { exact: true }).fill("Secret-123");
  await page.getByRole("button", { name: "Create account" }).click();

  // The wizard: language, consent (creates the application), data sources, the result.
  await expect(page).toHaveURL(/\/welcome$/);
  await page.locator(".cs-wizard__langs").getByRole("button", { name: /English/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();            // consent: decision on
  await expect(page.locator(".cs-wizard__sources")).toBeVisible();          // the new application's sources
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator(".cs-wizard__result")).toBeVisible();
  await page.getByRole("button", { name: "Go to my home" }).click();

  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByText("Sunita Devi").first()).toBeVisible();
  await expect(page.locator(".cs-synthetic-strip, .cs-demo-strip").first()).toBeVisible();

  // The account and its application, as the API reports them (a ULID, never a number).
  const me = await page.evaluate(async () => (await fetch("/api/auth/me")).json());
  expect(me.role).toBe("applicant");
  expect(me.mobile).toBe(`••••••${mobile.slice(-4)}`);
  expect(me.email).toBe("s•••@example.in");
  expect(me.application_id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  // Applicant A cannot read anyone else's application: the officer list is not theirs, and a
  // seeded application's id is just "not found".
  const probe = await page.evaluate(async () => ({
    list: (await fetch("/api/applicants")).status,
    other: (await fetch("/api/applicants/01ARZ3NDEKTSV4RRFFQ69G5FAV")).status,
  }));
  expect(probe).toEqual({ list: 403, other: 404 });
});

test("officer sign-in -> the decision queue", async ({ page }) => {
  await page.goto("/staff");
  await page.getByLabel("Employee ID").fill("RM-114");
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/officer\/overview$/);

  await page.goto("/officer/queue");
  await expect(page.getByText("DEMO-DASH").first()).toBeVisible();
  const ids = await page.evaluate(async () => ((await (await fetch("/api/applicants")).json()) as { applicant_id: string }[]).map((a) => a.applicant_id));
  expect(ids.length).toBeGreaterThanOrEqual(12);
  for (const id of ids) expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
});

test("a wrong password is refused without saying which part was wrong", async ({ page }) => {
  await page.goto("/staff");
  await page.getByLabel("Employee ID").fill("RM-114");
  await page.getByLabel("Password").fill("not-the-password-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("That employee ID or password is wrong");
  await expect(page).toHaveURL(/\/staff$/);
});

test("logout ends the session on the server", async ({ page }) => {
  await page.goto("/staff?demo=1");
  await page.getByRole("button", { name: /Rohan Iyer/ }).click();
  await expect(page).toHaveURL(/\/officer\/overview$/);

  await page.getByRole("button", { name: /Rohan Iyer/ }).click();               // the account menu
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/staff$/);

  expect(await page.evaluate(async () => (await fetch("/api/auth/me")).status)).toBe(401);
  expect(await page.evaluate(async () => (await fetch("/api/auth/refresh", { method: "POST" })).status)).toBe(401);
  await page.goto("/officer/queue");
  await expect(page).toHaveURL(/\/staff$/);                                      // the guard sends staff to /staff
});
