// Shared helpers for the role walk-through videos (scripts/record-role.mjs).
//
// Sound: a headless browser records no audio. The page's speechSynthesis is replaced by a stand-in
// that keeps the app's timing (each sentence lasts about as long as a voice would take, so the
// read-along highlight moves as it would) and lights a tiny marker in the bottom-right corner while a
// sentence is "spoken" (magenta and green alternate). scripts/finish_walkthrough.py later finds those
// markers in the video, speaks each logged sentence with a Windows voice and lays it at its marker.
// Chapter cards light a cyan marker, so chapter times come from the video itself.
import { chromium } from "@playwright/test";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const W = 1440;

/** Resolve `promise`, or reject after `ms` (a step must never hang the recording). */
export function within(promise, ms, what) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: no progress in ${Math.round(ms / 1000)} s`)), ms); }),
  ]);
}
export const H = 900;

export async function open({ base, out, pace = 1 }) {
  mkdirSync(out, { recursive: true });
  const log = [];
  const skipped = [];
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  const context = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: out, size: { width: W, height: H } } });
  await context.exposeBinding("__walkLog", (_source, entry) => { log.push({ ...entry, wall: Date.now() }); });
  await context.addInitScript(() => {
    try {
      localStorage.setItem("creditsetu-onboarded", "1");
      localStorage.setItem("creditsetu-tour", "1");
      sessionStorage.setItem("creditsetu-splash", "1");
    } catch { /* ignore */ }
    const marker = () => {
      let m = document.getElementById("__wm");
      if (!m && document.body) {
        m = document.createElement("div");
        m.id = "__wm";
        m.setAttribute("aria-hidden", "true");
        Object.assign(m.style, { position: "fixed", right: "0", bottom: "0", width: "16px", height: "16px",
          zIndex: "2147483647", display: "none", pointerEvents: "none" });
        document.body.appendChild(m);
      }
      return m;
    };
    window.__walkMark = (color) => {
      const m = marker();
      if (!m) return;
      if (color) { m.style.background = color; m.style.display = "block"; } else { m.style.display = "none"; }
    };
    const synth = window.speechSynthesis;
    if (!synth) return;
    let n = 0;
    let timers = [];
    synth.speak = (u) => {
      const words = (String(u.text).match(/\S+/g) || []).length;
      const dur = Math.max(1500, Math.round(words * 410 + 450));
      window.__walkMark(n++ % 2 ? "#00ff00" : "#ff00ff");
      window.__walkLog?.({ kind: "speech", text: String(u.text), lang: String(u.lang || ""), dur });
      try { u.onstart?.(new Event("start")); } catch { /* ignore */ }
      timers.push(setTimeout(() => {
        window.__walkMark(null);
        try { u.onend?.(new Event("end")); } catch { /* ignore */ }
      }, dur));
    };
    synth.cancel = () => { timers.forEach(clearTimeout); timers = []; window.__walkMark(null); };
    synth.pause = () => {};
    synth.resume = () => {};
  });
  context.setDefaultTimeout(10000);   // a missing control costs 10 s, never a 30 s freeze
  const page = await context.newPage();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms * pace));

  async function overlay(kind, title, body, role) {
    await page.evaluate(({ kind, title, body, role }) => {
      document.getElementById("__walk")?.remove();
      if (!title) return;
      const box = document.createElement("div");
      box.id = "__walk";
      box.setAttribute("aria-hidden", "true");
      const card = kind === "card";
      Object.assign(box.style, card
        ? { position: "fixed", inset: "0", zIndex: "2147483646", display: "grid", placeItems: "center",
            background: "radial-gradient(circle at 30% 20%, #5b3fd6 0%, #1b1f4b 60%, #0f1230 100%)", color: "#fff",
            fontFamily: "Sora, Inter, system-ui, sans-serif", textAlign: "center", padding: "0 10%" }
        : { position: "fixed", left: "50%", bottom: "28px", transform: "translateX(-50%)", zIndex: "2147483646",
            maxWidth: "1000px", width: "calc(100% - 140px)", background: "rgba(16,18,48,.93)", color: "#fff",
            borderRadius: "16px", padding: "16px 22px", boxShadow: "0 12px 40px rgba(0,0,0,.35)",
            fontFamily: "Inter, system-ui, sans-serif", border: "1px solid rgba(255,255,255,.18)", pointerEvents: "none" });
      box.innerHTML = card
        ? `<div><div style="font-size:15px;letter-spacing:.18em;text-transform:uppercase;opacity:.75;margin-bottom:18px">${role ?? "CreditSetu"}</div>
             <div style="font-size:52px;font-weight:700;line-height:1.1">${title}</div>
             <div style="font-size:22px;opacity:.85;margin-top:22px;line-height:1.5">${body ?? ""}</div></div>`
        : `<div style="display:flex;gap:12px;align-items:baseline">
             ${role ? `<span style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;background:#f5a524;color:#1b1f4b;border-radius:999px;padding:3px 10px;white-space:nowrap">${role}</span>` : ""}
             <span style="font-size:19px;font-weight:700">${title}</span></div>
           <div style="font-size:16px;line-height:1.5;opacity:.92;margin-top:6px">${body ?? ""}</div>`;
      document.body.appendChild(box);
    }, { kind, title, body, role }).catch(() => {});
  }
  const started = Date.now();
  const stamp = () => `${String(Math.floor((Date.now() - started) / 60000)).padStart(2, "0")}:${String(Math.floor(((Date.now() - started) / 1000) % 60)).padStart(2, "0")}`;
  page.on("crash", () => console.log(`${stamp()} page crashed`));

  const api = {
    page, context, log, skipped, wait,
    caption: (title, body, role) => overlay("caption", title, body, role),
    hideCaption: () => overlay("caption", null),

    async chapter(title, body, role) {
      await overlay("card", title, body, role);
      await page.evaluate(() => window.__walkMark?.("#00ffff")).catch(() => {});
      await page.evaluate((t) => window.__walkLog?.({ kind: "chapter", title: t }), title).catch(() => {});
      await wait(3400);
      await page.evaluate(() => window.__walkMark?.(null)).catch(() => {});
      await overlay("caption", null);
      await wait(300);
    },

    /** No skeleton, busy region or "Loading…/Connecting…" text on screen (at most 15 s). */
    async settled() {
      await page.waitForFunction(() => {
        const shown = (el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
        if ([...document.querySelectorAll(".cs-skeleton, [aria-busy='true']")].some(shown)) return false;
        const main = document.querySelector("main") ?? document.body;
        return ![...main.querySelectorAll("p, span, div, li")].some((el) =>
          el.children.length === 0 && /^(Loading|Connecting)/.test((el.textContent ?? "").trim()) && shown(el));
      }, null, { timeout: 15000, polling: 250 }).catch(() => {});
    },

    async go(path, settle = 1500) {
      await page.goto(base + path, { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("load").catch(() => {});
      await page.locator("h1").first().waitFor({ timeout: 15000 }).catch(() => {});
      await api.settled();
      await wait(settle);
    },

    async scroll(px, pause = 1600) {
      await page.evaluate((h) => {
        const main = document.querySelector("main");
        const target = main && main.scrollHeight > main.clientHeight + 10 ? main : window;
        target.scrollBy({ top: h, behavior: "smooth" });
      }, px);
      await wait(pause);
    },

    async top() {
      await page.evaluate(() => { document.querySelector("main")?.scrollTo({ top: 0, behavior: "smooth" }); window.scrollTo({ top: 0, behavior: "smooth" }); });
      await wait(800);
    },

    async tour(steps = 4, pause = 1700) {
      for (let i = 0; i < steps; i += 1) await api.scroll(H * 0.62, pause);
      await api.top();
    },

    /** Bring a locator into view smoothly, then pause. */
    async show(locator, pause = 900) {
      await locator.first().scrollIntoViewIfNeeded({ timeout: 8000 });
      await page.evaluate(() => {}).catch(() => {});
      await wait(pause);
    },

    /** Type like a person (visible keystrokes). */
    async type(locator, text, delay = 45) {
      const el = locator.first();
      await el.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "smooth" }));
      await wait(500);
      await el.focus();
      await el.fill("");
      await el.pressSequentially(text, { delay });
      await wait(300);
    },

    /** Click like a person: centre the control on screen (inner scroll boxes too), then press it. */
    async press(locator) {
      const el = locator.first();
      await el.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "smooth" }));
      await wait(600);
      await el.click({ timeout: 5000 }).catch(() => el.dispatchEvent("click"));
    },

    /** Call the API from the page, with the browser's own (Secure) session cookies. */
    async apiCall(method, path, body) {
      return page.evaluate(async ({ method, path, body }) => {
        const r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
        return { status: r.status, text: (await r.text()).slice(0, 300) };
      }, { method, path, body });
    },

    /** Wait until the stand-in voice is silent (or `max` ms). */
    async untilQuiet(max = 60000) {
      const start = Date.now();
      await wait(600);
      while (Date.now() - start < max) {
        const busy = await page.evaluate(() => getComputedStyle(document.getElementById("__wm") ?? document.body).display === "block"
          && document.getElementById("__wm")?.style.background !== "rgb(0, 255, 255)").catch(() => false);
        if (!busy) { await wait(700); return; }
        await new Promise((r) => setTimeout(r, 250));
      }
    },

    async step(name, fn, limit = 120000) {
      console.log(`${stamp()} step  ${name}`);
      try {
        await within(Promise.resolve().then(fn), limit, name);
      } catch (err) {
        skipped.push(`${name}: ${String(err?.message ?? err).split("\n")[0]}`);
        console.log(`skip  ${name}: ${String(err?.message ?? err).split("\n")[0]}`);
        await within(page.screenshot({ path: join(out, `skip-${name.replace(/[^a-z0-9]+/gi, "-")}.png`) }), 8000, "shot").catch(() => {});
        // A stuck step may have left the page unresponsive: reload it (bounded) before going on.
        const alive = await within(page.evaluate(() => 1), 5000, "ping").then(() => true, () => false);
        if (!alive) {
          console.log(`${stamp()} page unresponsive; reloading`);
          await within(page.reload({ waitUntil: "domcontentloaded" }), 30000, "reload").catch(() => {});
        }
        await within(overlay("caption", null), 5000, "overlay").catch(() => {});
      }
    },

    async signIn(path, data, home) {
      if (!page.url().startsWith(base)) await page.goto(base + "/login", { waitUntil: "domcontentloaded" });
      await context.clearCookies();
      await page.evaluate(() => { try { localStorage.removeItem("creditsetu-session"); } catch { /* ignore */ } }).catch(() => {});
      const r = await api.apiCall("POST", path, data);
      if (r.status !== 200) throw new Error(`sign-in ${path} ${r.status} ${r.text}`);
      if (home) await api.go(home);
    },

    async close(name) {
      const video = page.video();
      await context.close();
      await browser.close();
      const final = join(out, `${name}.webm`);
      renameSync(await video.path(), final);
      writeFileSync(join(out, `${name}.log.json`), JSON.stringify({ log, skipped }, null, 2));
      return { video: final, log, skipped };
    },
  };
  return api;
}
