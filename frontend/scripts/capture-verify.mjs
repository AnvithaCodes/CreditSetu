/**
 * Self-verification capture: viewport AND element screenshots of the pages a
 * change touches, at 1440 / 1024 / 390, day and night, with motion settled.
 *
 * Run from `frontend/` with vite + uvicorn up:
 *   node scripts/capture-verify.mjs [tag] [target ...]
 * Writes PNGs into `screenshots/verify/<tag>/` and prints a defect report:
 * clipped / overflowing text, app-page H1 size, empty or narrow charts.
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:5173";
/** CAPTURE_LANG=hi|ta|... captures the pages in that UI language (headings are then localised). */
const LANG = process.env.CAPTURE_LANG ?? "en";
const [tag = "latest", ...only] = process.argv.slice(2);
const OUT = resolve(process.cwd(), "..", "screenshots", "verify", tag);
mkdirSync(OUT, { recursive: true });

const SESSIONS = {
  researcher: { name: "Dr. Meera Nair", role: "researcher" },
  officer: { name: "Rohan Iyer", role: "officer" },
  applicant: { name: "Asha Verma", role: "applicant" },
  guest: { name: "Guest Tester", role: "applicant" },
};

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];
const THEMES = ["day", "night"];

/** Each target: a page, the h1 to wait for, and the elements worth a close-up. */
const TARGETS = {
  /* Launch effects: `storage` seeds local/sessionStorage; `snapAt` shoots mid-animation. */
  splash: {
    role: null,
    path: "/login?splash=on",
    ready: null,
    snap: "[data-splash]",
    snapAt: 120,
    elements: [],
  },
  greeting: {
    role: "officer",
    path: "/officer/queue",
    ready: null,
    storage: { local: { "creditsetu-launch-fx": "on", "creditsetu-greet-voice": "off" }, session: { "creditsetu-greet": "1" } },
    snap: ".cs-greeting__panel",
    snapAt: 500,
    elements: [],
  },
  improve: {
    role: "applicant",
    path: "/improve",
    ready: null,
    wait: ".cs-peoplemap__svg",
    elements: [
      { name: "gap", selector: ".cs-gapbridge" },
      { name: "people", selector: ".cs-improve__people" },
    ],
  },
  consent: {
    role: "applicant",
    path: "/consent",
    ready: null,
    wait: ".cs-sourcecard",
    elements: [{ name: "timeline", selector: ".cs-consentpage__timeline" }],
  },
  help: {
    role: "applicant",
    path: "/help",
    ready: null,
    elements: [{ name: "faq", selector: ".cs-helppage__faq" }],
  },
  resultTheater: {
    role: "applicant",
    path: "/result",
    ready: null,
    wait: "[data-theater]",
    elements: [
      { name: "theater", selector: ".cs-result__theater", settle: 1600 },
      { name: "people", selector: ".cs-result__people" },
    ],
  },
  landing: {
    role: null,
    path: "/",
    ready: null,
    wait: "[data-card-state=\"ready\"]",
    elements: [
      { name: "hero", selector: ".cs-landing__hero" },
      { name: "live", selector: ".cs-livestrip" },
      { name: "flow", selector: "#how" },
      { name: "uncertainty", selector: "#uncertainty" },
      { name: "fairness", selector: "#fairness" },
    ],
  },
  login: {
    role: null,
    path: "/login",
    ready: null,
    wait: "[data-card-state=\"ready\"]",
    elements: [
      { name: "card", selector: ".cs-login__card" },
      { name: "live", selector: ".cs-livestrip" },
    ],
  },
  transparency: {
    role: "researcher",
    path: "/research/model",
    ready: "Transparency center",
    elements: [
      { name: "head", selector: ".cs-page__head" },
      { name: "claims", selector: "#claims" },
      { name: "fairness", selector: "#fairness" },
      { name: "drift", selector: ".cs-tpanel:has(.recharts-surface) >> nth=1" },
    ],
  },
  queue: {
    role: "officer",
    path: "/officer/queue",
    ready: "Decision queue",
    elements: [
      { name: "fairness-watch", selector: ".cs-queue__fairness" },
      { name: "strip", selector: ".cs-queue__strip" },
    ],
  },
  case: {
    role: "officer",
    path: "/officer/queue?case=1",
    ready: "Decision queue",
    open: async (page) => {
      await page.getByRole("tab", { name: "Explain" }).first().click();
      await page.locator('[data-waterfall-ready="true"]').first().waitFor({ timeout: 15_000 });
    },
    elements: [{ name: "waterfall", selector: ".cs-waterfall" }],
  },
  /* Slice 20: the 90-second demo. */
  tourLanding: {
    role: null,
    path: "/?tour=1",
    ready: null,
    wait: '.cs-demotour[data-ready="true"]',
    open: async (page) => {
      await page.keyboard.press("n");
      await page.keyboard.press(" ");
      await page.locator(".cs-demotour__notes").waitFor();
    },
    elements: [{ name: "bar", selector: ".cs-demotour__bar" }, { name: "notes", selector: ".cs-demotour__notes" }],
  },
  tourWhatif: {
    role: null,
    path: "/?tour=1",
    ready: null,
    wait: '.cs-demotour[data-ready="true"]',
    open: async (page) => {
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.locator('.cs-demotour[data-step="whatif"][data-ready="true"]').waitFor({ timeout: 20_000 });
      await page.waitForTimeout(2500);
      await page.keyboard.press(" ");
    },
    elements: [{ name: "bar", selector: ".cs-demotour__bar" }],
  },
  tourClose: {
    role: null,
    path: "/?tour=1",
    ready: null,
    wait: '.cs-demotour[data-ready="true"]',
    open: async (page) => {
      for (let i = 0; i < 7; i += 1) await page.keyboard.press("ArrowRight");
      await page.locator(".cs-demotour__close").waitFor({ timeout: 30_000 });
    },
    elements: [{ name: "close", selector: ".cs-demotour__close" }],
  },
  demoQr: {
    role: "officer",
    path: "/officer/overview",
    ready: "Overview",
    open: async (page) => {
      await page.getByRole("button", { name: /Rohan Iyer/ }).first().click();
      await page.getByRole("menuitem", { name: /Open on your phone/ }).click();
      await page.locator(".cs-qr__ink").waitFor();
    },
    elements: [{ name: "qr", selector: ".cs-dialog" }],
  },
  offline: {
    role: null,
    path: "/?offline=1",
    ready: null,
    wait: '[data-offline="true"]',
    elements: [{ name: "badge", selector: '[data-offline="true"]', pad: 8 }],
  },
  /* Slice 19: the research lab. */
  labModel: {
    role: "researcher",
    path: "/research/model",
    ready: "Model and calibration",
    wait: ".cs-scrub",
    elements: [
      { name: "scrubber", selector: ".cs-scrub" },
      { name: "drift", selector: ".cs-drift" },
      { name: "provenance", selector: ".cs-provenance" },
    ],
  },
  labFairness: {
    role: "researcher",
    path: "/research/fairness",
    ready: "Fairness lab",
    wait: ".cs-gapbars",
    elements: [
      { name: "worlds", selector: ".cs-worlds" },
      { name: "pair", selector: ".cs-fairlab__pair" },
      { name: "mitigation", selector: ".cs-mitig" },
    ],
  },
  labClaims: {
    role: "researcher",
    path: "/research/claims",
    ready: "Claims register",
    wait: ".cs-claimcard",
    elements: [
      { name: "top", selector: ".cs-claims__top" },
      { name: "grid", selector: ".cs-claimgrid" },
    ],
  },
  labClaimDetail: {
    role: "researcher",
    path: "/research/claims",
    ready: "Claims register",
    wait: ".cs-claimcard",
    open: async (page) => {
      await page.locator('[data-claim="AUD-2"]').click();
      await page.locator(".cs-claimdetail").waitFor();
    },
    elements: [{ name: "drawer", selector: ".cs-claimdetail" }],
  },
  labAudit: {
    role: "researcher",
    path: "/research/audit",
    ready: "Audit ledger",
    wait: ".cs-chain__item",
    elements: [{ name: "chain", selector: ".cs-chain" }],
  },
  /* Slice 18: the officer console. */
  overview: {
    role: "officer",
    path: "/officer/overview",
    ready: "Overview",
    wait: ".cs-feed__row, .cs-overview__feed .cs-empty",
    elements: [
      { name: "kpis", selector: ".cs-overview__kpis" },
      { name: "feed", selector: ".cs-overview__feed" },
      { name: "hist", selector: ".cs-overview__hist" },
      { name: "ageing", selector: ".cs-overview__ageing" },
      { name: "attention", selector: ".cs-overview__attention" },
      { name: "health", selector: ".cs-overview__health" },
    ],
  },
  review: {
    role: "officer",
    path: "/officer/queue",
    ready: "Decision queue",
    open: async (page) => {
      await page.locator('.cs-queue__list tr[aria-selected="true"]').waitFor({ timeout: 15_000 });
      await page.locator("body").click({ position: { x: 4, y: 4 } });
      await page.keyboard.press("r");
      await page.locator(".cs-review").waitFor();
      await page.locator('.cs-review [data-waterfall-ready="true"], .cs-review__empty').first().waitFor({ timeout: 15_000 });
      await page.keyboard.press("1");
    },
    elements: [
      { name: "head", selector: ".cs-review__head" },
      { name: "case", selector: ".cs-review__case" },
    ],
  },
  neighbours: {
    role: "officer",
    path: "/officer/queue?case=1",
    ready: "Decision queue",
    open: async (page) => {
      await page.getByRole("tab", { name: "Neighbours" }).first().click();
      await page.locator(".cs-case .cs-peoplemap__svg").waitFor({ timeout: 15_000 });
    },
    elements: [{ name: "map", selector: ".cs-case .cs-peoplemap" }],
  },
  caseTrue: {
    role: "officer",
    path: "/officer/queue?case=1",
    ready: "Decision queue",
    open: async (page) => {
      await page.getByRole("tab", { name: "Explain" }).first().click();
      await page.locator('.cs-case [data-waterfall-ready="true"]').first().waitFor({ timeout: 15_000 });
    },
    elements: [{ name: "explain", selector: ".cs-case [role=tabpanel]" }],
  },
  compare: {
    role: "officer",
    path: "/officer/compare",
    ready: "Compare cases",
    wait: ".cs-owf",
    elements: [
      { name: "why", selector: ".cs-compare__why" },
      { name: "diff", selector: ".cs-fdiff" },
      { name: "waterfalls", selector: ".cs-owf" },
    ],
  },
  audit: {
    role: "officer",
    path: "/officer/audit",
    ready: "Audit ledger",
    wait: ".cs-chain__item",
    open: async (page) => {
      await page.getByRole("button", { name: "Verify ledger" }).click();
      await page.locator("[data-verify]").first().waitFor({ timeout: 20_000 });
    },
    elements: [
      { name: "chain", selector: ".cs-chain" },
      { name: "filters", selector: ".cs-audit__filters" },
    ],
  },
  home: {
    role: "applicant",
    path: "/home",
    ready: null,
    elements: [{ name: "gauge", selector: ".cs-bandgauge" }],
  },
  gaugePopover: {
    role: "applicant",
    path: "/home",
    ready: null,
    open: async (page) => {
      await page.locator(".cs-bandgauge__explain button").first().click();
      await page.locator(".cs-bandgauge__explain .cs-popover__panel").waitFor();
    },
    elements: [{ name: "popover", selector: ".cs-bandgauge__explain .cs-popover__panel", pad: 24 }],
  },
  design: {
    role: "applicant",
    path: "/design",
    ready: null,
    wait: '[data-waterfall-ready="true"]',
    elements: [
      { name: "waterfall", selector: ".cs-waterfall" },
      { name: "languages", selector: ".cs-lang-grid" },
    ],
  },
  a11yMenu: {
    role: "applicant",
    path: "/home",
    ready: null,
    open: async (page) => {
      await page.getByRole("button", { name: "Accessibility" }).first().click();
      await page.locator(".cs-popover__panel").first().waitFor();
    },
    elements: [{ name: "menu", selector: ".cs-popover__panel", pad: 8 }],
  },
  welcome: {
    role: "applicant",
    path: "/welcome",
    ready: null,
    elements: [{ name: "langs", selector: ".cs-lang-grid" }],
  },
  login: {
    role: null,
    path: "/login",
    ready: null,
    elements: [{ name: "hero", selector: ".cs-login__brand-panel" }],
  },
  settings: { role: "officer", path: "/officer/settings", ready: "Settings", elements: [] },
  passport: { role: "applicant", path: "/passport", ready: null, elements: [] },
  result: {
    role: "applicant",
    path: "/result",
    ready: "My result",
    wait: '[data-gauge-settled="true"]',
    elements: [{ name: "gauge", selector: ".cs-result__gauge" }, { name: "reasons", selector: ".cs-result__reasons" }],
  },
  designMotion: {
    role: "applicant",
    path: "/design/motion",
    ready: "Motion presets",
    wait: '[data-chart-settled="true"]',
    elements: [{ name: "grid", selector: ".cs-motion-grid" }],
  },
  homeConsent: {
    role: "applicant",
    path: "/home",
    ready: null,
    elements: [{ name: "consent", selector: ".cs-tile--consent" }],
  },
  passportCheck: {
    role: "applicant",
    path: "/passport",
    ready: null,
    open: async (page) => {
      await page.getByRole("button", { name: "Check this code" }).click();
      await page.getByText(/Matches a recorded decision/).waitFor();
    },
    elements: [{ name: "verify", selector: ".cs-passport__verify" }],
  },
  homeUnlinked: {
    role: "guest",
    path: "/home",
    ready: null,
    elements: [{ name: "empty", selector: ".cs-empty" }],
  },
  passportUnlinked: {
    role: "guest",
    path: "/passport",
    ready: null,
    elements: [{ name: "empty", selector: ".cs-empty" }],
  },
  languages: {
    role: "officer",
    path: "/officer/queue",
    ready: "Decision queue",
    open: async (page) => {
      await page.getByRole("button", { name: /language/i }).first().click();
      await page.locator(".cs-lang").first().waitFor();
    },
    elements: [{ name: "menu", selector: ".cs-lang >> xpath=../..", pad: 8 }],
  },
};

const defects = [];

async function audit(page, label) {
  const found = await page.evaluate(() => {
    const out = [];
    const h1 = document.querySelector("h1");
    if (h1) {
      const size = parseFloat(getComputedStyle(h1).fontSize);
      if (size > 32 && !h1.matches(".cs-login__headline, .cs-landing__headline, .cs-greeting__hello")) out.push(`h1 "${h1.textContent?.trim()}" is ${size}px`);
    }
    for (const el of document.querySelectorAll("body *")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue; // empty or visually-hidden (sr-only)
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (own && el.scrollWidth > el.clientWidth + 1 && style.overflowX !== "auto" &&
          style.overflowX !== "scroll" && style.textOverflow !== "ellipsis" && el.clientWidth > 0 &&
          !el.closest(".cs-sr-only, .cs-table-wrap, svg, .cs-sidebar__text"))
        out.push(`overflow: <${el.tagName.toLowerCase()} class="${el.className}"> "${el.textContent.trim().slice(0, 40)}"`);
      if (r.left < -1 && !el.closest(".cs-sr-only, [aria-hidden=true], .cs-table-wrap") && style.position !== "fixed")
        out.push(`off-screen left: <${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 60)}">`);
      if (r.right > window.innerWidth + 1 && !el.closest(".cs-table-wrap, .cs-sr-only, [aria-hidden=true]") &&
          style.position !== "fixed")
        out.push(`off-screen right: <${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 60)}">`);
    }
    for (const svg of document.querySelectorAll(".recharts-wrapper, .cs-waterfall svg")) {
      const r = svg.getBoundingClientRect();
      if (r.width < 200 || r.height < 80) out.push(`narrow chart ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    if (document.documentElement.scrollWidth > window.innerWidth + 1)
      out.push(`page scrolls horizontally (${document.documentElement.scrollWidth}px)`);
    return [...new Set(out)];
  });
  for (const d of found.slice(0, 12)) defects.push(`${label}: ${d}`);
}

const browser = await chromium.launch();
try {
  for (const [key, target] of Object.entries(TARGETS)) {
    if (only.length && !only.includes(key)) continue;
    for (const theme of THEMES) {
      for (const viewport of VIEWPORTS) {
        const label = `${key}-${theme}-${viewport.width}`;
        const context = await browser.newContext({ viewport, reducedMotion: "no-preference" });
        await context.addInitScript(
          ({ session, theme, lang, storage }) => {
            for (const [k, v] of Object.entries(storage?.local ?? {})) localStorage.setItem(k, v);
            for (const [k, v] of Object.entries(storage?.session ?? {})) sessionStorage.setItem(k, v);
            localStorage.setItem("creditsetu-lang", lang);
            if (session) localStorage.setItem("creditsetu-session", JSON.stringify(session));
            else localStorage.removeItem("creditsetu-session");
            localStorage.setItem("creditsetu-theme", theme);
            localStorage.setItem("creditsetu-tour", "1");
            localStorage.removeItem("creditsetu-density");
          },
          { session: target.role ? SESSIONS[target.role] : null, theme, lang: LANG, storage: target.storage ?? null },
        );
        const page = await context.newPage();
        if (target.snap) {
          // Screenshots wait for web fonts: warm the cache first so the shot lands mid-animation.
          await page.goto(`${BASE}${target.path}`);
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(1500);
        }
        await page.goto(`${BASE}${target.path}`, { waitUntil: target.snap ? "commit" : "load" });
        if (target.snap) {
          await page.locator(target.snap).waitFor({ timeout: 20_000 });
          await page.waitForTimeout(target.snapAt);
          await page.screenshot({ path: resolve(OUT, `${label}.png`) });
          await context.close();
          continue;
        }
        if (target.ready && LANG === "en") await page.getByRole("heading", { level: 1, name: target.ready }).waitFor();
        else await page.locator("h1").first().waitFor();
        // A live EventSource (the queue) keeps a connection open, so networkidle may never
        // come: wait for it briefly, then rely on the content and settled signals below.
        await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
        await page.evaluate(() => document.fonts.ready);
        if (target.wait) {
          await page
            .locator(target.wait)
            .first()
            .waitFor({ timeout: 15_000 })
            .catch(() => defects.push(`${label}: never reached ${target.wait}`));
        }
        if (target.open) await target.open(page);
        await page.waitForTimeout(1300); // longest hero motion is 1.2s
        await page.screenshot({ path: resolve(OUT, `${label}.png`) });
        for (const el of target.elements) {
          const loc = page.locator(el.selector).first();
          if ((await loc.count()) === 0) {
            defects.push(`${label}: element "${el.name}" (${el.selector}) not found`);
            continue;
          }
          await loc.scrollIntoViewIfNeeded();
          // Scroll-triggered entrances start now: let them settle (UI < 400ms; the result
          // theater is a 1.2s hero sequence, so its element asks for longer).
          await page.waitForTimeout(el.settle ?? 500);
          if (el.pad) {
            const box = await loc.boundingBox();
            await page.screenshot({
              path: resolve(OUT, `${label}--${el.name}.png`),
              clip: {
                x: Math.max(0, box.x - el.pad),
                y: Math.max(0, box.y - el.pad),
                width: Math.min(viewport.width - Math.max(0, box.x - el.pad), box.width + el.pad * 2),
                height: box.height + el.pad * 2,
              },
            });
          } else {
            await loc.screenshot({ path: resolve(OUT, `${label}--${el.name}.png`) });
          }
        }
        await audit(page, label);
        await context.close();
      }
    }
    console.log(`captured ${key}`);
  }
} finally {
  await browser.close();
}

console.log(defects.length ? `\n${defects.length} automated findings:\n${defects.join("\n")}` : "\nno automated findings");
