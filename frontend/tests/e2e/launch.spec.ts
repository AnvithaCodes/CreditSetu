import { expect, test, type Page, type Route, installAuthStub } from "./base";
import { MOTION_ON } from "./motion-helpers";

/**
 * Launch experience: the splash when the app opens, and the spoken greeting after sign-in.
 * Browser automation skips both unless a test opts in (localStorage "creditsetu-launch-fx").
 */

// The splash and the greeting are motion: run with motion on (the config default is off).
test.use(MOTION_ON);

const SUMMARY = {
  generated_at: "2026-11-26T10:00:00Z", total_applicants: 9, total_scores: 9, simulation_scores: 0,
  pending_refers: 3, approval_rate: 0.44, median_decision_hours: 0.02, model_version: "v",
  model_versions: 1, drift: false, thresholds: { approve: 0.757, refer: 0.749 }, bands: [],
};
const CLAIMS = {
  source: "full", file: "outputs/results.json",
  claims: [
    { id: "A", section: "B", statement: "", status: "PASS", evidence: "" },
    { id: "B", section: "B", statement: "", status: "PASS", evidence: "" },
    { id: "C", section: "D / RQ5", statement: "", status: "FAIL", evidence: "" },
  ],
};

async function stub(page: Page) {
  await page.route(/\/api\//, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/portfolio/summary") return route.fulfill({ json: SUMMARY });
    if (path === "/api/research/claims") return route.fulfill({ json: CLAIMS });
    if (path === "/api/applicants") return route.fulfill({ json: [] });
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
}

/**
 * Opt in to launch effects, and a speech engine that records what it says. Each utterance
 * ends 150 ms after it starts. With `hold`, nothing ends until the test calls
 * `window.endSpeech()`: the greeting leaves once its speech ends, and a 150 ms speech let it
 * leave before a busy test had read it.
 */
async function launchFx(page: Page, options: { voices?: boolean; hold?: boolean } = {}) {
  await page.addInitScript(({ voices, hold }) => {
    localStorage.setItem("creditsetu-launch-fx", "on");
    const w = window as unknown as { spoken: string[]; endSpeech: () => void };
    w.spoken = [];
    let holding = hold;
    const ending: Array<() => void> = [];
    w.endSpeech = () => {
      holding = false;
      ending.splice(0).forEach((end) => end());
    };
    const list = voices
      ? [{ lang: "en-IN", name: "en" }, { lang: "hi-IN", name: "hi" }].map((v) => ({ ...v, default: false, localService: true, voiceURI: v.name }))
      : [];
    const synth = {
      getVoices: () => list,
      addEventListener: () => {},
      removeEventListener: () => {},
      cancel: () => {},
      speak: (u: { text: string; onend?: () => void }) => {
        w.spoken.push(u.text);
        if (holding) ending.push(() => u.onend?.());
        else setTimeout(() => u.onend?.(), 150);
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
  }, { voices: options.voices ?? true, hold: options.hold ?? false });
}

const DEMO_NAME = { officer: "Rohan Iyer", researcher: "Dr. Meera Nair", applicant: "Asha Verma" } as const;

/** "Try demo" on /staff (POST /api/auth/demo-login, stubbed by the base fixture). */
async function signIn(page: Page, role: "officer" | "researcher" | "applicant") {
  await page.goto("/staff?demo=1");
  await page.getByRole("button", { name: new RegExp(DEMO_NAME[role]) }).click();
}

test("the splash plays once when the app opens, inside the hero budget, and never on /", async ({ page }) => {
  await launchFx(page);
  await stub(page);
  // The page itself notes when the splash enters and leaves the DOM. Timing it from the test
  // added Playwright's polling gaps (up to 1 s) to the measurement: 2,036 ms once in CI for a
  // 1.2 s timeline.
  await page.addInitScript(() => {
    const w = window as unknown as { splashAt?: { shown?: number; gone?: number } };
    w.splashAt = {};
    new MutationObserver(() => {
      const at = w.splashAt!;
      const present = document.querySelector("[data-splash]") !== null;
      if (present && at.shown === undefined) at.shown = performance.now();
      if (!present && at.shown !== undefined && at.gone === undefined) at.gone = performance.now();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("[data-splash]")).toHaveCount(0); // the public website has no splash

  // Watch from the first commit: on a cold load the load event can come after the splash.
  await page.goto("/login", { waitUntil: "commit" });
  await expect(page.locator("[data-splash]")).toBeVisible();
  await expect(page.locator("[data-splash]")).toHaveCount(0, { timeout: 6000 });
  // Gone within the hero budget (the timeline is 1.2s). Measured from when the splash is on
  // screen: downloading and parsing the bundle before it appears depends on the machine.
  const splash = await page.evaluate(() => (window as unknown as { splashAt: { shown?: number; gone?: number } }).splashAt);
  expect(splash.shown).toBeDefined();
  expect(splash.gone! - splash.shown!).toBeLessThan(2000);

  await page.reload();
  // The app renders the splash in the same commit as the routes, so once the (lazy) sign-in
  // form is on screen the splash would be too.
  await expect(page.getByLabel("Email address")).toBeVisible();
  await expect(page.locator("[data-splash]")).toHaveCount(0); // once per session
});

test("the splash is skipped under reduced motion, and Escape skips it", async ({ page, browser }) => {
  await launchFx(page);
  await stub(page);
  await page.goto("/login?splash=on", { waitUntil: "commit" });
  await expect(page.locator("[data-splash]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-splash]")).toHaveCount(0, { timeout: 1000 });

  const context = await browser.newContext({ reducedMotion: "reduce" });
  const still = await context.newPage();
  await installAuthStub(still);
  await launchFx(still);
  await stub(still);
  await still.goto("/login");
  await expect(still.getByLabel("Email address")).toBeVisible();
  await expect(still.locator("[data-splash]")).toHaveCount(0);
  await context.close();
});

test("after sign-in the officer is greeted by name with a real figure, and hears it", async ({ page }) => {
  await launchFx(page, { hold: true });
  await stub(page);
  await page.goto("/login");
  await page.evaluate(() => sessionStorage.setItem("creditsetu-splash", "1"));
  await signIn(page, "officer");
  const dialog = page.getByRole("dialog", { name: /Rohan/ });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(/Good (morning|afternoon|evening), Rohan/);
  await expect(dialog).toContainText("3 applications are waiting for your review."); // pending_refers
  // Still there while it speaks; then the speech runs to its end and it leaves by itself.
  await expect(dialog).toBeVisible();
  await page.evaluate(() => (window as unknown as { endSpeech: () => void }).endSpeech());
  await expect.poll(() => page.evaluate(() => (window as unknown as { spoken: string[] }).spoken.join(" | "))).toContain(
    "3 applications are waiting for your review.",
  );
  await expect(dialog).toHaveCount(0, { timeout: 6000 });
  await expect(page).toHaveURL(/\/officer\/overview$/);
});

test("the greeting speaks the chosen language, and Escape dismisses it", async ({ page }) => {
  await launchFx(page, { hold: true }); // it stays until Escape, however long the checks take
  await stub(page);
  await page.goto("/login");
  await page.evaluate(() => sessionStorage.setItem("creditsetu-splash", "1"));
  await page.getByRole("button", { name: "हिन्दी" }).click();        // the language follows to /staff
  await signIn(page, "researcher");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("नमस्ते, Meera");
  await expect(dialog).toContainText("3 में से 2 प्रकाशित दावे"); // 2 of 3 claims PASS
  await expect(page.locator(".cs-greeting__hello")).toHaveAttribute("lang", "hi");
  await expect.poll(() => page.evaluate(() => (window as unknown as { spoken: string[] }).spoken[0] ?? "")).toContain("नमस्ते");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("with voice off the greeting is silent and still leaves on its own", async ({ page }) => {
  await launchFx(page);
  await stub(page);
  await page.goto("/login");
  await page.evaluate(() => sessionStorage.setItem("creditsetu-splash", "1"));
  const voice = page.getByRole("switch", { name: /Greet me by voice/ });
  await voice.focus();
  await page.keyboard.press("Space");
  await expect(voice).not.toBeChecked();
  await signIn(page, "officer");
  const dialog = page.getByRole("dialog", { name: /Rohan/ });
  await expect(dialog).toBeVisible();
  await expect(page.locator(".cs-voicewave")).toHaveCount(0);
  await expect(dialog).toHaveCount(0, { timeout: 7000 });
  expect(await page.evaluate(() => (window as unknown as { spoken: string[] }).spoken)).toEqual([]);
});
