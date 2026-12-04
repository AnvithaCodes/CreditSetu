// Record one in-depth, captioned walk-through video per role, against the showcase server
// (scripts/run_showcase.ps1). Real actions are performed on screen: forms are typed, the language
// is switched, Read aloud runs (with sound added afterwards by scripts/finish_walkthrough.py).
//
//   BASE=http://127.0.0.1:8029 OUT=../walkthrough node scripts/record-role.mjs applicant
//   roles: applicant | officer | governance | researcher | all
//
// Output per role: OUT/<role>.webm and OUT/<role>.log.json (spoken sentences, chapters, skipped steps).
// The recording writes to the showcase database (an enterprise, a cohort, an override ...): run it
// on a fresh showcase data set.
import { resolve } from "node:path";
import { open, within } from "./walkthrough/lib.mjs";

const BASE = (process.env.BASE ?? "http://127.0.0.1:8029").replace(/\/+$/, "");
const OUT = resolve(process.env.OUT ?? "walkthrough");
const PACE = Number(process.env.PACE ?? 0.85);   // brisk: captions get reading time, nothing idles
const want = process.argv[2] ?? "all";

// ------------------------------------------------------------------------------- applicant
async function applicant(v) {
  const { page, caption, chapter, go, step, wait, tour, scroll, top, type, untilQuiet, show } = v;
  const R = "Applicant";
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await chapter("Applicant: Asha Verma", "A kirana shop owner in Mumbai with a thin credit file.<br/>Her journey through CreditSetu, in depth.", "CreditSetu · role 1 of 4");

  await step("sign in", async () => {
    await go("/login");
    await caption("Signing in", "Applicants sign in with a mobile number and password, in their own language. The demo has one-tap sign-in for seeded people.", R);
    await wait(3000);
    await go("/staff?demo=1");
    const tile = page.getByRole("button", { name: /Asha Verma/ });
    await show(tile);
    await tile.first().click();
    await page.waitForURL(/\/home/, { timeout: 15000 });
    await v.settled();
    await wait(1200);
  });
  if (!page.url().includes("/home")) await v.signIn("/api/auth/demo-login", { persona: "asha" }, "/home");

  await chapter("Home", "Where my application stands, in my language.", R);
  await caption("Namaste, Asha Verma", "The status stepper, the likelihood as a range (a range, not a promise) and her data sources. Every card can be read aloud.", R);
  await wait(4000);
  await step("read aloud (English)", async () => {
    await caption("Read aloud", "One tap reads the whole page aloud, sentence by sentence. The sentence being read is highlighted.", R);
    await v.press(page.getByRole("button", { name: "Read aloud" }));
    await untilQuiet(45000);
  });
  await step("why a range", async () => {
    const why = page.getByRole("button", { name: /Why a range/ });
    await show(why);
    await caption("Why a range?", "Nobody can know one exact number for a person, so CreditSetu shows the plausible range from the model's reliability.", R);
    await why.first().click();
    await wait(4500);
    await page.keyboard.press("Escape");
    await wait(600);
  });
  await step("data source sync", async () => {
    const sync = page.getByRole("button", { name: /^Sync/ });
    await show(sync, 600);
    await caption("Her data sources", "UPI payments, mobile recharges and GST returns. Sync re-checks a source; this demo's data is synthetic, so it reports no new records.", R);
    await sync.first().click();
    await wait(3500);
  });
  await top();

  await chapter("In her language", "Seven languages, with Read aloud in the page language.", R);
  await step("voice commands", async () => {
    const box = page.getByPlaceholder(/open why|change language/i);
    await show(box);
    await caption("Voice commands", "Speak a command, or type it. \"open why\" jumps to the reasons card.", R);
    await type(box, "open why", 70);
    await page.keyboard.press("Enter");
    await wait(3500);
    await v.top();
    await caption("Changing language by voice", "\"change language Hindi\": every word on the page, including the model's reasons, switches to Hindi.", R);
    await type(box, "change language Hindi", 60);
    await page.keyboard.press("Enter");
    await wait(3000);
    await caption("The same page, in Hindi", "Every word, including the model's reasons. Read aloud speaks in the page language with the device's voice or the server voice.", R);
    await wait(3500);
    await scroll(500, 2200);
    await top();
  });
  await step("switch to Tamil", async () => {
    await page.getByRole("button", { name: /Language|भाषा/ }).first().click();
    await wait(900);
    await page.getByText("தமிழ்", { exact: false }).first().click();
    await caption("Tamil", "Each language has its own script. Hinglish, Hindi, Marathi, Tamil, Telugu and Kannada are all available.", R);
    await wait(4000);
  });
  await step("back to English", async () => {
    await page.getByRole("button", { name: /Language|மொழி|भाषा/ }).first().click();
    await wait(900);
    await page.getByText("English", { exact: true }).first().click();
    await wait(2000);
  });

  await chapter("Improve", "What would help, and by how much, without a promise.", R);
  await step("improve", async () => {
    await go("/improve");
    await caption("The gap to the approval line", "Her range touches the policy line, so an officer reviews it. The planks show which changes close the gap.", R);
    await wait(4500);
    await scroll(560, 1800);
    await caption("The goal ladder", "Each step comes from the model's recourse search, with what that change does on its own.", R);
    await wait(4000);
    const slider = page.getByRole("slider", { name: "Transaction frequency" });
    await show(slider);
    await caption("Try a change (what-if)", "Moving a slider re-scores with the real model. The dot on the people-like-you map moves too.", R);
    await slider.focus();
    for (let i = 0; i < 10; i += 1) { await page.keyboard.press("ArrowRight"); await wait(220); }
    await wait(3500);
    const reset = page.getByRole("button", { name: /^Reset/ });
    if (await reset.count()) { await reset.first().click(); await wait(1500); }
  });

  await chapter("My result", "Why the model said what it said.", R);
  await step("result", async () => {
    await go("/result");
    await caption("The range and the people like her", "The gauge, and the five most similar past applicants, each with what happened to them.", R);
    await wait(4000);
    await scroll(620, 2000);
    await caption("How this decision was made", "Her signals, the model and the range, then the reasons that helped and held her back.", R);
    await wait(4000);
    await scroll(620, 2000);
    await caption("How your score was calculated", "A waterfall: each signal's push up or down from the average applicant (TreeSHAP), in plain words.", R);
    await wait(4500);
    await scroll(620, 2000);
    await caption("Fairness receipt", "What the model never uses (gender, religion, caste, location) and the audit's flag rule.", R);
    await wait(4000);
    await top();
  });

  await chapter("Consent and privacy", "She decides what her data is used for.", R);
  await step("consent toggle", async () => {
    await go("/consent");
    await caption("Her choices", "Use for this decision, a human review, and helping improve the model: three separate switches.", R);
    await wait(3500);
    const sw = page.locator("label.cs-switch").filter({ hasText: /improve the model/i });
    await show(sw);
    await caption("Turning a choice on", "Every change is written to the tamper-evident ledger and appears in \"Who looked at my application\".", R);
    await sw.first().click();
    await wait(3500);
    await scroll(700, 2200);
    await top();
    await sw.first().click();
    await wait(2000);
  });

  await chapter("Asking for a person", "Any applicant can ask for a human review.", R);
  await step("help review", async () => {
    await go("/help");
    const area = page.locator("#help-message");
    await show(area);
    await caption("Ask a person to review", "Her note goes to an officer with her reasons. Asking never counts against her.", R);
    await type(area, "My stock turns over faster in festival months. Please look at October and November.", 28);
    await v.press(page.getByRole("button", { name: "Ask for a review" }));
    await wait(3500);
    await caption("Words we use, and questions people ask", "Plain definitions and answers. Every card can be read aloud.", R);
    await scroll(700, 1800);
    const faq = page.locator("summary").first();
    if (await faq.count()) { await show(faq, 400); await faq.click(); await wait(3000); }
    await top();
  });
  await step("tracking", async () => {
    await go("/tracking");
    await caption("Application tracking", "The stages, and the full history from the ledger: her review request is already there.", R);
    await wait(4500);
  });

  await chapter("Credit Passport", "A portable, verifiable summary.", R);
  await step("passport", async () => {
    await go("/passport");
    await caption("Credit Passport", "The range, three reasons, a fairness receipt and a QR code anyone can scan to verify it on the public ledger.", R);
    await wait(4500);
    await scroll(600, 2200);
    await top();
  });

  await chapter("Ask Setu", "An assistant for her own result and the lending rules.", R);
  await step("copilot: my result", async () => {
    await go("/copilot");
    await v.press(page.getByRole("tab", { name: "My result" }));
    await caption("Ask about her own result", "She taps a question. Setu answers from her own case: her reasons, in plain words.", R);
    await v.press(page.getByRole("button", { name: "Why did I get these reasons?" }));
    await page.getByText(/reasons behind your estimate/i).last().waitFor({ timeout: 20000 });
    await wait(4500);
    await scroll(350, 2500);
  });
  await step("copilot: rules", async () => {
    await top();
    await v.press(page.getByRole("tab", { name: "Rules" }));
    await caption("Ask about the lending rules", "Answers come from retrieved RBI clauses, with the section cited; nothing is made up.", R);
    await v.press(page.getByRole("button", { name: "What cooling-off period applies to a digital loan?" }).last());
    await v.press(page.getByRole("button", { name: "Find evidence" }));
    await page.getByText(/§/).last().waitFor({ timeout: 20000 });
    await wait(5000);
  });

  await chapter("My business", "Her enterprise records: the books behind the assessment.", R);
  await step("add enterprise", async () => {
    await go("/registry");
    await caption("Enterprise registry", "Her businesses, with accounts, transactions, invoices, payables, debts, assets and files.", R);
    await wait(3500);
    await page.getByRole("button", { name: /Add new enterprise/ }).first().click();
    await wait(1200);
    await caption("Adding a new enterprise", "A second business: a tailoring unit in Madurai.", R);
    await type(page.getByLabel("Enterprise name", { exact: true }), "Lakshmi Tailoring Works", 40);
    await page.getByLabel("Industry", { exact: true }).selectOption("Services").catch(() => {});
    await type(page.getByLabel("Employees", { exact: true }), "3", 80);
    await type(page.getByLabel("State", { exact: true }), "Tamil Nadu", 50);
    await type(page.getByLabel("District", { exact: true }), "Madurai", 50);
    await type(page.getByLabel("Six-digit PIN", { exact: true }), "625001", 80);
    await wait(800);
    const create = page.getByRole("button", { name: "Create enterprise" });
    await show(create, 500);
    await create.first().click();
    await wait(3500);
    await caption("Saved", "The new enterprise is in her registry; staff she shares it with can review it.", R);
    await wait(3000);
  });
  await step("financing", async () => {
    await go("/financing");
    await caption("Financing: Mudra schemes", "Compare published PMMY bands for the amount she needs. Lenders decide eligibility.", R);
    await wait(3000);
    const amt = page.getByLabel(/Amount sought/);
    await type(amt, "400000", 60);
    await page.getByRole("button", { name: "Check published bands" }).first().click();
    await wait(4500);
    await scroll(500, 2000);
    await top();
  });

  await chapter("Thank you", "Asha's journey: a range not a promise, reasons in her language, and a person in the loop.<br/>All data is synthetic.", "CreditSetu");
}

// ------------------------------------------------------------------------------- officer
async function officer(v) {
  const { page, caption, chapter, go, step, wait, tour, scroll, top, type, show } = v;
  const R = "Officer";
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await chapter("Loan officer: Rohan Iyer", "Deciding refer cases with the model's reasons, live data and an audit trail.", "CreditSetu · role 2 of 4");
  await step("sign in", () => v.signIn("/api/auth/demo-login", { persona: "rohan" }, "/officer/overview"));

  await chapter("Overview", "The desk at a glance, live.", R);
  await caption("Overview", "Pending refers, refers older than 24 hours, the approval rate and decisions written, then the decision mix, the queue preview and the ledger, re-verified on every load.", R);
  await wait(5000);
  await step("simulation", async () => {
    const sim = page.locator(".cs-overview__sim label.cs-switch");
    await show(sim);
    await caption("Live simulation", "Synthetic applicants flow through the real scoring path; each decision streams in as it happens.", R);
    await sim.click();
    await wait(2500);
    await scroll(560, 1500);
    await wait(7000);
    await caption("Everything updates", "The KPIs, the decision mix, the score bands and the ageing chart re-read the database after each event.", R);
    await scroll(500, 3500);
    await top();
    await sim.click();
    await wait(1800);
  });
  await scroll(1100, 2200);
  await caption("Needs attention and model health", "Escalations, review requests and refers waiting too long; the served model's version, policy lines and drift badge.", R);
  await wait(4500);
  await top();

  await chapter("The decision queue", "Refer first. Read, decide, and say why.", R);
  await step("queue", async () => {
    await go("/officer/queue");
    await caption("Decision queue", "Every scored application, refers first, with filters, saved views, keyboard shortcuts and a CSV export.", R);
    await wait(4000);
    await scroll(450, 2500);
    await top();
  });
  await step("review mode and override", async () => {
    await v.press(page.getByRole("button", { name: /Review mode/ }));
    await page.getByRole("heading", { name: "Refer backlog" }).waitFor({ timeout: 10000 });
    await caption("Review mode: the refer backlog", "One case at a time, lowest probability first: how each factor moved the model, and the applicant's key inputs.", R);
    await wait(5000);
    await v.press(page.locator(".cs-review").getByRole("button", { name: /Approve/ }));
    await caption("Every override needs a reason", "The officer picks the reason (or writes one). It is stored verbatim in the tamper-evident ledger.", R);
    await wait(3000);
    await v.press(page.getByRole("button", { name: /Income and repayment history verified/ }));
    await wait(2500);
    await caption("Next case: decline, with a reason", "The counter moves on. Each decision can be undone before it is committed.", R);
    await wait(2500);
    await v.press(page.locator(".cs-review").getByRole("button", { name: /Decline/ }));
    await wait(1500);
    const reason = page.locator(".cs-reason button, .cs-review button").filter({ hasText: /^\s*1/ }).first();
    await v.press(reason);
    await wait(3000);
    await page.keyboard.press("Escape");
    await wait(1500);
  });
  if (process.env.STOP_AFTER_OVERRIDE) return;
  await chapter("Lending", "A business's money, its review and its score.", R);
  await step("command centre", async () => {
    await go("/command-centre");
    await caption("Financial command centre", "Cash balance, net operating cash, outstanding invoices and the latest model estimate, built from the business's own books.", R);
    await wait(4000);
    await scroll(620, 2200);
    await caption("Monthly cash movement and obligations", "Income against expenses for a year, with supplier payables, debt and invoices due.", R);
    await wait(4000);
    await scroll(700, 2200);
    await top();
  });
  await step("registry", async () => {
    await go("/registry");
    await caption("Registry", "Accounts, transactions, invoices, payables, debts, assets and evidence files, each searchable.", R);
    await wait(3500);
    for (const tab of ["Transactions", "Invoices"]) {
      const t = page.getByRole("tab", { name: tab });
      if (await t.count()) { await t.first().click(); await wait(2800); }
    }
  });
  await step("workflow", async () => {
    await go("/workflow", 2500);
    await caption("Credit workflow", "Asha's review: intake, financial and document checks, the credit assessment and compliance are complete. The supervisor's sign-off is next.", R);
    await wait(5000);
    await page.getByRole("tab", { name: "Task table" }).click();
    await caption("Tasks, owners and hours", "Each stage has an owner and evidence. Only the right role can close it.", R);
    await wait(3500);
    await page.getByRole("tab", { name: "Activity" }).click();
    await wait(1500);
    await caption("Commenting on the review", "Comments and every revision are kept with the application.", R);
    await type(page.getByLabel("Review comment"), "Field visit booked for Friday; will photograph the stock register.", 25);
    await v.press(page.getByRole("button", { name: "Post comment" }));
    await wait(3500);
  });
  await step("assessment", async () => {
    await go("/assessment");
    await caption("Assessment workspace", "Score a thin-file application from manual values, a held-out sample or a workspace business.", R);
    await wait(3000);
    const sample = page.getByLabel(/Load a held-out sample/);
    await sample.selectOption({ label: "Borderline (refer)" }).catch(async () => { await sample.selectOption({ index: 1 }); });
    await wait(1500);
    const score = page.getByRole("button", { name: /Score and save decision/ });
    await show(score);
    await score.click();
    await wait(4500);
    await caption("Every decision with its explanation", "The probability, the decision against the policy lines, and the reasons, saved together.", R);
    await scroll(700, 2500);
    await scroll(700, 2500);
    await top();
  });

  await chapter("Analyse", "Groups, plans, the book and the field.", R);
  await step("cohort", async () => {
    await go("/cohorts");
    await caption("Cohort intelligence", "Define a cohort by sector or district and compare it with the rest.", R);
    await wait(2500);
    await type(page.getByLabel("Cohort name"), "Textile units, South India", 40);
    await type(page.getByLabel("Sector"), "Textiles", 50);
    await v.press(page.getByRole("button", { name: "Save cohort" }));
    await wait(4000);
    await scroll(600, 2500);
    await top();
  });
  await step("planning", async () => {
    await go("/planning");
    await caption("Financial planning lab", "Stress a loan before it is made: a revenue shock, higher costs and the cash left each month.", R);
    await wait(2500);
    await type(page.getByLabel("Scenario name"), "Diwali stock build", 40);
    const calc = page.getByRole("button", { name: "Calculate and save" });
    await show(calc);
    await calc.click();
    await wait(4000);
    await scroll(650, 2500);
    await top();
  });
  for (const [path, title, body] of [
    ["/portfolio", "Portfolio and repayments", "Principal, repayments recorded and arrears for each loan account."],
    ["/officer/compare", "Compare two cases", "Two applicants side by side, input by input, with their reasons."],
    ["/map", "Field verification map", "Shopfront pins and scheduled field visits, linked to workflow tasks."],
  ]) {
    await step(path, async () => {
      await go(path);
      await caption(title, body, R);
      await wait(4000);
      await scroll(600, 2200);
      await top();
    });
  }

  await chapter("Governance and rules", "Audit, grievances and the regulations.", R);
  await step("audit", async () => {
    await go("/officer/audit");
    await caption("Audit trail", "Every decision, override, consent and access record, hash-chained so tampering is detectable.", R);
    await wait(4000);
    await scroll(600, 2200);
    await go("/officer/audit?tab=grievances");
    await caption("Grievances", "Borrower complaints, open, under review or resolved, each with a written response.", R);
    await wait(4000);
  });
  await step("regulatory", async () => {
    await go("/regulatory", 2500);
    await caption("Regulatory intelligence", "Ask a question of the RBI corpus; the answer cites the clauses it used.", R);
    await wait(2500);
    // The suggestion chip, matched exactly (past conversations in the sidebar carry the same text).
    await v.press(page.getByRole("button", { name: "What must commercial banks disclose in the Key Facts Statement?", exact: true }));
    await wait(800);
    await v.press(page.getByRole("button", { name: "Find evidence", exact: true }));
    await page.getByText(/§/).last().waitFor({ timeout: 20000 });
    await caption("Answered with the clause", "Ranked evidence: the RBI clauses that answer the question, with their section numbers, the edition in force and a link to the original.", R);
    await wait(5000);
    const second = page.getByRole("button", { name: /^2\./ }).first();
    if (await second.count()) { await v.press(second); await wait(3500); }
    await top();
  });
  await step("newsroom", async () => {
    await go("/economy");
    await caption("Economic newsroom", "RBI notifications, economic indicators and watchlists for the sectors the lender serves.", R);
    await wait(3500);
    const w = page.getByRole("tab", { name: "Watchlists" });
    if (await w.count()) { await w.first().click(); await wait(3000); }
  });
  await chapter("Thank you", "The officer decides, the model explains, the ledger remembers.<br/>All data is synthetic.", "CreditSetu");
}

// ------------------------------------------------------------------------------- governance
async function governance(v) {
  const { page, caption, chapter, go, step, wait, scroll, top, type, show } = v;
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await chapter("Supervisor, compliance and admin", "Sign-off, checks and governance.", "CreditSetu · role 3 of 4");

  await chapter("Supervisor: Ananya Deshmukh", "Only a supervisor can sign off a decision.", "Supervisor");
  await step("supervisor sign-off", async () => {
    await v.signIn("/api/auth/demo-staff", { employee_id: "SP-101" }, "/workflow");
    await caption("Asha's review, waiting for sign-off", "Five stages are complete. The final \"Human review complete\" task belongs to a supervisor.", "Supervisor");
    await wait(4500);
    await page.getByText("Human review complete", { exact: false }).first().click({ force: true });
    await wait(1200);
    await page.getByRole("tab", { name: "Task & Peer Review" }).click();
    await wait(1500);
    await caption("Signing off", "The supervisor sets the task to Completed with an evidence note.", "Supervisor");
    await page.getByLabel("Status", { exact: true }).selectOption("completed");
    await type(page.getByLabel("Evidence note"), "Reviewed reasons, field visit and compliance sign-off; sanction as requested.", 22);
    await page.getByRole("button", { name: "Save record" }).first().click();
    await wait(3000);
    await page.getByRole("tab", { name: "Graph" }).click();
    await caption("Review complete", "Every stage is now done and the workflow is closed for edits. A new review needs a new application.", "Supervisor");
    await wait(5000);
  });

  await chapter("Compliance: Vikram Rao", "Checks, peer reviews and grievances.", "Compliance");
  await step("compliance grievance", async () => {
    // Off camera: Asha raises a fresh grievance on her store, so compliance has an open one to resolve.
    await v.signIn("/api/auth/demo-login", { persona: "asha" });
    const filed = await v.apiCall("POST", "/api/platform/enterprises/1/grievances",
      { subject: "Processing fee not explained", detail: "The officer did not tell me about the processing fee before I signed." });
    if (filed.status !== 201) throw new Error(`grievance setup ${filed.status} ${filed.text}`);
    await v.signIn("/api/auth/demo-staff", { employee_id: "CM-102" }, "/officer/audit?tab=grievances");
    await caption("Grievances", "Open complaints from borrowers. Compliance reviews each one and writes the response.", "Compliance");
    await wait(4000);
    const open = page.getByRole("row").filter({ hasText: /open|under_review/i }).getByRole("button", { name: "Open" }).first();
    await show(open);
    await open.click();
    await wait(2000);
    await page.locator("select[name='status']:has(option[value='resolved'])").last().selectOption("resolved");
    await type(page.locator("[name='resolution']").last(), "Spoke to the borrower, corrected the record and sent the key fact statement in Hindi.", 22);
    await v.press(page.getByRole("button", { name: "Save record" }).last());
    await wait(3500);
    await caption("Resolved, with a written response", "The resolution is kept with the grievance and in the audit trail.", "Compliance");
    await wait(3500);
  });

  await chapter("Admin", "Staff, policies and the data itself.", "Admin");
  await step("admin policy", async () => {
    await v.signIn("/api/auth/demo-staff", { employee_id: "AD-100" }, "/officer/audit?tab=grievances");
    await caption("Publishing a policy version", "Policies are versioned; applicants consent to a specific version.", "Admin");
    await wait(2500);
    await type(page.locator("input[name='name']").last(), "Demo responsible lending policy", 25);
    await type(page.locator("input[name='version']").last(), "2027.1", 60);
    await type(page.locator("[name='description']").last(), "Adds a Tamil and Telugu key fact statement and a 15-day grievance target.", 22);
    await v.press(page.getByRole("button", { name: "Publish policy version" }));
    await wait(3500);
  });
  await step("admin data", async () => {
    await go("/admin");
    await caption("Admin data explorer", "All platform tables with per-table analytics, CSV export and audited edits that need a written reason.", "Admin");
    await wait(4500);
    await scroll(650, 2500);
    await scroll(650, 2500);
    await top();
  });
  await chapter("Thank you", "Four eyes on every decision, and a record of each one.<br/>All data is synthetic.", "CreditSetu");
}

// ------------------------------------------------------------------------------- researcher
async function researcher(v) {
  const { page, caption, chapter, go, step, wait, scroll, top, show } = v;
  const R = "Researcher";
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await chapter("Researcher: Dr. Meera Nair", "Is the model honest, calibrated and fair? Every number traced to its source.", "CreditSetu · role 4 of 4");
  await step("sign in", () => v.signIn("/api/auth/demo-login", { persona: "meera" }, "/research/model"));

  await chapter("Model and calibration", "Does a 70% prediction really repay 70% of the time?", R);
  await caption("The model card", "The policy lines, the held-out test period and 6,000 held-out cases, with what the numbers do NOT show.", R);
  await wait(5000);
  await scroll(620, 2200);
  await caption("Headline metrics, with intervals", "Held-out AUC, Brier skill, ECE and calibration slope, each with its 95% interval, and 34 of 34 claims verified.", R);
  await wait(4500);
  await scroll(620, 2200);
  await caption("Reliability diagram", "Predicted against observed repayment; the gap is stated in plain words.", R);
  await wait(4500);
  await step("technical toggle", async () => {
    await top();
    await page.getByRole("button", { name: "Technical" }).first().click();
    await caption("Plain language or technical", "The same results, written for a borrower or for a reviewer.", R);
    await wait(3500);
    for (const tab of ["Experiments A–E", "Real-data check", "Limitations"]) {
      const t = page.getByRole("button", { name: tab }).or(page.getByRole("tab", { name: tab }));
      if (await t.count()) { await t.first().click(); await wait(3200); }
    }
    await page.getByRole("button", { name: "Plain language" }).first().click().catch(() => {});
  });

  await chapter("Fairness lab", "Testing the audit on worlds with a known answer.", R);
  await step("fairness", async () => {
    await go("/research/fairness");
    await caption("Pick a world", "Four synthetic worlds: no disparity, a compensating proxy, a real outcome gap, and measurement bias. Each has an expected verdict.", R);
    await wait(4000);
    for (const name of [/No disparity/, /Real outcome gap/, /Measurement bias/]) {
      const b = page.getByRole("button", { name }).first();
      if (await b.count()) { await b.click(); await wait(2600); }
    }
    await scroll(600, 2000);
    await caption("The flag rule, replayed", "Demographic parity, equal opportunity and calibration gaps across rural and urban proxies, step by step. No caste or gender groups.", R);
    const replay = page.getByRole("button", { name: /Replay the rule/ });
    if (await replay.count()) { await replay.first().click(); await wait(6000); }
    await scroll(700, 2500);
    await caption("Mitigation trade-offs", "What each mitigation costs in default rate and approvals.", R);
    await wait(4000);
    await top();
  });

  await chapter("Claims registry", "Every claim, its source and its check.", R);
  await step("claims", async () => {
    await go("/research/claims");
    await caption("34 claims, all verified", "Each claim links to its evidence and code; the product's numbers come from these results.", R);
    await wait(4000);
    await scroll(650, 2200);
    await scroll(650, 2200);
    await top();
  });

  await chapter("Observatory", "The counterfactual landscape and the cheapest path to approval.", R);
  await step("observatory", async () => {
    await go("/observatory", 4000);
    await caption("Explore the model surface", "Each cell is a changed profile scored by the model; energy combines the shortfall, the effort and the number of changes.", R);
    await wait(4000);
    const play = page.getByRole("button", { name: "Play search path" });
    await show(play);
    await caption("Play the search path", "Downhill steps, then across a flat stretch of the calibrated model to the best cell that meets the approval line.", R);
    await play.click();
    await wait(9000);
    for (const view of ["2D energy grid", "Basins & directions", "Pareto trade-offs"]) {
      const b = page.getByRole("button", { name: view });
      if (await b.count()) { await b.first().click(); await wait(3000); }
    }
  });
  await step("model lab", async () => {
    await go("/model-lab");
    const tab = page.getByRole("tab", { name: "XGBoost lab" });
    if (await tab.count()) { await tab.first().click(); await wait(2000); }
    await caption("Model lab", "Glass-box view of the 150-tree model: follow one applicant down one tree, then see calibration turn the raw score into a probability.", R);
    await wait(4500);
    await scroll(650, 2500);
    await scroll(650, 2500);
    await top();
  });
  await chapter("Thank you", "Calibrated, explained, audited for fairness, and honest about its limits.<br/>All data is synthetic.", "CreditSetu");
}

// ------------------------------------------------------------------------------- run
const STORIES = { applicant, officer, governance, researcher };
const roles = want === "all" ? Object.keys(STORIES) : [want];
for (const role of roles) {
  if (!STORIES[role]) throw new Error(`unknown role ${role}`);
  const v = await open({ base: BASE, out: OUT, pace: PACE });
  const t0 = Date.now();
  // A whole role never takes more than 25 minutes; if it does, stop and keep what was recorded.
  await within(STORIES[role](v), 25 * 60000, `${role} story`).catch((err) => { v.skipped.push(String(err.message)); console.log(err.message); });
  const result = await v.close(role);
  console.log(JSON.stringify({ role, video: result.video, seconds: Math.round((Date.now() - t0) / 1000),
    spoken: result.log.filter((e) => e.kind === "speech").length, skipped: result.skipped }, null, 2));
}
