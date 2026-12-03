import AxeBuilder from "@axe-core/playwright";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route, e2eId } from "./base";
import { motionSettled } from "./motion-helpers";

/**
 * Applicant dashboard (bento grid) acceptance tests.
 *
 * Every API call is intercepted and answered from the fixtures in
 * `tests/e2e/fixtures`, so the assertions below are deterministic and do not
 * depend on the live FastAPI service.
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

interface Stub {
  list?: unknown;
  detail?: unknown;
  card?: unknown;
  whatIf?: Record<string, unknown>;
  /** When true, /applicants answers 500 — flip it to prove the retry works. */
  failing?: boolean;
  /** When true, /me/applicant answers 404: nothing is linked to the demo identity. */
  unlinked?: boolean;
  /** X-Demo-Identity headers the page sent to /me/applicant (none: the session cookie says who). */
  identities?: string[];
  /** Bodies + identity of POST /applicants/{id}/consent; consentFails answers 500. */
  consents?: Array<{ body: Record<string, boolean>; identity: string }>;
  consentFails?: boolean;
  /** Called once per /whatif request, for debounce assertions. */
  onWhatIf?: () => void;
}

async function stubApi(page: Page, stub: Stub = {}) {
  await page.route(/\/api\//, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;

    if (/^\/api\/applicants\/[0-9A-Z]+\/consent$/.test(path) && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Record<string, boolean>;
      stub.consents?.push({ body, identity: route.request().headers()["x-demo-identity"] ?? "" });
      if (stub.consentFails) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ detail: "The ledger did not answer." }),
        });
        return;
      }
      await route.fulfill({
        status: 201,
        json: { id: 1, applicant_id: e2eId(9), created_at: "2026-11-26T10:42:00+00:00", actor: "asha@example.in",
                purposes: body, prev_hash: "0".repeat(64), row_hash: "a".repeat(64) },
      });
      return;
    }

    if (path === "/api/me/applicant") {
      stub.identities?.push(route.request().headers()["x-demo-identity"] ?? "");
      if (stub.failing) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ detail: "the scoring service did not answer" }),
        });
        return;
      }
      if (stub.unlinked) {
        await route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ detail: "No application is linked to this demo identity" }),
        });
        return;
      }
      await route.fulfill({ json: stub.detail ?? APPLICANT });
      return;
    }

    if (path === "/api/me/data-sources") {
      if (stub.failing) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ detail: "the scoring service did not answer" }),
        });
        return;
      }
      await route.fulfill({
        json: [
          { id: "upi", features: ["transaction_frequency", "transaction_amount_stability", "digital_engagement_score"], retention_days: 730, last_sync: "2026-11-20T09:00:00Z", in_use: true },
          { id: "recharge", features: ["recharge_interval_cv"], retention_days: 365, last_sync: "2026-11-20T09:00:00Z", in_use: true },
          { id: "gst", features: ["inventory_turnover_sim", "business_vintage_months"], retention_days: 2555, last_sync: "2026-11-20T09:00:00Z", in_use: true },
        ],
      });
      return;
    }

    if (path === "/api/applicants") {
      if (stub.failing) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ detail: "the scoring service did not answer" }),
        });
        return;
      }
      await route.fulfill({ json: stub.list ?? APPLICANTS });
      return;
    }

    if (/^\/api\/applicants\/[0-9A-Z]+$/.test(path)) {
      await route.fulfill({ json: stub.detail ?? APPLICANT });
      return;
    }

    if (path === "/api/model-card") {
      await route.fulfill({ json: stub.card ?? MODEL_CARD });
      return;
    }

    if (path === "/api/whatif") {
      stub.onWhatIf?.();
      await route.fulfill({
        json: stub.whatIf ?? {
          probability: 0.76,
          decision: "REFER",
          thresholds: { approve: 0.7566, refer: 0.7491 },
          top_contributions: [],
        },
      });
      return;
    }

    await route.fallback();
  });
}

async function openDashboard(page: Page, stub: Stub = {}) {
  await page.addInitScript(() => {
    localStorage.setItem(
      "creditsetu-session",
      JSON.stringify({ name: "Asha Verma", role: "applicant" }),
    );
    localStorage.removeItem("creditsetu-theme");
    localStorage.removeItem("creditsetu-density");
    localStorage.removeItem("creditsetu-onboarded");
    // Most tests do not want the coachmark in the way.
    localStorage.setItem("creditsetu-tour", "1");
  });
  await stubApi(page, stub);
  await page.goto("/home");
  await expect(page.getByRole("heading", { level: 1, name: /^Namaste/ })).toBeVisible();
  await motionSettled(page);
}


/** Every standalone percentage written as HTML text (SVG ticks excluded). */
async function htmlPercentages(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!(node instanceof Text)) continue;
      if (node.parentElement?.closest("svg")) continue;
      for (const match of (node.textContent ?? "").matchAll(/\b\d{1,3}(?:\.\d+)?%/g)) {
        out.push(match[0]);
      }
    }
    return out;
  });
}

test("the 12-column grid fits 1440 and lays out three tidy rows", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDashboard(page);

  // No sideways scroll — the acceptance bar for "no scroll-jank".
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(
    false,
  );

  const boxes = await page.evaluate(() => {
    const read = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        column: style.gridColumnStart,
        top: Math.round(rect.top + window.scrollY),
        bottom: Math.round(rect.bottom + window.scrollY),
        width: Math.round(rect.width),
      };
    };
    return {
      hero: read(".cs-tile--hero"),
      status: read(".cs-tile--status"),
      reasons: read(".cs-tile--reasons"),
      goals: read(".cs-tile--goals"),
      whatif: read(".cs-tile--whatif"),
      consent: read(".cs-tile--consent"),
    };
  });

  for (const [name, tile] of Object.entries(boxes)) {
    expect(tile, `${name} tile should render`).not.toBeNull();
  }

  // Row A: 8 + 4. Row B: 6 + 6. Row C: 8 + 4.
  expect(boxes.hero!.column).toContain("span 8");
  expect(boxes.status!.column).toContain("span 4");
  expect(boxes.reasons!.column).toContain("span 6");
  expect(boxes.goals!.column).toContain("span 6");
  expect(boxes.whatif!.column).toContain("span 8");
  expect(boxes.consent!.column).toContain("span 4");

  // Each pair shares a row, and the rows never overlap.
  expect(Math.abs(boxes.hero!.top - boxes.status!.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(boxes.reasons!.top - boxes.goals!.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(boxes.whatif!.top - boxes.consent!.top)).toBeLessThanOrEqual(1);
  expect(boxes.hero!.bottom).toBeLessThanOrEqual(boxes.reasons!.top + 1);
  expect(boxes.reasons!.bottom).toBeLessThanOrEqual(boxes.whatif!.top + 1);

  // The wider tile really is wider than its neighbour.
  expect(boxes.hero!.width).toBeGreaterThan(boxes.status!.width);
  expect(boxes.whatif!.width).toBeGreaterThan(boxes.consent!.width);
  expect(Math.abs(boxes.reasons!.width - boxes.goals!.width)).toBeLessThanOrEqual(2);

  // Everything the brief asks for is on screen or one short scroll away.
  await expect(page.getByRole("heading", { name: "Likelihood" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Where your application is" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Why this result" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Path to approval" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Try changes" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your data and consent" })).toBeVisible();
});

test("the estimate is an honest range with the too-close state, never one number", async ({
  page,
}) => {
  await openDashboard(page);

  // The readout is a range in Sora 64px, e.g. 71–78%.
  const numeral = page.locator(".cs-bandgauge__numeral");
  await expect(numeral).toHaveText(/^\d{2}–\d{2}%$/);
  await expect(numeral).toHaveCSS("font-size", "64px");

  // The interval straddles a policy line, so no verdict is offered.
  await expect(page.getByText("Too close to call, an officer will review")).toBeVisible();
  await expect(page.locator(".cs-bandgauge__range")).toHaveText("Too close to call");

  // The one-sentence summary and the caption never carry a number at all.
  await expect(page.locator(".cs-hero__summary")).not.toHaveText(/\d/);
  await expect(page.locator(".cs-hero__note").first()).not.toHaveText(/75/);

  // Nothing on the page writes the score as a bare percentage. (95% is the
  // confidence level and the ladder bars are progress, not a likelihood.)
  const percentages = await htmlPercentages(page);
  expect(percentages).not.toContain("75%");
  expect(percentages).not.toContain("75.03%");
  expect(percentages).not.toContain("0.7503");

  // The gauge is announced as a range too.
  const label = await page.locator(".cs-bandgauge svg").getAttribute("aria-label");
  expect(label).toContain("Too close to call");
  expect(label).toMatch(/\d+ percent/);

  // The decision receipt is one click away and quotes the policy lines.
  await page.getByRole("button", { name: /View decision receipt/ }).click();
  const dialog = page.getByRole("dialog", { name: "Decision receipt" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Officer review at 75%, approval at 76%");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
});

test("the grid collapses to a single column under 800px", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 844 });
  await openDashboard(page);

  for (const width of [768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/home");
    await expect(page.getByRole("heading", { level: 1, name: /^Namaste/ })).toBeVisible();
    await motionSettled(page);

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      `horizontal overflow @ ${width}`,
    ).toBe(false);

    const tiles = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".cs-tile")).map((element) => {
        const rect = element.getBoundingClientRect();
        return { left: Math.round(rect.left), width: Math.round(rect.width) };
      }),
    );
    expect(tiles, `expected eight tiles @ ${width}`).toHaveLength(8);
    for (const tile of tiles) {
      expect(tile.left, `tile left @ ${width}`).toBe(tiles[0].left);
      expect(tile.width, `tile width @ ${width}`).toBe(tiles[0].width);
      expect(tile.width).toBeLessThanOrEqual(width);
    }
  }
});

test("factor chips expand and the tour dismisses with the keyboard only", async ({ page }) => {
  await page.addInitScript((user) => {
    localStorage.setItem("creditsetu-session", JSON.stringify(user));
    localStorage.removeItem("creditsetu-theme");
    // The coachmark only ever appears on a first visit.
    if (window.location.search.includes("first-visit")) {
      localStorage.removeItem("creditsetu-tour");
    }
  }, { name: "Asha Verma", role: "applicant" });
  await stubApi(page);
  await page.goto("/home?first-visit");
  await expect(page.getByRole("heading", { level: 1, name: /^Namaste/ })).toBeVisible();

  // --- coachmark tour: three steps, dismissible, parked away from the gauge ---
  await expect(page.locator(".cs-tour")).toBeVisible();
  await expect(page.locator(".cs-tour__title")).toBeFocused();
  await expect(page.getByText("Step 1 of 3")).toBeVisible();

  const gauge = await page.locator(".cs-bandgauge__stage").boundingBox();
  const tour = await page.locator(".cs-tour").boundingBox();
  expect(gauge && tour).not.toBeNull();
  const overlaps = !(
    tour!.x + tour!.width <= gauge!.x ||
    gauge!.x + gauge!.width <= tour!.x ||
    tour!.y + tour!.height <= gauge!.y ||
    gauge!.y + gauge!.height <= tour!.y
  );
  expect(overlaps, "the tour must not cover the gauge").toBe(false);

  // From the focused title, Tab reaches Skip and then the primary action.
  const runTourStep = async (action: "Next" | "Got it") => {
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Skip" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: action })).toBeFocused();
    await page.keyboard.press("Enter");
  };

  await runTourStep("Next");
  await expect(page.getByText("Step 2 of 3")).toBeVisible();
  await expect(page.locator(".cs-tour__title")).toBeFocused();

  await runTourStep("Next");
  await expect(page.getByText("Step 3 of 3")).toBeVisible();
  await expect(page.locator(".cs-tour__title")).toBeFocused();

  await runTourStep("Got it");
  await expect(page.locator(".cs-tour")).toHaveCount(0);

  // Dismissal is remembered.
  expect(await page.evaluate(() => localStorage.getItem("creditsetu-tour"))).toBe("1");
  await page.goto("/home");
  await expect(page.getByRole("heading", { level: 1, name: /^Namaste/ })).toBeVisible();
  await expect(page.locator(".cs-tour")).toHaveCount(0);

  // --- a factor chip opens with Enter and closes with Space ---
  const chip = page.locator(".cs-factor__toggle").first();
  await chip.focus();
  await expect(chip).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(chip).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".cs-factor__detail").first()).toBeVisible();

  await page.keyboard.press("Space");
  await expect(chip).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".cs-factor__detail").first()).toBeHidden();
});

test("what-if sliders debounce into one /whatif call and ghost the gauge", async ({ page }) => {
  let calls = 0;
  await openDashboard(page, { onWhatIf: () => (calls += 1) });

  const slider = page.locator("#whatif-transaction_frequency");
  await expect(slider).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /Move a slider/ })).toBeVisible();

  await slider.focus();
  // Five changes inside one tick, like a key held down. Five awaited keyboard.press() calls
  // could each take longer than the 400 ms debounce on a loaded CI runner, so the test
  // measured runner speed rather than the debounce.
  await slider.evaluate((input: HTMLInputElement) => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const step = Number(input.step) || 1;
    for (let index = 0; index < 5; index += 1) {
      setValue.call(input, String(Math.min(Number(input.max), Number(input.value) + step)));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });

  // The sentence appears under the gauge and beside the sliders.
  await expect(page.locator(".cs-whatif__status").getByText(/would move a little higher/)).toBeVisible();
  await expect(page.locator(".cs-hero__note").getByText(/would move a little higher/)).toBeVisible();
  expect(calls, "the debounce must collapse rapid changes into one request").toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(
    false,
  );
});

test("axe: zero serious or critical issues on the dashboard", async ({ page }) => {
  await openDashboard(page);
  await expect(page.locator(".cs-tile--consent")).toBeVisible();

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

test("the dashboard reads the signed-in applicant's own application, with no identity header", async ({ page }) => {
  const stub: Stub = { identities: [] };
  await openDashboard(page, stub);
  await expect(page.getByRole("heading", { name: "Likelihood" })).toBeVisible();
  // The session (an httpOnly cookie) says whose application it is; nothing client-chosen.
  expect(stub.identities!.length).toBeGreaterThan(0);
  expect(new Set(stub.identities)).toEqual(new Set([""]));
});

test("an account without an application is offered the wizard, never another applicant", async ({ page }) => {
  await openDashboard(page, { unlinked: true });
  await expect(page.getByText("You have not started an application yet")).toBeVisible();
  await expect(page.getByText(/Welcome, Asha Verma/)).toBeVisible();
  await expect(page.locator(".cs-tile")).toHaveCount(0);
  await page.getByRole("button", { name: "Start your application" }).click();
  await expect(page).toHaveURL(/\/welcome$/);
});

test("the empty state appears when the linked application has no decision", async ({ page }) => {
  await openDashboard(page, { detail: { ...APPLICANT, history: [] } });

  await expect(page.getByText("No application yet")).toBeVisible();
  await expect(page.getByText(/Once an application is scored/)).toBeVisible();
  await expect(page.locator(".cs-tile")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Check again/ })).toBeVisible();
});

test("an API failure shows an error state whose retry recovers", async ({ page }) => {
  const stub: Stub = { failing: true };
  await openDashboard(page, stub);

  await expect(page.getByText("We could not load your application")).toBeVisible();
  await expect(page.locator(".cs-empty__text").filter({ hasText: /did not answer/ })).toBeVisible();
  // The failed read also raises the global API-error toast.
  await expect(page.locator(".cs-apitoast .cs-toast")).toContainText("The server did not answer");
  await expect(page.locator(".cs-tile")).toHaveCount(0);

  stub.failing = false;
  await page.getByRole("button", { name: /Try again/ }).click();
  await expect(page.getByRole("heading", { name: "Likelihood" })).toBeVisible();
  await expect(page.locator(".cs-tile")).toHaveCount(8);
});

test("every card has Listen and the voice box accepts typed commands", async ({ page }) => {
  // A deterministic speech engine: headless Chromium ships no voices, so the
  // read-along would otherwise fall back to the no-voice message.
  await page.addInitScript(() => {
    const voice = { lang: "en-IN", name: "Test voice", default: true, localService: true, voiceURI: "test" };
    let pending: (() => void) | null = null;
    const synth = {
      getVoices: () => [voice],
      addEventListener: () => {},
      removeEventListener: () => {},
      cancel: () => {
        pending?.();
        pending = null;
      },
      speak: (utterance: { onend?: (event: unknown) => void }) => {
        pending = () => {
          pending = null;
          utterance.onend?.({ type: "end" });
        };
      },
    };
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    class FakeUtterance {
      text: string;
      lang = "";
      voice = null;
      onend: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      value: FakeUtterance,
      configurable: true,
    });
  });
  await openDashboard(page);

  // One Listen control per card that has something to read (quick actions is navigation only),
  // plus the whole-page "Read aloud" beside the greeting.
  for (const tile of ["hero", "status", "sources", "reasons", "goals", "whatif", "consent"]) {
    await expect(page.locator(`.cs-tile--${tile} .cs-cardlisten`), tile).toHaveCount(1);
  }
  await expect(page.locator(".cs-bento__head .cs-cardlisten")).toHaveCount(1);

  const reasons = page.locator(".cs-tile--reasons");
  await reasons.getByRole("button", { name: /Read aloud/ }).click();
  await expect(reasons.locator(".cs-cardlisten__readalong")).toBeVisible();
  await expect(reasons.locator(".cs-cardlisten__sentence--active")).toHaveCount(1);
  await reasons.getByRole("button", { name: /Stop/ }).click();
  await expect(reasons.locator(".cs-cardlisten__readalong")).toHaveCount(0);

  // Typed fallback works without SpeechRecognition.
  const box = page.getByRole("textbox", { name: "Voice commands" });
  await box.fill("make me a sandwich");
  await box.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: /didn't get that/i })).toBeVisible();
});

test("Listen says so when the browser has no voice for the language", async ({ page }) => {
  // No installed voices: the control must explain the fallback instead of
  // silently doing nothing (and must not start a read-along).
  await page.addInitScript(() => {
    const synth = {
      getVoices: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
      cancel: () => {},
      speak: () => {},
    };
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  });
  await openDashboard(page);

  const likelihood = page.locator(".cs-tile--hero");
  await likelihood.getByRole("button", { name: /Read aloud/ }).click();

  await expect(likelihood.locator(".cs-cardlisten__msg")).toHaveText(/No .* voice is available/i);
  await expect(likelihood.locator(".cs-cardlisten__readalong")).toHaveCount(0);
});


test("each consent switch records the full state in the ledger, as the signed-in applicant", async ({ page }) => {
  const stub: Stub = { consents: [] };
  await openDashboard(page, stub);
  const tile = page.locator(".cs-tile--consent");
  await expect(tile.getByRole("status")).toHaveText(
    "These are the defaults. Nothing is recorded until you change a switch.",
  );
  await tile.getByRole("switch", { name: /Help improve the model/ }).focus();
  await page.keyboard.press("Space");
  await expect(tile.getByRole("status")).toContainText("Recorded in the tamper-evident ledger");
  await expect(tile.getByRole("switch", { name: /Help improve the model/ })).toBeChecked();
  expect(stub.consents).toEqual([
    { body: { decision: true, human_review: true, research: true }, identity: "" },   // the session is the actor
  ]);
});

test("a consent that fails to record reverts the switch and says so", async ({ page }) => {
  const stub: Stub = { consents: [], consentFails: true };
  await openDashboard(page, stub);
  const tile = page.locator(".cs-tile--consent");
  const research = tile.getByRole("switch", { name: /Help improve the model/ });
  await research.focus();
  await page.keyboard.press("Space");
  await expect(tile.getByRole("status")).toContainText("Not recorded: The ledger did not answer.");
  await expect(tile.getByRole("status")).toContainText("Your previous choice still stands.");
  await expect(research).not.toBeChecked();
});

test("the switches start from the newest recorded consent", async ({ page }) => {
  const consents = [
    { id: 1, applicant_id: e2eId(9), created_at: "2026-11-20T09:00:00+00:00", actor: "asha@example.in",
      purposes: { decision: true, human_review: true, research: true } },
    { id: 2, applicant_id: e2eId(9), created_at: "2026-11-21T09:00:00+00:00", actor: "asha@example.in",
      purposes: { decision: true, human_review: false, research: false } },
  ];
  await openDashboard(page, { detail: { ...APPLICANT, consents } });
  const tile = page.locator(".cs-tile--consent");
  await expect(tile.getByRole("switch", { name: /Allow a person to review/ })).not.toBeChecked();
  await expect(tile.getByRole("switch", { name: /Help improve the model/ })).not.toBeChecked();
  await expect(tile.getByRole("status")).toContainText("Recorded in the tamper-evident ledger");
});
