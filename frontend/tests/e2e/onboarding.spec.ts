import AxeBuilder from "./axe";
import { expect, test, type Page } from "./base";
import { motionSettled } from "./motion-helpers";

type Role = "applicant" | "officer" | "researcher";

const USERS: Record<Role, { name: string; role: Role }> = {
  applicant: { name: "Asha Verma", role: "applicant" },
  officer: { name: "Rohan Iyer", role: "officer" },
  researcher: { name: "Dr. Meera Nair", role: "researcher" },
};

async function asRole(page: Page, role: Role) {
  await page.addInitScript((user) => {
    localStorage.setItem("creditsetu-session", JSON.stringify(user));
    localStorage.removeItem("creditsetu-theme");
    localStorage.removeItem("creditsetu-density");
    localStorage.removeItem("creditsetu-onboarded");
  }, USERS[role]);
}

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
] as const;

const LOGIN_HEADLINE = "Credit decisions you can understand.";

/** "Try demo" on /staff: signs in a seeded demo user (POST /api/auth/demo-login, stubbed). */
async function tryDemo(page: Page, name: "Asha Verma" | "Rohan Iyer" | "Dr. Meera Nair") {
  await page.goto("/staff?demo=1");
  await page.getByRole("button", { name: new RegExp(name) }).click();
}

test("login is a 55/45 split with the brand promise, trust badges and the applicant form", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/login");

  await expect(page.getByRole("heading", { name: LOGIN_HEADLINE })).toBeVisible();
  for (const badge of ["Explainable", "Auditable", "Fair-checked"]) {
    await expect(page.getByText(badge, { exact: true })).toBeVisible();
  }

  // Applicants sign in with an email address and a password; no free-text name, no role choice.
  await expect(page.getByLabel("Email address")).toHaveAttribute("autocomplete", "username");
  await expect(page.getByRole("link", { name: "Forgot password?" })).toHaveAttribute("href", "/forgot-password");
  await expect(page.getByLabel("Password")).toHaveAttribute("type", "password");
  await expect(page.getByLabel(/display name/i)).toHaveCount(0);
  await expect(page.getByRole("radio")).toHaveCount(0);

  const split = await page.evaluate(() => {
    const left = document.querySelector(".cs-login__brand-panel")?.getBoundingClientRect();
    const right = document.querySelector(".cs-login__panel")?.getBoundingClientRect();
    return { left: left?.width ?? 0, right: right?.width ?? 0 };
  });
  const total = split.left + split.right;
  expect(Math.abs(split.left / total - 0.55)).toBeLessThan(0.01);
  expect(Math.abs(split.right / total - 0.45)).toBeLessThan(0.01);

  // Day-first before a role is chosen (the Bharat palette); the card is glass over the hero.
  await expect(page.locator("html")).toHaveAttribute("data-theme", "day");
  await expect(page.locator(".cs-login__card")).toHaveClass(/cs-glass/);
  expect(await page.locator(".cs-login__card").evaluate((el) => getComputedStyle(el).backdropFilter)).toContain("blur");

  await expect(page.getByRole("link", { name: "Create an account" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Try the demo/ })).toBeVisible();
});

test("sign-in pages and the wizard never scroll sideways at 1440, 1024 or 390", async ({ page }) => {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const path of ["/login", "/register", "/staff", "/staff?demo=1"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: LOGIN_HEADLINE })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow, `${path} @ ${viewport.width}`).toBe(false);
    }

    await tryDemo(page, "Asha Verma");
    await expect(page.getByRole("heading", { name: "Choose your language" })).toBeVisible();
    const wizardOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(wizardOverflow, `wizard @ ${viewport.width}`).toBe(false);

    await page.evaluate(() => {
      localStorage.removeItem("creditsetu-session");
      localStorage.removeItem("creditsetu-onboarded");
    });
  }
});

test("officer and researcher continue straight to their role home", async ({ page }) => {
  await tryDemo(page, "Rohan Iyer");
  await expect(page).toHaveURL(/\/officer\/overview$/);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");

  await page.getByRole("button", { name: /Rohan Iyer/ }).click();
  await page.getByRole("menuitem", { name: /Sign out/ }).click();
  await expect(page).toHaveURL(/\/staff$/);                 // staff sign out to the staff sign-in

  await tryDemo(page, "Dr. Meera Nair");
  await expect(page).toHaveURL(/\/research\/model$/);
});

test("a first-time applicant lands on the language step, which gates every other step", async ({
  page,
}) => {
  await tryDemo(page, "Asha Verma");

  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByRole("heading", { name: "Choose your language" })).toBeVisible();
  // Each tile is labelled in its own script, not romanised.
  for (const native of ["हिन्दी", "தமிழ்", "తెలుగు", "ಕನ್ನಡ", "मराठी", "Hinglish"]) {
    await expect(page.getByText(native, { exact: true }).first()).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Back" })).toBeDisabled();
  await expect(page.getByRole("progressbar", { name: "Onboarding progress" })).toHaveAttribute(
    "aria-valuenow",
    "1",
  );

  // A chosen language is remembered and unlocks Continue.
  await page.getByRole("button", { name: /English/ }).click();
  await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "day");
  expect(await page.evaluate(() => localStorage.getItem("creditsetu-lang"))).toBe("en");
});

test("wizard completes with the keyboard only, and Back keeps the language", async ({ page }) => {
  // Signing in by keyboard too: Tab to Asha's Try demo button, Enter.
  await page.goto("/staff?demo=1");
  const asha = page.getByRole("button", { name: /Asha Verma/ });
  await asha.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/welcome$/);

  // The step heading takes focus so the change is announced.
  await expect(page.getByRole("heading", { name: "Choose your language" })).toBeFocused();
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();

  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /English/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /English/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Six remaining language tiles, then Continue.
  for (let index = 0; index < 7; index += 1) await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Continue" })).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(page.getByRole("heading", { name: "What you consent to" })).toBeFocused();
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");

  // First switch is the required consent. Turning it off blocks the step.
  await page.keyboard.press("Tab");
  const decision = page.getByRole("switch", { name: /Use my data for this decision/ });
  await expect(decision).toBeFocused();
  await page.keyboard.press("Space");
  await expect(decision).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
  await page.keyboard.press("Space");
  await expect(decision).toBeChecked();
  await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();

  // Back to language and forward again: the choice survives.
  for (let index = 0; index < 3; index += 1) await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Back" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Choose your language" })).toBeFocused();
  await expect(page.getByRole("button", { name: /English/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();

  for (let index = 0; index < 8; index += 1) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "What you consent to" })).toBeFocused();

  // Consent → data sources.
  await page.keyboard.press("Tab");
  for (let index = 0; index < 4; index += 1) await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Continue" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Where your data comes from" })).toBeFocused();
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");

  // Data sources → result.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Continue" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Your result preview" })).toBeFocused();
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "4");

  // Result → home.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const finish = page.getByRole("button", { name: /Go to my home/ });
  await expect(finish).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByRole("heading", { level: 1, name: /^Namaste/ })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("creditsetu-onboarded"))).toBe("1");
});

test("a completed applicant skips the wizard on the next sign-in", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("creditsetu-onboarded", "1");
  });
  await tryDemo(page, "Asha Verma");
  await expect(page).toHaveURL(/\/home$/);
});

test("officer and researcher cannot open the applicant wizard", async ({ page }) => {
  await asRole(page, "officer");
  await page.goto("/welcome");
  await expect(page).toHaveURL(/\/officer\/overview$/);

  await asRole(page, "researcher");
  await page.goto("/welcome");
  await expect(page).toHaveURL(/\/research\/model$/);
});

test("axe: zero serious or critical issues on login, staff, register and the language step", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: LOGIN_HEADLINE })).toBeVisible();
  await motionSettled(page);
  const login = await new AxeBuilder({ page }).analyze();

  await tryDemo(page, "Asha Verma");
  await expect(page.getByRole("heading", { name: "Choose your language" })).toBeVisible();
  await motionSettled(page);
  const wizard = await new AxeBuilder({ page }).analyze();

  const others = [];
  await page.evaluate(() => localStorage.removeItem("creditsetu-session"));
  for (const path of ["/staff", "/staff?demo=1", "/register"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: LOGIN_HEADLINE })).toBeVisible();
    await motionSettled(page);
    others.push(...(await new AxeBuilder({ page }).analyze()).violations);
  }

  const blocking = [...login.violations, ...wizard.violations, ...others].filter(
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
