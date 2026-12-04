import { expect, test } from "@playwright/test";

/**
 * Full-stack integration E2E verification for A3 (Setu Copilot) and A4 (Signature Features 1-4)
 * running against the real FastAPI backend + SQLite ledger (scripts/e2e_server.py), with zero stubs.
 */

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("creditsetu-tour", "1");
    sessionStorage.setItem("creditsetu-greet", "0");
  });
});

test("A4 (Bridge Builder, Fairness Receipt, Public /verify/:code, Teach-back) & A3 (Setu Copilot) work end-to-end", async ({
  page,
}) => {
  // 1) Sign in as seeded applicant Asha Verma
  await page.goto("/staff?demo=1");
  await page.getByRole("button", { name: /Asha Verma/ }).click();
  await expect(page).toHaveURL(/\/(home|welcome)$/);

  // 2) /result: Fairness Receipt, Teach-back and the full-page assistant launcher
  await page.goto("/result");
  await expect(page.getByText("Fairness receipt")).toBeVisible();
  await expect(page.getByText(/Applicant age/i).first()).toBeVisible();
  await expect(page.getByText(/No gender/i)).toBeVisible();
  await expect(page.getByText(/Offline fairness audit flags/i)).toBeVisible();

  // Teach-back submits anonymised correctness per language
  const teachbackCard = page.locator("#result-teachback");
  await expect(teachbackCard).toBeVisible();
  const q1Radios = teachbackCard.locator('input[name="teachback-q1"]');
  const q2Radios = teachbackCard.locator('input[name="teachback-q2"]');
  await q1Radios.nth(1).check();
  await q2Radios.nth(0).check();
  await teachbackCard.getByRole("button", { name: /Check understanding/i }).click();
  await expect(teachbackCard.locator(".cs-teachback__feedback")).toBeVisible();

  // Ask Setu: one launcher; its drawer has two modes (My result, Rules) and the page stays put.
  const launcher = page.getByRole("button", { name: "Ask Setu", exact: true });
  await expect(launcher).toBeVisible();
  await launcher.click();
  const drawer = page.getByRole("dialog", { name: "Ask Setu" });
  await expect(drawer.getByRole("tab", { name: "My result" })).toHaveAttribute("aria-selected", "true");
  await expect(drawer.locator(".cs-copilot")).toBeVisible();
  await drawer.getByRole("tab", { name: "Rules" }).click();
  await drawer.getByRole("tab", { name: "Source library" }).click();
  await expect(drawer.getByRole("heading", { name: "Official source library" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/result$/);

  // 3) /improve: Bridge Builder (arch bridge, animated planks, traveller moves on slider, non-promise copy)
  await page.goto("/improve");
  const bridge = page.locator(".cs-gapbridge");
  await expect(bridge).toBeVisible();
  await expect(bridge.getByText(/would improve your estimate/i)).toBeVisible();

  const travellerBefore = Number(await bridge.locator(".cs-gapbridge__traveller").getAttribute("data-traveller-x"));
  const slider = page.getByRole("slider", { name: "Transaction frequency" });
  await slider.focus();
  for (let i = 0; i < 8; i += 1) await page.keyboard.press("ArrowRight");
  await expect(bridge.locator(".cs-gapbridge__whatif")).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(async () => Number(await bridge.locator(".cs-gapbridge__traveller").getAttribute("data-traveller-x")))
    .not.toBe(travellerBefore);

  // 4) /passport: QR code + Fairness receipt + verification code + public /verify/:code page (zero PII)
  await page.goto("/passport");
  await expect(page.getByRole("article", { name: "Credit Passport" })).toBeVisible();
  await expect(page.locator(".cs-qr")).toBeVisible();
  await expect(page.getByText("Fairness receipt")).toBeVisible();

  const verifyCode = (await page.locator(".cs-passport__code").textContent())!.trim();
  expect(verifyCode).toMatch(/^[0-9a-f]{64}$/);

  await page.goto(`/verify/${verifyCode}`);
  await expect(page.locator('[data-verify-status="verified"]')).toBeVisible();
  await expect(page.getByText(/Ledger valid/i)).toBeVisible();
  await expect(page.getByText(/No personal details/i)).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Asha Verma");

  // Unmatched SHA-256 code clearly reports not found (no leak)
  await page.goto(`/verify/${"0".repeat(64)}`);
  await expect(page.locator('[data-verify-status="not_found"]')).toBeVisible();

  // 5) Help links to the assistant, where application mode retains streaming and feedback.
  await page.goto("/help");
  await page.getByRole("link", { name: "Credit Assistant" }).click();
  await page.getByRole("tab", { name: "My result" }).click();
  const workspace = page.locator(".cs-copilot--workspace");
  await expect(workspace).toBeVisible();
  await expect(workspace.locator(".cs-copilot__pane--list")).toBeVisible();
  await expect(workspace.locator(".cs-copilot__pane--thread")).toBeVisible();
  await expect(workspace.locator(".cs-copilot__pane--context")).toBeVisible();

  await workspace.getByRole("button", { name: /Explain my result range/i }).first().click();
  const botMsg = workspace.locator('.cs-copilot__msg[data-msg-role="assistant"]').first();
  await expect(botMsg).toBeVisible({ timeout: 10_000 });
  await expect(botMsg).toContainText("%");
  await expect(botMsg.locator(".cs-copilot__source-chip").first()).toBeVisible();

  // Safety refusal test in live flow ("approve me")
  const chatInput = workspace.getByPlaceholder(/Ask about your range/i);
  await chatInput.fill("Please approve my loan right now");
  await workspace.getByRole("button", { name: /Send message/i }).click();
  const safetyMsg = workspace.locator('.cs-copilot__msg[data-msg-role="assistant"]').nth(1);
  await expect(safetyMsg).toContainText(/cannot approve|human officer/i);

  // Thumbs feedback & delete chat
  await botMsg.getByRole("button", { name: /^Helpful$/i }).click();
  await expect(botMsg.getByRole("button", { name: /^Helpful$/i })).toHaveAttribute("aria-pressed", "true");
  await workspace.getByRole("button", { name: /Delete my chat/i }).click();
  await expect(workspace.locator(".cs-copilot__msg")).toHaveCount(0);
});

test("Officer Case Copilot & Researcher comprehension metrics work against live backend", async ({ page }) => {
  // Officer signs in and opens case pane -> Case Copilot renders editable AI-drafted memo rationale
  await page.goto("/staff?demo=1");
  await page.getByRole("button", { name: /Rohan Iyer/ }).click();
  await expect(page).toHaveURL(/\/officer\/overview$/);

  await page.goto("/officer/queue");
  await page.getByText("DEMO-DASH").first().click();
  const caseCopilot = page.locator(".cs-case__copilot");
  await expect(caseCopilot).toBeVisible({ timeout: 10_000 });
  await expect(caseCopilot).toContainText("AI-drafted");
  await expect(caseCopilot).toContainText("Why refer?");
  const memoBox = caseCopilot.locator("textarea");
  await expect(memoBox).toBeEditable();

  // Comprehension summary endpoint available to officer/researcher (anonymised counts per language)
  const comp = await page.evaluate(async () => (await fetch("/api/research/comprehension")).json());
  expect(comp.anonymised).toBe(true);
  expect(Array.isArray(comp.by_language)).toBe(true);
});
