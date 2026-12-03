# CreditSetu showcase: a guided walk-through

This guide covers a 15–20 minute demo of every part of CreditSetu, on a data set that fills every screen.
All data is synthetic. No real person, business or loan appears anywhere.

## Start it

```powershell
cd frontend; npm ci; npm run build; cd ..
powershell -ExecutionPolicy Bypass -File scripts\run_showcase.ps1          # fresh data, http://127.0.0.1:8029
powershell -ExecutionPolicy Bypass -File scripts\run_showcase.ps1 -KeepData # restart without reseeding
```

Seeding takes about two minutes. The seeder also tests the product end to end: it calls each feature through
the real API, as the role that is allowed to use it, and stops with a list of failures if any check fails.
The results are in `outputs/showcase-report.json`.

The server starts with **writes on** and the **live simulator on** (`LIVE_SIM=1`). A plain demo server is
read-only, which is why the officer's Simulation switch used to say "Off on this server".

## What the data contains

| Area | Seeded |
|---|---|
| Applicants | about 280 scored by the served model over the last 13 weeks, plus the 12 story cases (Asha's `DEMO-DASH`, `DEMO-APPROVE`, `DEMO-DECLINE` ...) |
| Simulator history | 60 decisions tagged `simulation`; more appear live when you flip the switch |
| Officer work | about 37 overrides with written reasons, notes, 3 escalations, access records and 2 rescores; the newest refers stay in the queue |
| Applicant actions | Asha's consent, a human-review request, a teach-back check in Hindi and a data-source sync |
| Enterprises | 12 businesses in 11 states, each with a year of books (about 920 transactions), invoices (paid, part-paid and overdue), payables, debts, assets and loans with repayments |
| Assessments | 2–3 per business, improving over time, plus stress simulations, improvement plans with progress and passport share links |
| Review workflows | 9 loan reviews at every stage: just submitted, intake done, documents with a peer review, compliance done, signed off by the supervisor. Asha's own review waits for the supervisor's sign-off |
| Governance | policy v2026.2, consents, 5 grievances (open, under review, resolved), 2 cohorts with a shared review note, a saved workflow template, a new staff account |
| Map | every business pinned, with field visits scheduled and one completed |
| Model lab | an optimisation run (the cheapest change that reaches approval) and a plan made from it |

## The walk-through

Sign in from the landing page: **Try the demo** for Asha (applicant), Rohan (officer) and Dr. Meera (researcher),
and the staff tiles for Admin (AD-100), Supervisor (SP-101) and Compliance (CM-102).

### 1. The landing page (no sign-in)
- **Hero, "Fair credit, explained in your language":** the project in one line. Switch the language in the top bar; there are 7 languages.
- **Our impact counters:** live numbers from `/api/public/landing`, such as decisions, claims verified and ledger status. None are typed in by hand.
- **The gauge and "people like you" map:** why CreditSetu shows a *range*, not one number, and how similar past cases inform it.

### 2. Applicant: Asha Verma
| Screen | Show | What it proves |
|---|---|---|
| Home | "Namaste, Asha Verma", the range gauge (*a range, not a promise*), the status stepper, data sources with **Sync**, Read aloud | Plain-language result, voice access, and data the applicant controls |
| My result | the waterfall "how your score was calculated", the reasons, **Request human review** | Explainability (TreeSHAP) and a human in the loop |
| Improve | the gap to the approval line, a goal ladder, sliders that move the estimate (what-if) | Recourse: what would help, worded as an estimate and never a promise |
| Consent | switches, data sources, and "who looked at my application" | Consent and access are written to a tamper-evident ledger |
| Credit Passport | QR code, share link, PDF | A portable, verifiable summary |
| Tracking | stages plus the full history | The status is transparent |
| Help | FAQ, glossary and the review request | Grievance and review rights |

### 3. Officer: Rohan Iyer
| Screen | Show | What it proves |
|---|---|---|
| Overview | KPIs (pending refers, ageing, approval rate, decisions written), the decision mix, the queue preview, the **Ledger verified** tile, and the **Simulation** switch. Turn it on and watch decisions stream in live | Live operations on real scoring, with an audit trail |
| Queue | refer-first queue; open a case, read the reasons, **override with a reason**, note or escalate | Human oversight; every override is logged with its reason |
| Lending → Command centre | cash balance, monthly cash movement, upcoming obligations | Cash-flow-based assessment for businesses without credit history |
| Lending → Registry | accounts, transactions, invoices, payables, debts, assets, files | The enterprise's books |
| Lending → Workflow | Asha's review graph: four stages done and the supervisor's sign-off pending; the task table, stage board, peer review and activity | A multi-role assessment workflow with dependencies and evidence |
| Lending → Assessment | score a case from manual values or a held-out sample | The scoring path, with an explanation saved for every decision |
| Analyse → Cohorts, Planning, Portfolio, Compare, Field map | cohort comparisons, improvement plans, the portfolio, side-by-side cases, map pins and visits | Portfolio-level insight and field verification |
| Governance | the audit trail, grievances (open, under review, resolved), the memo | Accountability and redress |
| Regulatory and news | regulatory search over the RBI corpus, the newsroom with watchlists | Regulatory awareness |

### 4. Supervisor, Compliance and Admin
- **Supervisor:** completes the decision task and assigns work. Open a review that is "in review" and sign it off.
- **Compliance:** answers peer reviews, completes compliance tasks and resolves grievances.
- **Admin:** policies (v2026.1 → v2026.2), staff accounts, the record tables with reasoned edits, cohorts.

### 5. Researcher: Dr. Meera Nair
| Screen | Show | What it proves |
|---|---|---|
| Model | AUC with its 95% interval, Brier skill, ECE, calibration slope, **34/34 claims verified**, the reliability diagram | The model's numbers come from the full experiment run, with intervals |
| Fairness | four synthetic "worlds" with known answers, audit gaps across rural/urban proxies, mitigation trade-offs | Fairness testing without protected attributes such as caste or gender |
| Claims | each research claim with its source and check | Every number in the product traces back to a result file |
| Model lab | experiments and the counterfactual landscape | How the model and its recourse behave |

## Honest limits to say out loud
- All data is synthetic, and the model is trained on synthetic data. It is a research prototype, not a lending product.
- Thresholds are illustrative; no cost model exists.
- Translations are pending review by native speakers.
- The badges read "Aligned with RBI FREE-AI principles (research prototype)". This is not a claim of compliance.
