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
  }, USERS[role]);
}

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
] as const;

async function shellMetrics(page: Page) {
  return page.evaluate(() => {
    const elements = Array.from(
      document.querySelectorAll<HTMLElement>(
        ".cs-topbar a, .cs-topbar button, .cs-workspace__topbar a, .cs-workspace__topbar button",
      ),
    ).filter((element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    });

    const boxes = elements.map((element) => {
      const box = element.getBoundingClientRect();
      return {
        label: (element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 30),
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
      };
    });

    const overlaps: string[] = [];
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) {
          overlaps.push(`${a.label} × ${b.label}`);
        }
      }
    }

    return {
      overlaps,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
}

test("root is the public landing, Try the demo signs in a demo user, then the role home", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1, name: "Fair credit, explained in your language" })).toBeVisible();
  await page.getByRole("link", { name: "Try the demo" }).first().click();
  await expect(page).toHaveURL(/\/staff\?demo=1$/);
  await expect(
    page.getByRole("heading", { name: "Credit decisions you can understand." }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: /One system, two densities/ })).toHaveCount(0);

  await page.getByRole("button", { name: /Asha Verma/ }).click();
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByRole("heading", { name: "Choose your language" })).toBeVisible();
});

test("applicant sees at most seven destinations in the sidebar, and a tab bar on a phone", async ({ page }) => {
  await asRole(page, "applicant");
  await page.goto("/home");

  const sidebar = page.locator(".cs-sidebar");
  const nav = sidebar.getByRole("navigation", { name: "Primary" });
  const labels = ["Home", "My result", "Improve", "Consent", "Help", "Credit Passport", "My business"];
  await expect(nav.getByRole("link")).toHaveCount(labels.length);
  for (const label of labels) {
    await expect(nav.getByRole("link", { name: label })).toBeVisible();
  }
  // "My business" is a hub: it opens its first section, with the others as route tabs.
  await nav.getByRole("link", { name: "My business" }).click();
  const tabs = page.getByRole("navigation", { name: "My business sections" });
  for (const label of ["Enterprise Registry", "Financing", "Economic newsroom"]) {
    await expect(tabs.getByRole("link", { name: label })).toBeVisible();
  }
  await page.goto("/home");

  // On a phone the sidebar gives way to the bottom tab bar.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sidebar).toBeHidden();
  await expect(page.locator(".cs-tabbar").getByRole("link")).toHaveCount(5);
  await page.setViewportSize({ width: 1440, height: 900 });

  await expect(page.getByRole("link", { name: "Overview" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Memo" })).toHaveCount(0);

  await expect(page.locator("html")).toHaveAttribute("data-theme", "day");
  await expect(page.locator(".cs-app")).toHaveAttribute("data-density", "comfortable");
});

test("officer gets a 248px sidebar of at most seven entries, kept on tablets, then a drawer", async ({ page }) => {
  await asRole(page, "officer");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/officer/overview");

  await expect(page.locator(".cs-pill-nav")).toHaveCount(0);
  const sidebar = page.locator(".cs-sidebar");
  await expect(sidebar).toBeVisible();
  expect(await sidebar.evaluate((element) => Math.round(element.getBoundingClientRect().width))).toBe(248);
  const entries = ["Overview", "Queue", "Lending", "Analyse", "Model lab", "Governance", "Regulatory and news"];
  // The brand link above the list is not a destination.
  await expect(sidebar.getByRole("navigation").getByRole("link")).toHaveCount(entries.length);
  for (const label of entries) {
    await expect(sidebar.getByRole("link", { name: label })).toBeVisible();
  }
  // A hub opens its first section, with the others as route tabs.
  await sidebar.getByRole("link", { name: "Governance" }).click();
  await expect(page).toHaveURL(/\/officer\/audit$/);
  const tabs = page.getByRole("navigation", { name: "Governance sections" });
  for (const label of ["Audit", "Memo", "Policies", "Settings"]) {
    await expect(tabs.getByRole("link", { name: label })).toBeVisible();
  }
  await expect(tabs.getByRole("link", { name: "Audit" })).toHaveAttribute("aria-current", "page");
  await page.goto("/officer/overview");

  // Tablet widths (981-1180px) keep the full 248px sidebar with its labels, so officers do not
  // have to guess from icons.
  await page.setViewportSize({ width: 1024, height: 768 });
  expect(await sidebar.evaluate((element) => Math.round(element.getBoundingClientRect().width))).toBe(248);
  await expect(sidebar.getByRole("link", { name: "Overview" })).toBeVisible();
  await expect(sidebar.getByText("Overview", { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sidebar).toBeHidden();
  await page.getByRole("button", { name: "Open menu" }).click();
  const drawer = page.getByRole("dialog", { name: "Officer menu" });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("link", { name: "Queue" })).toBeVisible();

  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
  await expect(page.locator(".cs-app")).toHaveAttribute("data-density", "compact");
});

test("researcher audit is read-only and queue is hidden", async ({ page }) => {
  await asRole(page, "researcher");
  await page.goto("/research/audit");

  const sidebar = page.locator(".cs-sidebar");
  await expect(sidebar.getByRole("link", { name: "Model", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Fairness" })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Claims" })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Audit" })).toBeVisible();
  await expect(sidebar.getByText("Read only")).toBeVisible();
  await expect(page.getByRole("link", { name: "Queue" })).toHaveCount(0);
  await expect(page.getByText("Read only").last()).toBeVisible();
});

test("role access redirects instead of disabling hidden destinations", async ({ page }) => {
  await asRole(page, "applicant");
  await page.goto("/officer/queue");
  await expect(page).toHaveURL(/\/home$/);
});

for (const role of ["applicant", "officer", "researcher"] as const) {
  test(`no overlapping controls or horizontal overflow (${role})`, async ({ page }) => {
    await asRole(page, role);
    const path = { applicant: "/home", officer: "/officer/overview", researcher: "/research/model" }[role];

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const metrics = await shellMetrics(page);
      expect(metrics.scrollWidth, `${role} @ ${viewport.width}`).toBeLessThanOrEqual(metrics.innerWidth);
      expect(metrics.overlaps, `${role} @ ${viewport.width}`).toEqual([]);
    }
  });
}

test("accessibility popover is keyboard reachable and Escape restores focus", async ({ page }) => {
  await asRole(page, "applicant");
  await page.goto("/home");

  const trigger = page.getByRole("button", { name: "Accessibility" });
  await trigger.focus();
  await page.keyboard.press("Enter");

  const panel = page.getByRole("dialog", { name: "Accessibility" });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: "A+", exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Night" })).toBeVisible();
  await expect(panel.getByRole("switch", { name: /Voice/ })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("officer command palette opens on Ctrl+K and navigates", async ({ page }) => {
  await asRole(page, "officer");
  await page.goto("/officer/overview");
  // The shell is a lazily loaded chunk: the shortcut exists once the chrome is on screen.
  await expect(page.getByRole("navigation", { name: "Primary" }).first()).toBeVisible();

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox", { name: "Search commands" }).fill("Queue");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/officer\/queue$/);
});

test("design system is reachable only from the demo menu", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("creditsetu-tour", "1"));
  await asRole(page, "applicant");
  await page.goto("/home");

  await expect(page.getByRole("link", { name: /Design system/ })).toHaveCount(0);

  await page.getByRole("button", { name: /Asha Verma/ }).click();
  await page.getByRole("menuitem", { name: /Design system/ }).click();
  await expect(page).toHaveURL(/\/design$/);
});

test("demo menu switches role, theme and density together", async ({ page }) => {
  await asRole(page, "applicant");
  await page.goto("/home");

  await page.locator(".cs-topbar").getByRole("button", { name: /Asha Verma/ }).click();
  const menu = page.locator(".cs-topbar").getByRole("menu");
  await expect(menu.getByText("Demo", { exact: true })).toBeVisible();
  await menu.getByRole("menuitemradio", { name: /Officer/ }).click();

  await expect(page).toHaveURL(/\/officer\/overview$/);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
  await expect(page.locator(".cs-app")).toHaveAttribute("data-density", "compact");
  await expect(page.getByRole("button", { name: /Rohan Iyer/ })).toBeVisible();
});

for (const role of ["officer", "researcher"] as const) {
  test(`axe: zero serious or critical issues (${role} shell)`, async ({ page }) => {
    await asRole(page, role);
    await page.goto(role === "officer" ? "/officer/overview" : "/research/model");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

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
}
