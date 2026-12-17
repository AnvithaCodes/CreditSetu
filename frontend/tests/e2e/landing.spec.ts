import AxeBuilder from "./axe";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route, e2eId, installAuthStub } from "./base";
import { MOTION_ON, motionSettled, nextFrames } from "./motion-helpers";

/**
 * Public landing ("/") and the /login hero. API answers are stubbed (fixtures + generated
 * constellation points), so every figure asserted here is one the page received.
 */

const FIXTURES = ["tests/e2e/fixtures", "frontend/tests/e2e/fixtures"]
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));
if (!FIXTURES) throw new Error(`fixtures folder not found from ${process.cwd()}`);
const MODEL_CARD = JSON.parse(readFileSync(resolve(FIXTURES, "model-card.json"), "utf8"));

const BANDS = ["APPROVE", "REFER", "REJECT"] as const;
const N_POINTS = 420;
const POINTS = Array.from({ length: N_POINTS }, (_, i) => ({
  id: `n${i.toString(16)}`,
  x: Math.cos(i * 0.7) * (1 + (i % 9) / 3),
  y: Math.sin(i * 1.1) * (1 + (i % 7) / 3),
  p: 0.6 + (i % 35) / 100,
  band: BANDS[i % 3],
  loan_amount: 15000 + (i % 40) * 2500,
}));

const SUMMARY = {
  generated_at: "2026-11-26T10:00:00Z",
  total_applicants: 900,
  total_scores: 1234,
  simulation_scores: 0,
  pending_refers: 12,
  approval_rate: 0.6,
  median_decision_hours: 0.5,
  model_version: "v",
  model_versions: 1,
  drift: false,
  thresholds: MODEL_CARD.thresholds,
  bands: [],
};

const CLAIMS = {
  source: "full",
  file: "outputs/results.json",
  claims: [
    { id: "AUD-1", section: "D / RQ5", statement: "The audit raises no false alarm.", status: "PASS", evidence: "10/10" },
    { id: "AUD-2", section: "D / RQ5", statement: "The audit flags every disparity.", status: "PASS", evidence: "10/10" },
    { id: "AUD-3", section: "D / RQ5", statement: "Bias is attributed correctly.", status: "FAIL", evidence: "4/10" },
    { id: "CAL-1", section: "B / RQ1", statement: "Not a fairness claim.", status: "PASS", evidence: "" },
  ],
};

/** One SSE frame per connection; EventSource reconnects (retry) and receives it again. */
const STREAM =
  "retry: 400\n\n" +
  `id: 1\nevent: decision\ndata: ${JSON.stringify({
    score_id: 1, applicant_id: e2eId(1), decision: "REFER", probability: 0.74, model_version: "v",
    scored_at: "2026-11-26T10:00:00Z", source: "simulation",
  })}\n\n`;

/** The sample passport GET /api/public/landing carries: scored from a synthetic sample,
 *  held by nobody, so no verification code. */
const SAMPLE_PASSPORT = {
  label: "Borderline (refer)", decision: "REFER",
  band: { label: "70%–75%", mean_predicted: 0.7488, observed: 0.67, n: 600 },
  probability_range: { low: 0.7126, high: 0.7818, estimate: 0.7488, n: 600, confidence: 0.95 },
  verification_code: null, synthetic: true, sample: true,
};
/** The impact band's other two live figures (GET /api/public/landing). */
const LEDGER = { valid: true, rows: 1240, chains: 5 };
const CLAIMS_SUMMARY = { source: "full", total: 34, verified: 33 };
const signedOutCalls: string[] = [];

async function stub(page: Page, options: { stream?: boolean } = {}) {
  await page.route(/\/api\//, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    signedOutCalls.push(path);
    if (path === "/api/public/landing") {
      return route.fulfill({
        json: {
          summary: { total_scores: SUMMARY.total_scores, simulation_scores: 0, median_decision_hours: SUMMARY.median_decision_hours },
          ledger: LEDGER,
          claims_summary: CLAIMS_SUMMARY,
          claims: { source: CLAIMS.source, rows: CLAIMS.claims },
          card: MODEL_CARD,
          constellation: { note: "similarity map, not a risk map", model_version: "v", features: [], explained_variance_ratio: [0.4, 0.2], components: [], n_train: 8000, points: POINTS },
          sample_passport: SAMPLE_PASSPORT,
        },
      });
    }
    if (path === "/api/public/summary") {
      return route.fulfill({ json: { total_scores: SUMMARY.total_scores, simulation_scores: 0, median_decision_hours: SUMMARY.median_decision_hours } });
    }
    if (path === "/api/public/stream") {
      return options.stream
        ? route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream" }, body: STREAM })
        : route.fulfill({ status: 503, body: "" });
    }
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
}

const counter = (page: Page, label: string) => page.locator(".cs-landing__counter").filter({ hasText: label });

test("signed out, / is the landing: greeting, hero, live counters from the API, five sections", async ({ page }) => {
  await stub(page);
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "day"); // day-first (Bharat palette)
  await expect(page.locator(".cs-landing__namaste")).toHaveText("Namaste");
  await expect(page.getByRole("heading", { level: 1, name: "Fair credit, explained in your language" })).toBeVisible();
  await expect(page.locator(".cs-demo-strip")).toHaveCount(0); // the "Demo: synthetic data" strip was removed
  // Honest badges: the SDG target and the RBI principles, as a research prototype.
  const badges = page.getByRole("list", { name: "Commitments" });
  await expect(badges).toContainText("UN SDG 9.3");
  await expect(badges).toContainText("Aligned with RBI FREE-AI principles");
  await expect(badges).toContainText("Research prototype");
  await expect(page.getByText(/RBI Compliant|RBI approved/i)).toHaveCount(0);

  // Our impact: every figure is the API's.
  await expect(counter(page, "Decisions scored")).toContainText("1,234");
  await expect(counter(page, "Claims verified")).toContainText("33 of 34");
  await expect(counter(page, "Decision ledger")).toContainText("Verified");
  await expect(counter(page, "Decision ledger")).toContainText("1,240 records across 5 hash chains");
  // Signed out, the landing reads only the public endpoints (and asks who is signed in).
  expect(signedOutCalls.filter((p) => !p.startsWith("/api/public/") && p !== "/api/health" && p !== "/api/auth/me")).toEqual([]);

  for (const id of ["about", "features", "businesses", "resources", "impact"]) {
    await expect(page.locator(`section#${id}`)).toHaveCount(1);
  }
  // The model's own inputs only (the card also describes age, which the model does not use).
  await expect(page.locator(".cs-landing__signals li")).toHaveCount(MODEL_CARD.model.features.length);
  await expect(page.locator("#fairness .cs-landing__claim")).toHaveCount(3);
  // Six roles, each opening the sign-in for that role.
  const roles = page.locator(".cs-landing__role");
  await expect(roles).toHaveCount(6);
  await expect(page.locator('.cs-landing__role[data-role="applicant"]')).toHaveAttribute("href", "/login");
  await expect(page.locator('.cs-landing__role[data-role="compliance"]')).toHaveAttribute("href", "/staff?demo=1&role=compliance");
});

test("a broken ledger is reported as broken, never as verified", async ({ page }) => {
  await page.route(/\/api\/public\/landing$/, (route) =>
    route.fulfill({ json: { summary: { total_scores: 3, simulation_scores: 0, median_decision_hours: null },
      ledger: { valid: false, rows: 1, chains: 5 }, claims_summary: null, claims: null, card: null, constellation: null, sample_passport: null } }),
  );
  await page.route(/\/api\/public\/(summary|stream)$/, (route) => route.fulfill({ status: 503, body: "" }));
  await page.goto("/");
  await expect(counter(page, "Decision ledger")).toContainText("Check failed");
  await expect(counter(page, "Decision ledger")).not.toContainText("Verified");
});

test("the landing speaks the chosen language and flags a translation awaiting review", async ({ page }) => {
  await stub(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Language" }).click();
  await page.getByRole("button", { name: "हिन्दी" }).click();
  await expect(page.locator(".cs-landing__namaste")).toHaveText("नमस्ते");
  await expect(page.getByRole("heading", { level: 1, name: "निष्पक्ष ऋण, आपकी भाषा में समझाया गया" })).toBeVisible();
  await expect(page.locator(".cs-landing__footer")).toContainText("मूल भाषी की समीक्षा");
});

test("a role card opens the sign-in for that role", async ({ page }) => {
  await stub(page);
  await page.goto("/");
  await page.locator('.cs-landing__role[data-role="officer"]').click();
  await expect(page).toHaveURL(/\/staff\?demo=1&role=officer$/);
  await expect(page.locator(".cs-role-tile--wanted")).toContainText("Loan officer");
  await expect(page.locator(".cs-role-tile--wanted")).toBeFocused();
});

// Motion on (the config default is off): this test is about the motion.
test.describe(() => {
  test.use(MOTION_ON);

  test("the hero layers move with the scroll, and hold still under reduced motion", async ({ page, browser }) => {
    await stub(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    const arch = page.locator(".cs-hero-art__arch");
    await expect(arch).toBeVisible();
    const at = () => arch.evaluate((el) => getComputedStyle(el).transform);
    const rest = await at();
    await page.mouse.wheel(0, 400);
    await expect.poll(at).not.toBe(rest);

    const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
    const still = await context.newPage();
    await installAuthStub(still);
    await stub(still);
    await still.goto("/");
    const stillArch = still.locator(".cs-hero-art__arch");
    await expect(stillArch).toBeVisible();
    await still.mouse.wheel(0, 400);
    // The page did scroll, and the frames that would have moved the layers have run.
    await expect.poll(() => still.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await nextFrames(still, 3);
    expect(await stillArch.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
    await context.close();
  });
});

test("/login: sample passport hero, language chips, the applicant form, voice switch, links", async ({ page }) => {
  await stub(page);
  await page.goto("/login");
  await expect(page.locator(".cs-login__showcase .cs-passport-card")).toHaveAttribute("data-card-state", "ready");
  await expect(page.getByLabel("Email address")).toBeVisible();
  await expect(page.getByLabel("Password")).toHaveAttribute("type", "password");
  await expect(page.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/register");
  await expect(page.getByRole("link", { name: /Sign in with your employee ID/ })).toHaveAttribute("href", "/staff");
  await expect(page.getByRole("link", { name: /Try the demo/ })).toHaveAttribute("href", "/staff?demo=1");
  await expect(page.getByRole("region", { name: "Live figures" })).toContainText("1,234");
  // Glass where supported (Chromium), with --surface underneath as the fallback.
  expect(await page.locator(".cs-login__card").evaluate((el) => getComputedStyle(el).backdropFilter)).toContain("blur");

  // Choosing a language switches the panel at once, and is remembered.
  await page.getByRole("button", { name: "हिन्दी" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "साइन इन करें" })).toBeVisible();
  await expect(page.getByRole("button", { name: "हिन्दी" })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => localStorage.getItem("creditsetu-lang"))).toBe("hi");

  // The voice greeting is on by default; switching it off is remembered at sign-in.
  const voice = page.getByRole("switch", { name: /आवाज़ में स्वागत करें/ });
  await expect(voice).toBeChecked();
  await voice.focus();
  await page.keyboard.press("Space");
  await expect(voice).not.toBeChecked();
  await page.route(/\/api\/auth\/login$/, (route) =>
    route.fulfill({
      json: { id: e2eId(1001), role: "applicant", display_name: "Asha Verma", org_id: e2eId(1), language: "hi",
              mobile: "••••••0001", employee_id: null, application_id: e2eId(9), demo: null },
    }),
  );
  await page.getByLabel("ईमेल पता").fill("asha@example.in");
  await page.getByLabel("पासवर्ड").fill("Secret-123");
  await page.getByRole("button", { name: "साइन इन करें", exact: true }).click();
  await expect(page).toHaveURL(/\/welcome$/);           // first time on this device: the wizard
  expect(await page.evaluate(() => localStorage.getItem("creditsetu-greet-voice"))).toBe("off");
});

const card = (page: Page) => page.locator(".cs-login__showcase .cs-passport-card");

// Motion on (the config default is off): this test is about the motion.
test.describe(() => {
  test.use(MOTION_ON);

  test("the sign-in passport card tilts toward the pointer, and holds still under reduced motion", async ({ page, browser }) => {
    await stub(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/login");
    await expect(card(page)).toHaveAttribute("data-card-state", "ready");
    const box = (await card(page).boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.2);
    // The spring starts a frame after the pointer event, and the card always carries its
    // perspective: poll for the rotation itself.
    await expect.poll(() => card(page).evaluate((el) => (el as HTMLElement).style.transform)).toMatch(/rotateX|rotateY/);

    const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
    const still = await context.newPage();
    await installAuthStub(still);
    await stub(still);
    await still.goto("/login");
    const stillCard = still.locator(".cs-login__showcase .cs-passport-card");
    await expect(stillCard).toHaveAttribute("data-card-state", "ready");
    const b = (await stillCard.boundingBox())!;
    await still.mouse.move(b.x + b.width * 0.9, b.y + b.height * 0.2);
    // The spring would start a frame after the pointer event: give it frames to show.
    await nextFrames(still, 3);
    expect(await stillCard.evaluate((el) => (el as HTMLElement).style.transform)).toBe("");
    // No ambient loops either: the aurora and the card float are still.
    expect(await still.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
    await context.close();
  });
});
/**
 * Scroll every landing section into view once. Below-the-fold sections are
 * `content-visibility: auto`: they are styled and painted only once near the viewport,
 * which happens in the next rendering frame.
 */
async function revealAll(page: Page) {
  for (const id of ["about", "features", "businesses", "resources", "impact"]) {
    await page.locator(`section#${id}`).scrollIntoViewIfNeeded();
    await nextFrames(page, 2);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
}

test("axe: zero serious or critical issues on the landing and /login", async ({ page }) => {
  await stub(page);
  await page.goto("/");
  await expect(counter(page, "Decisions scored")).toContainText("1,234");
  await revealAll(page);
  await motionSettled(page);
  const landing = await new AxeBuilder({ page }).analyze();
  await page.goto("/login");
  await motionSettled(page);
  const login = await new AxeBuilder({ page }).analyze();
  const blocking = [...landing.violations, ...login.violations].filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(blocking, JSON.stringify(blocking.map((v) => [v.id, v.nodes.map((n) => n.target)]))).toEqual([]);
});

interface Vitals {
  lcp: number;
  cls: number;
  /** The LCP element: its class and fetch priority. */
  lcpElement: string;
  lcpPriority: string;
}

/** Load the landing and read LCP and CLS once everything that can shift has arrived. */
async function landingVitals(page: Page): Promise<Vitals> {
  await page.addInitScript(() => {
    type Shift = PerformanceEntry & { value: number; hadRecentInput: boolean };
    type Lcp = PerformanceEntry & { element: Element | null; url: string };
    const w = window as unknown as { vitals: Vitals; flushVitals: () => void };
    w.vitals = { lcp: 0, cls: 0, lcpElement: "", lcpPriority: "" };
    let last: Lcp | null = null;
    const onLcp = (entries: PerformanceEntry[]) => {
      for (const entry of entries as Lcp[]) {
        w.vitals.lcp = entry.startTime;
        last = entry;
      }
    };
    const onShift = (entries: PerformanceEntry[]) => {
      for (const entry of entries as Shift[]) if (!entry.hadRecentInput) w.vitals.cls += entry.value;
    };
    const lcp = new PerformanceObserver((list) => onLcp(list.getEntries()));
    lcp.observe({ type: "largest-contentful-paint", buffered: true });
    const cls = new PerformanceObserver((list) => onShift(list.getEntries()));
    cls.observe({ type: "layout-shift", buffered: true });
    // Hand over entries the observers have queued but not yet delivered.
    // The entry's element is null once that node has left the DOM, which happens when React
    // replaces the prerendered hero with its own <img>. Fall back to the live image with the
    // same URL: same picture, same attributes.
    w.flushVitals = () => {
      onLcp(lcp.takeRecords());
      onShift(cls.takeRecords());
      const entry = last as Lcp | null;
      const element =
        (entry?.element?.isConnected ? entry.element : null) ??
        (entry?.url ? [...document.images].find((img) => img.currentSrc === entry.url || img.src === entry.url) : null);
      w.vitals.lcpElement = element?.getAttribute("class") ?? "";
      w.vitals.lcpPriority = element?.getAttribute("fetchpriority") ?? "";
    };
  });
  await stub(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  // Warm load first: the preview server and the HTTP cache are shared with the other worker,
  // and a cold first fetch on a loaded runner measures the queue, not the page. Lighthouse in
  // CI measures the cold, throttled load.
  await page.goto("/");
  await expect(counter(page, "Decisions scored")).toContainText("1,234");
  await page.reload();
  // Everything that can shift has arrived: the live counters, the hero art, the fonts.
  await expect(counter(page, "Decisions scored")).toContainText("1,234");
  await page.evaluate(() => document.fonts.ready);
  await motionSettled(page);
  await nextFrames(page, 2);
  const vitals = await page.evaluate(() => {
    const w = window as unknown as { vitals: Vitals; flushVitals: () => void };
    w.flushVitals();
    return w.vitals;
  });
  test.info().annotations.push({ type: "vitals", description: JSON.stringify(vitals) });
  return vitals;
}

test("web vitals: CLS under 0.05 on the landing, and its LCP element is the hero, fetched first", async ({ page }) => {
  const vitals = await landingVitals(page);
  expect(vitals.cls).toBeLessThan(0.05);
  // What LCP waits for, checked without a stopwatch: the prerendered hero sky, high priority
  // (at "low" it queued behind scripts and fonts).
  expect(vitals.lcp).toBeGreaterThan(0);
  expect(vitals.lcpElement).toContain("cs-hero-art__sky");
  expect(vitals.lcpPriority).toBe("high");
});

// QUARANTINED (@flaky): runs in CI without blocking it. See tests/e2e/QUARANTINE.md.
test(
  "web vitals: LCP under 2.5s on the landing",
  {
    tag: "@flaky",
    annotation: {
      type: "issue",
      description:
        "tests/e2e/QUARANTINE.md#lcp-budget: in a 2-worker run the stopwatch also measures the other worker's CPU load (0.6-1.1 s alone, 2.9-4.6 s beside the queue's 10k-row test). The Lighthouse job enforces LCP <= 2.5 s on / (desktop).",
    },
  },
  async ({ page }) => {
    const vitals = await landingVitals(page);
    expect(vitals.lcp).toBeGreaterThan(0);
    expect(vitals.lcp).toBeLessThan(2500);
  },
);

test("the landing paints before the bundle runs (build-time prerender), only on / signed out", async ({ page }) => {
  await stub(page);
  // Hold the entry bundle back: what shows meanwhile is the prerendered HTML alone.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/assets\/index-[^/]*\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  await expect(page.getByRole("heading", { level: 1, name: "Fair credit, explained in your language" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "day");
  await expect(page.locator(".cs-demo-strip")).toHaveCount(0); // the "Demo: synthetic data" strip was removed
  await expect(counter(page, "Decisions scored")).toHaveAttribute("data-state", "loading"); // no JS yet
  release();
  // React renders the same page over it: one landing, now live.
  await expect(counter(page, "Decisions scored")).toHaveAttribute("data-state", "ready");
  await expect(page.locator(".cs-landing")).toHaveCount(1);
});

test("the prerendered landing never shows on other routes or for a signed-in visitor", async ({ page }) => {
  await page.route(/\/assets\/index-[^/]*\.js$/, (route) => route.abort());
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".cs-landing")).toHaveCount(0);
  // The session is an httpOnly cookie; the app leaves a non-secret "signed in" hint for this.
  await page.addInitScript(() => localStorage.setItem("creditsetu-signed-in", "1"));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".cs-landing")).toHaveCount(0);
});
