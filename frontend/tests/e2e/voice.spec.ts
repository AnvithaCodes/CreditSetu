import AxeBuilder from "@axe-core/playwright";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route } from "./base";
import { motionSettled } from "./motion-helpers";

/**
 * Local languages, read-aloud and spoken commands on the applicant pages. Every API call is
 * stubbed; the voice server is stubbed per test to prove each route (device voice, server
 * voice, nothing) behaves and says so.
 */

const FIXTURES = ["tests/e2e/fixtures", "frontend/tests/e2e/fixtures"]
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));
if (!FIXTURES) throw new Error(`fixtures folder not found from ${process.cwd()}`);
const fixture = (name: string) => JSON.parse(readFileSync(resolve(FIXTURES!, name), "utf8"));
const APPLICANT = fixture("applicant.json");
const MODEL_CARD = fixture("model-card.json");
const locale = (code: string) => fixture(`../../../src/locales/${code}.json`);

/** 0.15 s of 16-bit mono silence: a real WAV the browser can play. */
function silentWav(): Buffer {
  const rate = 16000;
  const samples = Math.round(rate * 0.15);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(samples * 2, 40);
  return buffer;
}

interface VoiceStub {
  /** Locales /api/voice/capabilities offers for text-to-speech; none = server has no engine. */
  tts?: string[];
  requests?: Array<{ text: string; lang: string }>;
}

async function openHome(page: Page, lang: string, voice: VoiceStub = {}) {
  await page.addInitScript((code) => {
    localStorage.setItem("creditsetu-session", JSON.stringify({ name: "Asha Verma", role: "applicant" }));
    localStorage.setItem("creditsetu-tour", "1");
    localStorage.setItem("creditsetu-lang", code);
    // A device with no installed voices and no speech recognition: the hardest case, and the
    // one many low-cost phones are in for Indian languages.
    const synth = {
      getVoices: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
      cancel: () => {},
      speak: () => {},
    };
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    Object.defineProperty(window, "webkitSpeechRecognition", { value: undefined, configurable: true });
    Object.defineProperty(window, "SpeechRecognition", { value: undefined, configurable: true });
  }, lang);
  await page.route(/\/api\//, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me/applicant") return route.fulfill({ json: APPLICANT });
    if (path === "/api/model-card") return route.fulfill({ json: MODEL_CARD });
    if (path === "/api/voice/capabilities") {
      return route.fulfill({
        json: {
          tts: { engine: voice.tts ? "espeak-ng" : null, languages: voice.tts ?? [] },
          asr: { engine: null, languages: [] },
        },
      });
    }
    if (path === "/api/voice/tts") {
      voice.requests?.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, contentType: "audio/wav", body: silentWav() });
    }
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
  await page.goto("/home?motion=off");
}

test("the applicant home is fully in Hindi, honesty rules intact", async ({ page }) => {
  const hi = locale("hi");
  await openHome(page, "hi");
  // The page opens with the greeting in the chosen language, not an English fallback.
  await expect(page.getByRole("heading", { level: 1 })).toContainText(hi.home.greetingAnon);
  for (const key of ["likelihood", "status", "reasons", "goals", "whatif", "consent"]) {
    await expect(page.getByRole("heading", { level: 2, name: hi.home[key] })).toBeVisible();
  }
  await expect(page.locator(".cs-bandgauge__legend")).toContainText(hi.gauge.borderline);
  // Reasons come from the API's reason_key, so they are Hindi too.
  await expect(page.locator(".cs-tile--reasons")).toContainText(hi.reason.recharge_interval_cv.helps);
  // Applicant nav and the synthetic-data strip follow the language; the strip stays visible.
  await expect(page.getByRole("link", { name: hi.appNav.result }).first()).toBeVisible();
  await expect(page.locator(".cs-demo-strip")).toHaveText(hi.appNav.strip);
  // Still a range, never one exact number.
  expect((await page.locator(".cs-bandgauge__numeral").first().textContent())?.replace(/\s+/g, "")).toMatch(
    /^\d+–\d+%$/,
  );
  // No English left in the tiles' headings and notes.
  const tileText = await page.locator(".cs-tile__title, .cs-tile__note, .cs-subhead").allTextContents();
  for (const text of tileText) expect(text, text).not.toMatch(/\b(the|your|and|reasons?)\b/i);
  await motionSettled(page);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
});

test("Read aloud uses the server voice when the device has no Tamil voice", async ({ page }) => {
  const ta = locale("ta");
  const voice: VoiceStub = { tts: ["en", "hing", "hi", "mr", "ta", "te", "kn"], requests: [] };
  await openHome(page, "ta", voice);
  const hero = page.locator(".cs-tile--hero");
  await hero.getByRole("button", { name: new RegExp(ta.voice.speak) }).click();
  await expect(hero.locator(".cs-cardlisten__readalong")).toBeVisible();
  await expect.poll(() => voice.requests!.length).toBeGreaterThan(0);
  expect(voice.requests![0].lang).toBe("ta");
  expect(voice.requests![0].text).toMatch(/[஀-௿]/); // Tamil script, not English
  // It plays through to the end, then the read-along closes.
  await expect(hero.locator(".cs-cardlisten__readalong")).toHaveCount(0, { timeout: 10_000 });
  expect(voice.requests!.map((r) => r.text).join(" ")).toContain(ta.home.rangeNote);
});

test("Read aloud explains itself in the page language when nothing can speak it", async ({ page }) => {
  const kn = locale("kn");
  await openHome(page, "kn");
  const hero = page.locator(".cs-tile--hero");
  await hero.getByRole("button", { name: new RegExp(kn.voice.speak) }).click();
  await expect(hero.locator(".cs-cardlisten__msg")).toHaveText(kn.voice.noVoice.replace("{{lang}}", "ಕನ್ನಡ"));
});

test("the mic is always offered and says plainly when speech input is unavailable", async ({ page }) => {
  const mr = locale("mr");
  await openHome(page, "mr");
  await page.getByRole("button", { name: mr.voice.speakCommand }).click();
  await expect(page.locator(".cs-voice__feedback")).toHaveText(mr.voice.micUnavailable);
});

test("native-script commands work: hint buttons and a typed language switch", async ({ page }) => {
  const hi = locale("hi");
  const ta = locale("ta");
  await openHome(page, "hi");
  await page.getByRole("button", { name: hi.voice.hintOpenWhy, exact: true }).click();
  await expect(page.locator(".cs-voice__feedback")).toHaveCount(0); // understood: no "didn't get that"
  const box = page.getByRole("textbox", { name: hi.voice.commands });
  await box.fill("भाषा तमिल");
  await box.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(ta.home.greetingAnon);
  await expect(page.locator("html")).toHaveAttribute("lang", "ta");
});
