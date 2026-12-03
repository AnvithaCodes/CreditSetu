// Record a captioned walk-through video of CreditSetu (every role, every main screen), for a
// mentor or a demo. Run it against the showcase server (scripts/run_showcase.ps1):
//
//   BASE=http://127.0.0.1:8029 OUT=../walkthrough node scripts/record-walkthrough.mjs
//
// One continuous browser session; roles are switched with the demo sign-in. Each screen gets a
// caption (what it is and what it shows); key actions are performed live (the officer turns the
// simulator on, opens a case, the search path plays, the applicant moves a what-if slider).
// Output: OUT/walkthrough.webm plus OUT/chapters.txt (script-clock timestamps; the recorded video
// can run slower than the script clock, so take final chapter times from the video's scene cuts).
// Steps that fail are logged and skipped so one missing control never ruins the recording.
// MP4 for sharing: ffmpeg -i walkthrough.webm -c:v libx264 -crf 24 -pix_fmt yuv420p -movflags +faststart -an out.mp4
import { chromium } from "@playwright/test";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const BASE = (process.env.BASE ?? "http://127.0.0.1:8029").replace(/\/+$/, "");
const OUT = resolve(process.env.OUT ?? "walkthrough");
const W = 1440;
const H = 900;
const PACE = Number(process.env.PACE ?? 1); // >1 slows every pause down

mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const chapters = [];
const skipped = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms * PACE));

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: W, height: H },
  recordVideo: { dir: OUT, size: { width: W, height: H } },
});
await context.addInitScript(() => {
  try {
    localStorage.setItem("creditsetu-onboarded", "1");
    localStorage.setItem("creditsetu-tour", "1");
    sessionStorage.setItem("creditsetu-splash", "1");
  } catch { /* ignore */ }
});
const page = await context.newPage();

// ------------------------------------------------------------------ overlay helpers
async function overlay(kind, title, body, role) {
  await page.evaluate(
    ({ kind, title, body, role }) => {
      const id = "__walk";
      document.getElementById(id)?.remove();
      if (!title) return;
      const box = document.createElement("div");
      box.id = id;
      box.setAttribute("aria-hidden", "true");
      const card = kind === "card";
      Object.assign(box.style, card
        ? { position: "fixed", inset: "0", zIndex: "2147483647", display: "grid", placeItems: "center",
            background: "radial-gradient(circle at 30% 20%, #5b3fd6 0%, #1b1f4b 60%, #0f1230 100%)", color: "#fff",
            fontFamily: "Sora, Inter, system-ui, sans-serif", textAlign: "center", padding: "0 10%" }
        : { position: "fixed", left: "50%", bottom: "28px", transform: "translateX(-50%)", zIndex: "2147483647",
            maxWidth: "980px", width: "calc(100% - 120px)", background: "rgba(16,18,48,.92)", color: "#fff",
            borderRadius: "16px", padding: "16px 22px", boxShadow: "0 12px 40px rgba(0,0,0,.35)",
            fontFamily: "Inter, system-ui, sans-serif", border: "1px solid rgba(255,255,255,.18)", pointerEvents: "none" });
      box.innerHTML = card
        ? `<div><div style="font-size:15px;letter-spacing:.18em;text-transform:uppercase;opacity:.75;margin-bottom:18px">${role ?? "CreditSetu"}</div>
             <div style="font-size:54px;font-weight:700;line-height:1.1">${title}</div>
             <div style="font-size:22px;opacity:.85;margin-top:22px;line-height:1.5">${body ?? ""}</div></div>`
        : `<div style="display:flex;gap:12px;align-items:baseline">
             ${role ? `<span style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;background:#f5a524;color:#1b1f4b;border-radius:999px;padding:3px 10px;white-space:nowrap">${role}</span>` : ""}
             <span style="font-size:19px;font-weight:700">${title}</span></div>
           <div style="font-size:16px;line-height:1.5;opacity:.92;margin-top:6px">${body ?? ""}</div>`;
      document.body.appendChild(box);
    },
    { kind, title, body, role },
  );
}
const caption = (title, body, role) => overlay("caption", title, body, role);

async function chapter(title, body, role) {
  chapters.push({ at: (Date.now() - t0) / 1000, title });
  await overlay("card", title, body, role);
  await wait(3200);
  await overlay("caption", null);
}

async function go(path, settle = 1800) {
  await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("load").catch(() => {});
  await page.locator("h1").first().waitFor({ timeout: 15000 }).catch(() => {});
  await settled();
  await wait(settle);
}

/** Wait (at most 15 s) until no skeleton, busy region or "Loading…/Connecting…" text is on screen. */
async function settled() {
  await page.waitForFunction(() => {
    const shown = (el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
    if ([...document.querySelectorAll(".cs-skeleton, [aria-busy='true']")].some(shown)) return false;
    const main = document.querySelector("main") ?? document.body;
    return ![...main.querySelectorAll("p, span, div, li")].some((el) =>
      el.children.length === 0 && /^(Loading|Connecting)/.test((el.textContent ?? "").trim()) && shown(el));
  }, null, { timeout: 15000, polling: 250 }).catch(() => {});
}

/** Scroll the page (or the main scroller) down in gentle steps, then back to the top. */
async function tour(steps = 4, pause = 1700) {
  for (let i = 0; i < steps; i += 1) {
    await page.evaluate((h) => {
      const main = document.querySelector("main");
      const target = main && main.scrollHeight > main.clientHeight + 10 ? main : window;
      target.scrollBy({ top: h * 0.62, behavior: "smooth" });
    }, H);
    await wait(pause);
  }
  await page.evaluate(() => {
    document.querySelector("main")?.scrollTo({ top: 0, behavior: "smooth" });
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  await wait(900);
}

async function step(name, fn) {
  try {
    await fn();
  } catch (err) {
    skipped.push(`${name}: ${String(err.message ?? err).split("\n")[0]}`);
    console.log(`skip  ${name}`);
  }
}

async function signIn(path, data, home) {
  await context.request.post(`${BASE}/api/auth/logout`, { headers: { Origin: BASE } }).catch(() => {});
  await page.evaluate(() => { try { localStorage.removeItem("creditsetu-session"); } catch { /* ignore */ } }).catch(() => {});
  const r = await context.request.post(BASE + path, { data, headers: { Origin: BASE } });
  if (!r.ok()) throw new Error(`sign-in ${path} ${r.status()}`);
  await go(home);
}

// ------------------------------------------------------------------ the story
await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
await chapter("CreditSetu", "Fair credit for India's small businesses, explained in your language.<br/>A walk-through of every role on synthetic data.", "Research prototype");

// 1. Landing
await chapter("1 · The public site", "What a visitor sees before signing in.", "Landing");
await go("/", 2200);
await caption("Fair credit, explained in your language", "A range instead of one number, the reasons in plain words, and a person in the loop. 7 languages; UN SDG 9.3.", "Landing");
await wait(4200);
await caption("Why a range, and people like you", "The gauge shows an honest range from the model's reliability. The map places the applicant among similar past cases.", "Landing");
await tour(5, 2000);
await caption("Live impact counters", "Every number on this page comes from the live API, such as decisions written, claims verified and ledger status. None is typed in by hand.", "Landing");
await wait(3500);

// 2. Applicant
await chapter("2 · Applicant: Asha Verma", "A kirana shop owner with a thin credit file.", "Applicant");
await step("applicant sign-in", () => signIn("/api/auth/demo-login", { persona: "asha" }, "/home"));
await caption("Home: Namaste, in her language", "Her application status, the likelihood as a range (a range, not a promise), her data sources with Sync, and Read aloud on every card.", "Applicant");
await wait(4500);
await tour(4, 1900);
await step("result", async () => {
  await go("/result");
  await caption("My result: why this decision", "The range gauge, the reasons that helped and held back, and a waterfall of how the score was calculated (TreeSHAP).", "Applicant");
  await wait(4000);
  await tour(5, 2000);
  await caption("Request a human review", "Any applicant can ask a person to look again. The request is written to the tamper-evident ledger.", "Applicant");
  await wait(3000);
});
await step("improve", async () => {
  await go("/improve");
  await caption("Improve: what would help", "The gap to the approval line, a goal ladder, and each change's effect on its own. Suggestions, never promises.", "Applicant");
  await wait(4000);
  const slider = page.getByRole("slider", { name: "Transaction frequency" });
  await slider.scrollIntoViewIfNeeded();
  await caption("Try a change (what-if)", "Moving a slider re-scores with the real model; the gauge and the dot on the map move.", "Applicant");
  await slider.focus();
  for (let i = 0; i < 8; i += 1) { await page.keyboard.press("ArrowRight"); await wait(250); }
  await wait(3500);
});
await step("consent", async () => {
  await go("/consent");
  await caption("Consent and data", "Switches for each purpose, where the data comes from, and who looked at the application. Every change goes into the ledger.", "Applicant");
  await wait(4000);
  await tour(3, 1800);
});
await step("tracking", async () => {
  await go("/tracking");
  await caption("Application tracking", "The stages and the full history, newest first.", "Applicant");
  await wait(4000);
});
await step("passport", async () => {
  await go("/passport");
  await caption("Credit Passport", "A portable summary with a QR code and a public verification link. Download it as a PDF or share it.", "Applicant");
  await wait(4500);
  await tour(2, 1800);
});
await step("help", async () => {
  await go("/help");
  await caption("Help", "Ask for a person, voice commands, a glossary and FAQs, all in plain words.", "Applicant");
  await wait(3500);
  await tour(3, 1700);
});
await step("copilot", async () => {
  await go("/copilot");
  await caption("Ask Setu (Copilot)", "Questions about her own result, or about the official lending rules: answers come from retrieved RBI clauses, with the source cited.", "Applicant");
  await wait(4000);
});

// 3. Officer
await chapter("3 · Loan officer: Rohan Iyer", "Decisions in real time, with a human in the loop.", "Officer");
await step("officer sign-in", () => signIn("/api/auth/demo-login", { persona: "rohan" }, "/officer/overview"));
await caption("Overview", "Pending refers, ageing, approval rate and decisions written, plus the decision mix, the queue preview and a ledger re-verified on every load.", "Officer");
await wait(4500);
await step("simulation on", async () => {
  // The checkbox sits under the styled track; click the switch's visible label, as a person would.
  const sim = page.locator(".cs-overview__sim label.cs-switch");
  await sim.scrollIntoViewIfNeeded();
  await caption("Live simulation: switching it on", "Synthetic applicants flow through the real scoring path. Watch the live decisions stream in.", "Officer");
  await sim.click();
  await wait(2000);
  await page.evaluate(() => window.scrollBy({ top: 520, behavior: "smooth" }));
  await wait(9000);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await wait(1200);
  await sim.click();
  await wait(1500);
});
await tour(4, 1900);
await step("queue", async () => {
  await go("/officer/queue");
  await caption("Decision queue", "Refer cases come first. Open a case beside the queue to read the reasons, the policy lines and the audit trail.", "Officer");
  await wait(3500);
  await page.locator("main").click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press("j");
  await wait(500);
  await page.keyboard.press("Enter");
  await wait(2500);
  await caption("Override with a reason", "The officer can approve or decline against the model, but must write why. Every override is logged with its reason.", "Officer");
  await wait(4500);
});
await step("command centre", async () => {
  await go("/command-centre");
  await caption("Lending · Financial command centre", "A business's cash balance, monthly cash movement and upcoming obligations, built from its own books.", "Officer");
  await wait(4000);
  await tour(4, 1900);
});
await step("registry", async () => {
  await go("/registry");
  await caption("Enterprise registry", "Accounts, transactions, invoices, payables, debts, assets and evidence files for each business.", "Officer");
  await wait(4000);
  await tour(2, 1700);
});
await step("workflow", async () => {
  await go("/workflow", 2500);
  await caption("Credit workflow (assessment review)", "A dependency graph of review stages. Intake, financial, document, assessment and compliance are done; the supervisor's sign-off is next.", "Officer");
  await wait(4500);
  await page.getByRole("tab", { name: "Task table" }).click();
  await caption("Who did what", "Each task has an owner, a status and evidence. Only the right role can close each stage.", "Officer");
  await wait(3500);
  await page.getByRole("tab", { name: "Stage board" }).click();
  await wait(3000);
  await page.getByRole("tab", { name: "Activity" }).click();
  await caption("Activity and peer review", "Comments, a peer review answered by compliance, and every revision of the workflow.", "Officer");
  await wait(3500);
});
await step("assessment", async () => {
  await go("/assessment");
  await caption("Assessment workspace", "Score a thin-file application from manual values, a held-out sample or a workspace business. Each decision is saved with its explanation.", "Officer");
  await wait(4000);
  await tour(3, 1800);
});
for (const [path, title, body] of [
  ["/cohorts", "Analyse · Cohorts", "Compare groups of businesses by sector or district."],
  ["/planning", "Planning", "Improvement plans from model recourse, with their progress."],
  ["/portfolio", "Portfolio", "Loans, repayments and the health of the book."],
  ["/officer/compare", "Compare", "Two cases side by side, input by input."],
  ["/map", "Field map", "Shopfront pins and scheduled field-verification visits."],
]) {
  await step(path, async () => {
    await go(path);
    await caption(title, body, "Officer");
    await wait(3800);
    await tour(2, 1700);
  });
}
await step("audit", async () => {
  await go("/officer/audit");
  await caption("Governance · Audit trail", "Every decision, override, consent and access record, hash-chained so tampering is detectable.", "Officer");
  await wait(4000);
  await go("/officer/audit?tab=grievances");
  await caption("Grievances", "Complaints from borrowers: open, under review and resolved, each with a written resolution.", "Officer");
  await wait(4000);
});
await step("regulatory", async () => {
  await go("/regulatory", 2500);
  await caption("Regulatory intelligence", "Search and ask questions over the RBI corpus, with the clause cited.", "Officer");
  await wait(4000);
  await go("/economy");
  await caption("Economic newsroom", "Indicators and news for the sectors the lender serves, with watchlists.", "Officer");
  await wait(3500);
});

// 4. Supervisor, compliance, admin
await chapter("4 · Supervisor, compliance and admin", "The people who sign off, check and govern.", "Governance");
await step("supervisor", async () => {
  await signIn("/api/auth/demo-staff", { employee_id: "SP-101" }, "/workflow");
  await caption("Supervisor", "Signs off the final decision task and assigns work. Officers cannot close this stage themselves.", "Supervisor");
  await wait(4500);
});
await step("compliance", async () => {
  await signIn("/api/auth/demo-staff", { employee_id: "CM-102" }, "/officer/audit?tab=grievances");
  await caption("Compliance", "Answers peer reviews, completes compliance checks and resolves grievances.", "Compliance");
  await wait(4500);
});
await step("admin", async () => {
  await signIn("/api/auth/demo-staff", { employee_id: "AD-100" }, "/admin");
  await caption("Admin", "Staff accounts, policy versions and record tables, where every edit needs a written reason.", "Admin");
  await wait(4500);
  await tour(3, 1800);
});

// 5. Researcher
await chapter("5 · Researcher: Dr. Meera Nair", "Is the model honest, calibrated and fair?", "Researcher");
await step("researcher sign-in", () => signIn("/api/auth/demo-login", { persona: "meera" }, "/research/model"));
await caption("Model and calibration", "Held-out AUC with its 95% interval, Brier skill, ECE, calibration slope, and the claims verified from the full run.", "Researcher");
await wait(4500);
await tour(5, 2100);
await step("fairness", async () => {
  await go("/research/fairness");
  await caption("Fairness lab", "Four synthetic worlds with a known answer, audit gaps across rural/urban proxies, and the cost of each mitigation. No caste or gender groups.", "Researcher");
  await wait(4500);
  await tour(4, 2000);
});
await step("claims", async () => {
  await go("/research/claims");
  await caption("Claims registry", "Every research claim with its source and its check. The product's numbers trace back to these results.", "Researcher");
  await wait(4000);
  await tour(3, 1800);
});
await step("observatory", async () => {
  await go("/observatory", 4000);
  await caption("Observatory: the counterfactual landscape", "Each cell is a changed profile scored by the model. The search path shows the cheapest way to reach the approval line.", "Researcher");
  await wait(3500);
  const play = page.getByRole("button", { name: "Play search path" });
  await play.scrollIntoViewIfNeeded();
  await play.click();
  await wait(9000);
});
await step("model lab", async () => {
  await go("/model-lab");
  await caption("Model lab", "The experiments behind the served model, side by side.", "Researcher");
  await wait(4000);
  await tour(3, 1800);
});

await chapter("Thank you", "All data is synthetic. Thresholds are illustrative. A research prototype, not a lending product.", "CreditSetu");
await wait(1000);

// ------------------------------------------------------------------ finish
const video = page.video();
await context.close();
await browser.close();
const raw = await video.path();
const final = join(OUT, "walkthrough.webm");
renameSync(raw, final);
const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.round(s % 60)).padStart(2, "0")}`;
writeFileSync(join(OUT, "chapters.txt"), chapters.map((c) => `${mmss(c.at)}  ${c.title}`).join("\n") + "\n");
console.log(JSON.stringify({ video: final, seconds: Math.round((Date.now() - t0) / 1000), chapters: chapters.length, skipped }, null, 2));
