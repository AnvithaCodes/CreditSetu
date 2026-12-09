import AxeBuilder from "./axe";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route, installAuthStub } from "./base";
import { MOTION_ON, motionSettled } from "./motion-helpers";

/**
 * The applicant pages that replaced the shell placeholders: /result (Decision Theater +
 * People like you), /improve, /consent, /help, and the welcome wizard. Every API call is
 * stubbed, so each figure asserted here is one the page received.
 */

const FIXTURES = ["tests/e2e/fixtures", "frontend/tests/e2e/fixtures"]
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));
if (!FIXTURES) throw new Error(`fixtures folder not found from ${process.cwd()}`);
const fixture = (name: string) => JSON.parse(readFileSync(resolve(FIXTURES!, name), "utf8"));
const APPLICANT = fixture("applicant.json");
const MODEL_CARD = fixture("model-card.json");
const BANDS = ["APPROVE", "REFER", "REJECT"] as const;

const POINTS = Array.from({ length: 120 }, (_, i) => ({
  id: `p${i}`,
  x: Math.cos(i) * (1 + (i % 5)),
  y: Math.sin(i * 1.7) * (1 + (i % 4)),
  p: 0.6 + (i % 30) / 100,
  band: BANDS[i % 3],
}));

const neighbours = (shift: number) =>
  Array.from({ length: 5 }, (_, i) => ({
    id: `p${i}`,
    distance: 0.2 + i / 10,
    x: -1 + shift + i * 0.2,
    y: 0.5 - i * 0.1,
    p: 0.9, // never shown to the applicant
    band: BANDS[i % 3],
    deltas: [
      { feature: "transaction_frequency", label: "Transaction frequency", applicant: 3, neighbour: 12 + i, delta: 9 + i },
      { feature: "loan_amount_requested", label: "Loan amount requested", applicant: 55000, neighbour: 125000, delta: 70000 },
    ],
  }));

interface Stub {
  consents: Array<Record<string, boolean>>;
  reviews: Array<Record<string, string>>;
  whatIf: Array<Record<string, number>>;
  humanReview?: boolean;
}

async function asApplicant(page: Page, options: { lang?: string; onboarded?: boolean } = {}) {
  await page.addInitScript(({ lang, onboarded }) => {
    localStorage.setItem("creditsetu-session", JSON.stringify({ name: "Asha Verma", role: "applicant" }));
    localStorage.setItem("creditsetu-tour", "1");
    localStorage.setItem("creditsetu-lang", lang);
    if (onboarded) localStorage.setItem("creditsetu-onboarded", "1");
    else localStorage.removeItem("creditsetu-onboarded");
  }, { lang: options.lang ?? "en", onboarded: options.onboarded ?? true });
}

async function stubApi(page: Page, stub: Stub) {
  await page.route(/\/api\//, async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const applicant = {
      ...APPLICANT,
      consents: stub.humanReview === false
        ? [{ id: 1, applicant_id: APPLICANT.applicant_id, created_at: "2026-11-20T10:00:00Z", actor: "asha@example.in", purposes: { decision: true, human_review: false, research: false } }]
        : [],
    };
    if (path === "/api/me/applicant") return route.fulfill({ json: applicant });
    if (path === "/api/model-card") return route.fulfill({ json: MODEL_CARD });
    if (path === "/api/constellation") return route.fulfill({ json: { note: "similarity map, not a risk map", model_version: "v", features: [], explained_variance_ratio: [0.4, 0.2], components: [], n_train: 8000, points: POINTS } });
    if (path === "/api/whatif") {
      const body = req.postDataJSON() as Record<string, number>;
      stub.whatIf.push(body);
      const moved = body.transaction_frequency !== APPLICANT.features.transaction_frequency;
      return route.fulfill({
        json: {
          probability: moved ? 0.79 : APPLICANT.history[APPLICANT.history.length - 1].probability,
          decision: moved ? "APPROVE" : "REFER",
          thresholds: APPLICANT.history[APPLICANT.history.length - 1].thresholds,
          top_contributions: [],
          position: moved ? [0.8, 0.2] : [-1, 0.5],
          neighbours: neighbours(moved ? 1.8 : 0),
        },
      });
    }
    if (path === "/api/me/data-sources") {
      return route.fulfill({
        json: [
          { id: "upi", features: ["transaction_frequency", "transaction_amount_stability", "digital_engagement_score"], retention_days: 730, last_sync: "2026-11-12T16:21:12Z", in_use: true },
          { id: "recharge", features: ["recharge_interval_cv"], retention_days: 365, last_sync: "2026-11-12T16:21:12Z", in_use: true },
          { id: "gst", features: ["inventory_turnover_sim", "business_vintage_months"], retention_days: 2555, last_sync: "2026-11-12T16:21:12Z", in_use: true },
        ],
      });
    }
    if (path === "/api/me/timeline") {
      return route.fulfill({
        json: [
          { at: "2026-11-27T03:08:49Z", kind: "access", by: "officer", detail: { what: "reasons" } },
          { at: "2026-11-12T16:21:12Z", kind: "decision", by: "model", detail: { decision: "REFER", model_version: "v" } },
          { at: "2026-11-12T16:21:12Z", kind: "submitted", by: "you", detail: {} },
        ],
      });
    }
    if (path === "/api/me/review-request" && req.method() === "POST") {
      if (stub.humanReview === false) return route.fulfill({ status: 409, json: { detail: "Allow a person to review first" } });
      const body = req.postDataJSON() as Record<string, string>;
      stub.reviews.push(body);
      return route.fulfill({ status: 201, json: { id: 1, applicant_id: APPLICANT.applicant_id, created_at: "2026-11-27T09:30:00Z", actor: "asha@example.in", kind: "review_request", detail: body, row_hash: "a".repeat(64) } });
    }
    if (/\/api\/applicants\/[0-9A-Z]+\/consent$/.test(path) && req.method() === "POST") {
      const body = req.postDataJSON() as Record<string, boolean>;
      stub.consents.push(body);
      return route.fulfill({ status: 201, json: { id: 2, applicant_id: APPLICANT.applicant_id, created_at: "2026-11-27T09:00:00Z", actor: "asha@example.in", purposes: body, row_hash: "b".repeat(64) } });
    }
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
}

const fresh = (): Stub => ({ consents: [], reviews: [], whatIf: [] });

/** Every card on the page can be read aloud. */
async function everyCardListens(page: Page) {
  const cards = page.locator("main .cs-card");
  const count = await cards.count();
  expect(count).toBeGreaterThan(1);
  for (let i = 0; i < count; i += 1) await expect(cards.nth(i).locator(".cs-cardlisten")).toHaveCount(1);
}

// Motion on (the config default is off): this test is about the motion.
test.describe(() => {
  test.use(MOTION_ON);

  test("/result: the Decision Theater plays once, can be skipped, then stays static", async ({ page }) => {
    await asApplicant(page);
    await stubApi(page, fresh());
    await page.goto("/result");
    const theater = page.locator(".cs-theater");
    // Below the fold it waits to be seen; it plays only once it scrolls into view.
    await expect(theater).toHaveAttribute("data-theater", "pending");
    // The play lasts 1.2s: catch it and press Skip inside the page, in the same tick, so a
    // slow machine cannot miss the window.
    const seen = await page.evaluate(
      () =>
        new Promise<string[]>((resolve) => {
          const el = document.querySelector<HTMLElement>(".cs-theater")!;
          const states: string[] = [];
          const check = () => {
            const state = el.dataset.theater ?? "";
            if (states[states.length - 1] !== state) states.push(state);
            if (state === "playing") {
              const skip = Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.includes("Skip"));
              skip?.click();
            }
            if (state === "static") {
              observer.disconnect();
              resolve(states);
            }
          };
          const observer = new MutationObserver(check);
          observer.observe(el, { attributes: true, attributeFilter: ["data-theater"] });
          el.scrollIntoView({ block: "center" });
          check();
        }),
    );
    expect(seen).toEqual(["pending", "playing", "static"]);
    await expect(theater.getByRole("button", { name: "Skip" })).toHaveCount(0);
    // 7 signal nodes, the real range from the recorded score, chips with the real reasons.
    await expect(theater.locator(".cs-theater__node")).toHaveCount(MODEL_CARD.model.features.length);
    await expect(theater.locator(".cs-theater__range-label")).toHaveText(/^\d+–\d+%$/);
    await expect(theater.locator(".cs-factor__text").first()).toBeVisible();
    // Once per session: a reload shows it already settled.
    await page.reload();
    await page.locator(".cs-theater").scrollIntoViewIfNeeded();
    await expect(page.locator(".cs-theater")).toHaveAttribute("data-theater", "static");
    await everyCardListens(page);
  });
});

test("/result: reduced motion shows the theater static at once", async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  await installAuthStub(page);
  await asApplicant(page);
  await stubApi(page, fresh());
  await page.goto("/result");
  await expect(page.locator(".cs-theater")).toHaveAttribute("data-theater", "static");
  await expect(page.getByRole("button", { name: "Skip" })).toHaveCount(0);
  await context.close();
});

test("/result: People like you shows 5 neighbours and how they differ, never their probability", async ({ page }) => {
  await asApplicant(page);
  await stubApi(page, fresh());
  await page.goto("/result");
  const map = page.locator(".cs-result__people");
  await expect(map.locator(".cs-peoplemap__item")).toHaveCount(5);
  await map.getByRole("button", { name: /Neighbour 1/ }).hover();
  const deltas = map.locator(".cs-peoplemap__deltas");
  await expect(deltas).toContainText("How neighbour 1 differs from you");
  await expect(deltas).toContainText("you 3/mo · them 12/mo");
  // Indian digit grouping on money: ₹1,25,000, never ₹125,000.
  await expect(deltas).toContainText("₹1,25,000");
  expect(await map.textContent()).not.toMatch(/90%|0\.9\b/);
  await expect(map).toContainText("not a risk map");
});

test("/improve: gap to the line, the ladder, and sliders that move the dot (one debounced call)", async ({ page }) => {
  const stub = fresh();
  await asApplicant(page);
  await stubApi(page, stub);
  await page.goto("/improve");
  await expect(page.getByRole("heading", { level: 1, name: "Improve" })).toBeVisible();
  await expect(page.locator(".cs-gapbridge__zone")).toHaveCount(1); // too-close zone shaded
  await expect(page.locator(".cs-gapbridge__caption")).toContainText(/approval line|policy line/);
  const steps = page.locator(".cs-improve__ladder .cs-ladder__step");
  expect(await steps.count()).toBeLessThanOrEqual(3);
  await expect(page.locator(".cs-improve__ladder")).toContainText("would improve your estimate");
  await expect(page.locator(".cs-improve__ladder")).not.toContainText(/guarantee|will be approved/i);

  // Each ladder step carries its own estimate, one /whatif per change, worded, never a number.
  const estimates = page.locator(".cs-ladder__estimate");
  await expect(estimates).toHaveCount(await steps.count());
  for (const text of await estimates.allTextContents()) {
    expect(text).toMatch(/^On its own:/);
    expect(text).not.toMatch(/\d/);
  }

  const dot = page.locator(".cs-peoplemap__me");
  await expect(dot).toHaveAttribute("data-me-x", /\d/);
  const before = await dot.getAttribute("data-me-x");
  const baseline = stub.whatIf.length;
  const slider = page.getByRole("slider", { name: "Transaction frequency" });
  await slider.focus();
  // Six changes inside one tick, like a key held down (as in home.spec): six awaited key
  // presses could each outlast the 400 ms debounce on a loaded machine, so the test measured
  // machine speed rather than the debounce. It failed 1 run in 3 on the base commit too.
  await slider.evaluate((input: HTMLInputElement) => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const step = Number(input.step) || 1;
    for (let index = 0; index < 6; index += 1) {
      setValue.call(input, String(Math.min(Number(input.max), Number(input.value) + step)));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  await expect(page.locator(".cs-gapbridge__whatif")).toHaveCount(1);
  await expect.poll(() => dot.getAttribute("data-me-x")).not.toBe(before);
  expect(stub.whatIf.length - baseline).toBe(1); // six key presses, one /whatif
  await expect(page.locator(".cs-peoplemap__ghost")).toHaveCount(1); // where you were
  await everyCardListens(page);
});

test("/consent: switches write ledger events, data sources and the access timeline come from the API", async ({ page }) => {
  const stub = fresh();
  await asApplicant(page);
  await stubApi(page, stub);
  await page.goto("/consent");
  const cards = page.locator(".cs-sourcecard");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toContainText("UPI payments");
  await expect(cards.nth(0)).toContainText("2 years");
  await expect(cards.nth(1)).toContainText("1 year");
  await expect(cards.nth(0)).toContainText("12 Nov 2026");
  await expect(page.locator(".cs-timeline__item")).toHaveCount(3);
  await expect(page.locator(".cs-timeline__item").first()).toContainText("An officer viewed your reasons");

  // Withdrawing consent for decisions is a ledger event with the full state.
  const decision = page.getByRole("switch", { name: /Use my data for this decision/ });
  await decision.focus();
  await page.keyboard.press("Space");
  await expect(page.locator(".cs-consent__status")).toContainText("Recorded in the tamper-evident ledger");
  expect(stub.consents.at(-1)).toEqual({ decision: false, human_review: true, research: false });
  await everyCardListens(page);
});

test("/help: ask for a review (ledger), glossary, FAQ accordion, voice help", async ({ page }) => {
  const stub = fresh();
  await asApplicant(page);
  await stubApi(page, stub);
  await page.goto("/help");
  await page.getByLabel(/Anything the officer should know/).fill("My GST for March was late.");
  await page.getByRole("button", { name: "Ask for a review" }).click();
  await expect(page.locator(".cs-helppage__status")).toContainText("Recorded in the ledger");
  expect(stub.reviews).toEqual([{ message: "My GST for March was late." }]);

  await expect(page.locator(".cs-glossary dt")).toHaveCount(8);
  const faq = page.locator(".cs-faq__item").nth(1);
  await expect(faq.locator(".cs-faq__a")).toBeHidden();
  await faq.locator("summary").click();
  await expect(faq.locator(".cs-faq__a")).toBeVisible();
  await expect(faq.locator(".cs-faq__a")).toContainText("No.");
  await expect(page.locator(".cs-helppage__commands li")).toHaveCount(4);
  await everyCardListens(page);
});

test("/help: without consent for human review, asking is blocked and says why", async ({ page }) => {
  const stub = { ...fresh(), humanReview: false };
  await asApplicant(page);
  await stubApi(page, stub);
  await page.goto("/help");
  await expect(page.locator(".cs-helppage__blocked")).toContainText("Allow a person to review");
  await expect(page.getByRole("button", { name: "Ask for a review" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Manage consent/ })).toHaveAttribute("href", "/consent");
});

test("every applicant page is localised: Tamil headings, Hindi dates", async ({ page, browser }) => {
  await asApplicant(page, { lang: "ta" });
  await stubApi(page, fresh());
  for (const [path, heading] of [
    ["/improve", "மேம்பாடு"],
    ["/consent", "ஒப்புதல் மற்றும் தரவு"],
    ["/help", "உதவி"],
    ["/result", "என் முடிவு"],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  }
  const context = await browser.newContext();
  const hi = await context.newPage();
  await installAuthStub(hi);
  await asApplicant(hi, { lang: "hi" });
  await stubApi(hi, fresh());
  await hi.goto("/consent");
  await expect(hi.locator(".cs-sourcecard").first()).toContainText("2 वर्ष");
  await expect(hi.locator(".cs-sourcecard").first()).toContainText("नव॰"); // Hindi month, Latin digits
  await context.close();
});

test("welcome wizard: a spoken sample per language, real sources and result, consent saved", async ({ page }) => {
  const stub = fresh();
  await asApplicant(page, { onboarded: false });
  await page.addInitScript(() => {
    const w = window as unknown as { spoken: Array<[string, string]> };
    w.spoken = [];
    const synth = {
      getVoices: () => ["en-IN", "hi-IN", "ta-IN"].map((lang) => ({ lang, name: lang, default: false, localService: true, voiceURI: lang })),
      addEventListener: () => {},
      removeEventListener: () => {},
      cancel: () => {},
      speak: (u: { text: string; lang: string; onend?: () => void }) => {
        w.spoken.push([u.lang, u.text]);
        setTimeout(() => u.onend?.(), 50);
      },
    };
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    class Utterance {
      text: string;
      lang = "";
      voice = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: Utterance, configurable: true });
  });
  await stubApi(page, stub);
  await page.goto("/welcome");
  await page.getByRole("button", { name: /தமிழ்/ }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { spoken: Array<[string, string]> }).spoken.at(-1)?.[1] ?? "")).toContain("தமிழில்");
  await page.getByRole("button", { name: /English/ }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { spoken: Array<[string, string]> }).spoken.at(-1)?.[1] ?? "")).toContain("in English");

  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click(); // leaves consent: recorded
  await expect.poll(() => stub.consents.length).toBe(1);
  expect(stub.consents[0]).toEqual({ decision: true, human_review: true, research: false });
  await expect(page.locator(".cs-wizard__source")).toHaveCount(3);
  await expect(page.locator(".cs-wizard__sources")).toContainText("Mobile recharges");
  await expect(page.locator(".cs-wizard__sources")).not.toContainText(/Bank statements|bureau/i); // not model inputs
  await page.getByRole("button", { name: "Continue" }).click();
  // The preview is the real decision, never a promise or an invented limit.
  await expect(page.locator(".cs-wizard__result")).toContainText(/Too close to call|line/);
  await expect(page.locator(".cs-wizard__result")).not.toContainText(/Likely approved|indicative limit|2,00,000/);
  await expect(page.locator(".cs-wizard__result .cs-bandgauge")).toHaveCount(1);
});

test("axe: zero serious or critical issues on /result, /improve, /consent and /help", async ({ page }) => {
  await asApplicant(page);
  await stubApi(page, fresh());
  const blocking: unknown[] = [];
  for (const path of ["/result", "/improve", "/consent", "/help"]) {
    await page.goto(`${path}?motion=off`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // The page's data has loaded: no skeleton or "Loading" status left to scan.
    await expect(page.locator('.cs-skeleton, [aria-label^="Loading"]')).toHaveCount(0);
    await motionSettled(page);
    const results = await new AxeBuilder({ page }).analyze();
    blocking.push(...results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => [path, v.id, v.nodes.map((n) => n.target)]));
  }
  expect(blocking).toEqual([]);
});
