#!/usr/bin/env node
/**
 * Design-system and navigation self-check: every page each role can reach (each top-level
 * entry and each hub tab), at 1440x900 and 390x844, day and night, motion off. Per page it
 * records a screenshot and checks:
 *   - axe: no serious or critical violations
 *   - gutter: the page frame keeps >= 24px between content and the viewport / sidebar edge
 *   - no horizontal page overflow
 *   - exactly one visible H1, at most 32px
 *   - top-level navigation: at most 7 entries, no duplicate labels or targets
 *   - Ask Setu: present on signed-in pages, absent on landing and sign-in; on a phone it hides
 *     while a text field has focus
 * plus the redirects of the simplified navigation.
 *
 *   BASE=http://127.0.0.1:8050 OUT=../../report/ds-nav node scripts/verify-ui.mjs [--roles officer,admin] [--no-shots]
 *
 * Needs a running API serving the built dashboard with the demo and Platform seeds and demo
 * sign-in enabled (DEMO_MODE=1). Exit code 1 when any check fails.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const BASE = (process.env.BASE ?? "http://127.0.0.1:8050").replace(/\/+$/, "");
const OUT = process.env.OUT ?? "verify-ui";
const args = process.argv.slice(2);
const onlyRoles = args.includes("--roles") ? args[args.indexOf("--roles") + 1].split(",") : null;
const SHOTS = !args.includes("--no-shots");

const OFFICER = [
  "/officer/overview", "/officer/queue",
  "/command-centre", "/registry", "/workflow", "/assessment",
  "/cohorts", "/planning", "/portfolio", "/officer/compare", "/map",
  "/observatory", "/model-lab",
  "/officer/audit", "/officer/memo", "/officer/audit?tab=grievances", "/officer/settings",
  "/regulatory", "/economy",
];
const ROLES = {
  anon: { login: null, routes: ["/", "/login", "/register", "/staff"] },
  applicant: {
    login: ["/api/auth/demo-login", { persona: "asha" }],
    routes: ["/home", "/result", "/improve", "/consent", "/help", "/tracking", "/registry", "/portfolio", "/financing", "/economy", "/copilot", "/passport"],
  },
  officer: { login: ["/api/auth/demo-login", { persona: "rohan" }], routes: OFFICER },
  admin: { login: ["/api/auth/demo-staff", { employee_id: "AD-100" }], routes: [...OFFICER, "/admin"] },
  supervisor: { login: ["/api/auth/demo-staff", { employee_id: "SP-101" }], routes: OFFICER },
  compliance: { login: ["/api/auth/demo-staff", { employee_id: "CM-102" }], routes: OFFICER },
  researcher: {
    login: ["/api/auth/demo-login", { persona: "meera" }],
    routes: ["/research/model", "/observatory", "/model-lab", "/research/fairness", "/research/claims", "/research/audit", "/admin", "/regulatory", "/economy"],
  },
};
const REDIRECTS = [
  ["officer", "/lending", "/command-centre"],
  ["officer", "/analyse", "/cohorts"],
  ["officer", "/news", "/economy"],
  ["researcher", "/research/model-lab", "/model-lab"],
  ["applicant", "/my-business", "/registry"],
];
const VIEWPORTS = [{ w: 1440, h: 900 }, { w: 390, h: 844 }];
const THEMES = ["day", "night"];
const slug = (p) => (p === "/" ? "root" : p.replace(/^\//, "").replace(/[/?=&:]+/g, "_"));
const MIN_GUTTER = 24;

async function settle(page) {
  await page.waitForLoadState("networkidle", { timeout: 12_000 }).catch(() => {});
  await page.locator('.cs-skeleton, [aria-label^="Loading"], .cs-route-fallback').first()
    .waitFor({ state: "detached", timeout: 8_000 }).catch(() => {});
  await page.waitForTimeout(400);
}

async function newContext(browser, role, vp, theme) {
  const context = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, reducedMotion: "reduce" });
  await context.addInitScript((t) => {
    try {
      localStorage.setItem("creditsetu-theme", t);
      localStorage.setItem("creditsetu-onboarded", "1");
      localStorage.setItem("creditsetu-tour", "1");
      sessionStorage.setItem("creditsetu-splash", "1");
    } catch { /* ignore */ }
  }, theme);
  const login = ROLES[role].login;
  if (login) {
    const r = await context.request.post(BASE + login[0], { data: login[1], headers: { Origin: BASE } });
    if (!r.ok()) throw new Error(`${role}: sign-in failed ${r.status()} ${await r.text()}`);
  }
  return context;
}

/** Measurements taken in the page. */
async function measure(page) {
  return page.evaluate((minGutter) => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    };
    const h1s = [...document.querySelectorAll("h1")].filter(visible);
    const frame = document.querySelector(".cs-page-frame");
    let gutter = null;
    if (frame) {
      const main = frame.parentElement.getBoundingClientRect();
      const kids = [...frame.querySelectorAll("*")].filter((el) => {
        if (!visible(el) || el.closest("[aria-hidden='true']")) return false;
        const pos = getComputedStyle(el).position;
        return pos !== "fixed" && pos !== "absolute";
      });
      // Content edge: the leftmost / rightmost painted box inside the frame. A box inside a
      // scroll or clip container is cut to that container (its overflow is not on the page).
      const clipRect = (el) => {
        let r = el.getBoundingClientRect();
        let box = { left: r.left, right: r.right };
        for (let a = el.parentElement; a && a !== frame; a = a.parentElement) {
          const s = getComputedStyle(a);
          if (s.overflowX !== "visible" || s.position === "absolute" || s.position === "fixed") {
            const c = a.getBoundingClientRect();
            box = { left: Math.max(box.left, c.left), right: Math.min(box.right, c.right) };
          }
        }
        return box;
      };
      let left = Infinity, right = -Infinity, leftEl = null, rightEl = null;
      const name = (el) => el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "");
      for (const el of kids) {
        const r = clipRect(el);
        if (r.right <= r.left) continue;
        if (r.left < left) { left = r.left; leftEl = name(el); }
        if (r.right > right) { right = r.right; rightEl = name(el); }
      }
      gutter = { left: Math.round(left - main.left), right: Math.round(main.right - right), leftEl, rightEl };
    }
    const nav = (() => {
      const side = document.querySelector(".cs-sidebar__nav");
      if (side && visible(side)) {
        const links = [...side.querySelectorAll("a")];
        return { kind: "sidebar", entries: links.map((a) => ({ label: a.textContent.trim(), href: a.getAttribute("href") })) };
      }
      const pills = document.querySelector(".cs-pill-nav");
      if (pills) {
        const links = [...pills.querySelectorAll("a")].map((a) => ({ label: a.textContent.trim(), href: a.getAttribute("href") }));
        const menus = [...document.querySelectorAll(".cs-navmenu")].map((m) => ({ label: m.textContent.trim(), href: "menu" }));
        return { kind: "pills", entries: [...links, ...menus] };
      }
      return null;
    })();
    const launcher = document.querySelector(".cs-asksetu");
    return {
      url: location.pathname + location.search,
      h1: h1s.map((h) => ({ text: h.textContent.trim().slice(0, 80), size: parseFloat(getComputedStyle(h).fontSize) })),
      frame: Boolean(frame),
      gutter,
      minGutter,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      nav,
      launcher: launcher ? { visible: visible(launcher), collapsed: launcher.dataset.collapsed === "true" } : null,
    };
  }, MIN_GUTTER);
}

function problems(role, route, vp, m, axe, consoleErrors) {
  const out = [];
  const signedIn = role !== "anon";
  if (signedIn) {
    if (!m.frame) out.push("no page frame (gutter)");
    else if (m.gutter && (m.gutter.left < MIN_GUTTER || m.gutter.right < MIN_GUTTER))
      out.push(`gutter ${m.gutter.left}/${m.gutter.right}px < ${MIN_GUTTER}px (${m.gutter.left < MIN_GUTTER ? m.gutter.leftEl : m.gutter.rightEl})`);
  }
  if (m.overflowX > 1) out.push(`horizontal overflow ${m.overflowX}px`);
  if (m.h1.length !== 1) out.push(`${m.h1.length} visible H1`);
  // The public landing and sign-in hero headline is the design system's one exception to the
  // 32px cap (tokens: "Only the login hero headline is larger"); every app page is capped.
  if (signedIn) for (const h of m.h1) if (h.size > 32) out.push(`H1 ${h.size}px > 32px ("${h.text}")`);
  if (signedIn && m.nav && vp.w >= 1024) {
    const n = m.nav.entries.length;
    if (n > 7) out.push(`${n} top-level nav entries > 7`);
    const labels = m.nav.entries.map((e) => e.label);
    const hrefs = m.nav.entries.map((e) => e.href).filter((h) => h !== "menu");
    if (new Set(labels).size !== labels.length) out.push("duplicate nav labels");
    if (new Set(hrefs).size !== hrefs.length) out.push("duplicate nav targets");
  }
  if (signedIn && !["/copilot", "/help", "/regulatory"].includes(route) && !m.launcher?.visible) out.push("Ask Setu launcher missing");
  if (!signedIn && m.launcher) out.push("Ask Setu launcher on a public page");
  for (const v of axe) out.push(`axe ${v.impact}: ${v.id} (${v.nodes} nodes)`);
  // Signed out, the session probe answers 401 by design; aborted loads are navigation noise.
  const noise = (c) => /ERR_NETWORK_IO_SUSPENDED|ERR_ABORTED/.test(c) || (!signedIn && /status of 401/.test(c));
  for (const c of consoleErrors.filter((c) => !noise(c))) out.push(`console: ${c.slice(0, 160)}`);
  return out;
}

const browser = await chromium.launch();
const results = [];
const roles = Object.keys(ROLES).filter((r) => !onlyRoles || onlyRoles.includes(r));
mkdirSync(OUT, { recursive: true });

for (const role of roles) {
  for (const vp of VIEWPORTS) {
    for (const theme of THEMES) {
      const context = await newContext(browser, role, vp, theme);
      const page = await context.newPage();
      let consoleErrors = [];
      page.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(msg.text()); });
      page.on("pageerror", (err) => consoleErrors.push(String(err)));
      for (const route of ROLES[role].routes) {
        consoleErrors = [];
        const sep = route.includes("?") ? "&" : "?";
        await page.goto(`${BASE}${route}${sep}motion=off`, { waitUntil: "domcontentloaded" });
        await settle(page);
        const m = await measure(page);
        const axe = (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze())
          .violations.filter((v) => v.impact === "serious" || v.impact === "critical")
          .map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")) }));
        let shot = null;
        if (SHOTS) {
          const dir = join(OUT, "screenshots", role);
          mkdirSync(dir, { recursive: true });
          shot = join(dir, `${slug(route)}-${theme}-${vp.w}.png`);
          await page.screenshot({ path: shot });
        }
        // Phone: the launcher hides while a text field has focus.
        let typingHides = null;
        if (vp.w < 768 && m.launcher?.visible) {
          const field = page.locator('main input[type="text"], main input[type="search"], main input:not([type]), main textarea').first();
          if (await field.count()) {
            await field.focus().catch(() => {});
            await page.waitForTimeout(150);
            typingHides = !(await page.locator(".cs-asksetu").isVisible().catch(() => false));
            await page.evaluate(() => document.activeElement?.blur());
          }
        }
        const issues = problems(role, route, vp, m, axe, consoleErrors);
        if (typingHides === false) issues.push("Ask Setu stays visible while a field has focus (phone)");
        results.push({ role, route, theme, viewport: `${vp.w}x${vp.h}`, ...m, axe, typingHides, screenshot: shot, issues });
        console.log(`${issues.length ? "FAIL" : "ok  "} ${role} ${route} ${theme} ${vp.w}${issues.length ? "  " + issues.join("; ") : ""}`);
      }
      await context.close();
    }
  }
}

// Redirects of the simplified navigation.
const redirects = [];
for (const [role, from, to] of REDIRECTS) {
  if (!roles.includes(role)) continue;
  const context = await newContext(browser, role, VIEWPORTS[0], "day");
  const page = await context.newPage();
  await page.goto(`${BASE}${from}`, { waitUntil: "domcontentloaded" });
  await settle(page);
  const landed = new URL(page.url()).pathname;
  redirects.push({ role, from, to, landed, ok: landed === to });
  console.log(`${landed === to ? "ok  " : "FAIL"} redirect ${from} -> ${landed} (want ${to})`);
  await context.close();
}
await browser.close();

const failed = results.filter((r) => r.issues.length);
const summary = {
  base: BASE,
  pages: results.length,
  failed: failed.length,
  axe_serious_or_critical: results.reduce((n, r) => n + r.axe.length, 0),
  max_nav_entries: Object.fromEntries(roles.map((role) => [role, Math.max(0, ...results.filter((r) => r.role === role && r.nav).map((r) => r.nav.entries.length))])),
  min_gutter: Math.min(...results.filter((r) => r.gutter).map((r) => Math.min(r.gutter.left, r.gutter.right))),
  redirects,
};
writeFileSync(join(OUT, "verify-ui.json"), JSON.stringify({ summary, results }, null, 1));
console.log("\n" + JSON.stringify(summary, null, 1));
process.exit(failed.length || redirects.some((r) => !r.ok) ? 1 : 0);
