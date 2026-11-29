# CreditSetu: Complete Project Explanation

This document explains the whole CreditSetu project: the problem, the ideas behind each component, how every module works internally, every number the experiments produced, why each design decision was made, what the project does **not** show, and how to run, demo and defend it.

It is meant to be read by the team before reviews and the viva. A reader who only knows basic Python and basic ML (train/test split, classifier, accuracy) should be able to follow it end to end. Concepts are explained the first time they appear; a [glossary](#20-glossary) is at the end.

---

## Contents

1. [The problem and the objective](#1-the-problem-and-the-objective)
2. [CreditSetu in one page](#2-creditsetu-in-one-page)
3. [Architecture: live path and offline path](#3-architecture-live-path-and-offline-path)
4. [Project history: Phase 1, the verification review, and v2](#4-project-history-phase-1-the-verification-review-and-v2)
5. [Repository map: every file and what it does](#5-repository-map-every-file-and-what-it-does)
6. [Module 1: the synthetic data generator](#6-module-1-the-synthetic-data-generator)
7. [Module 2: leakage-controlled splitting](#7-module-2-leakage-controlled-splitting)
8. [Module 3: evaluation metrics and uncertainty](#8-module-3-evaluation-metrics-and-uncertainty)
9. [Module 4: the risk model](#9-module-4-the-risk-model)
10. [Module 5: calibration](#10-module-5-calibration)
11. [Module 6: the decision policy](#11-module-6-the-decision-policy)
12. [Module 7: explainability (SHAP and stability)](#12-module-7-explainability-shap-and-stability)
13. [Module 8: constrained recourse](#13-module-8-constrained-recourse)
14. [Module 9: the fairness and proxy-bias audit](#14-module-9-the-fairness-and-proxy-bias-audit)
15. [Module 10: orchestration (pipeline, training, experiments, figures, report, CLI)](#15-module-10-orchestration)
16. [Module 11: database, API and dashboard](#16-module-11-database-api-and-dashboard)
17. [Experiments and results, strand by strand](#17-experiments-and-results-strand-by-strand)
18. [Design decisions, deviations, and what we chose not to do](#18-design-decisions-deviations-and-what-we-chose-not-to-do)
19. [Testing, packaging and reproducibility](#19-testing-packaging-and-reproducibility)
20. [Glossary](#20-glossary)
21. [Limitations and open items](#21-limitations-and-open-items)
22. [How to run, demo and present it](#22-how-to-run-demo-and-present-it)
23. [Viva question bank with answers](#23-viva-question-bank-with-answers)
24. [References](#24-references)

---

## 1. The problem and the objective

### 1.1 The real-world problem

India has roughly 63 million MSMEs and informal traders. Commonly cited estimates put 27–29 million of them outside formal credit, many with **no bureau-visible credit history** (no ITR filings, no audited statements, nothing a bureau score such as CIBIL can read). Informal lenders fill that gap at very high interest rates. Viable small businesses stay small, not because they lack demand or discipline, but because they lack a paper trail.

This maps to **SDG Target 9.3**: increase access of small-scale enterprises to affordable financial services and credit.

Two recent developments make the problem timely:

- **RBI FREE-AI Committee report (13 August 2025):** the Reserve Bank's framework for responsible AI in finance names *Fairness and Equity* and *Understanding by Design* as core principles.
- **Account Aggregator (AA) framework and the Unified Lending Interface (ULI):** consent-based data-sharing rails that a system like this could eventually plug into.

### 1.2 Why "just train a classifier" is not enough

A typical student credit-scoring project engineers features, trains a classifier, reports accuracy and adds a SHAP plot. A lending decision needs more than that:

1. **The probability must be trustworthy.** If the model says "80% likely to repay", about 80% of such applicants must actually repay. Otherwise the number is decorative. This property is called **calibration**.
2. **The decision must be explained.** Lenders and applicants need to know *why*.
3. **A rejected applicant needs a way forward.** Saying which features mattered is not enough; the applicant needs to know what realistic change would flip the outcome. This is called **recourse**.
4. **Hidden bias must be checked.** Alternative data (recharge patterns, digital activity) can silently reintroduce discrimination even when no protected attribute is used. This is **proxy discrimination**.

### 1.3 The objective (as locked in Phase 1)

> Design and evaluate a prototype alternative credit-scoring system that estimates the repayment probability of micro and informal businesses with no formal credit history. Each decision comes with a plain-language explanation, a realistic path to approval if rejected, and a fairness check, presented through a dashboard for loan officers and applicants.

Specific objectives:

- Build a documented synthetic behavioural dataset with real temporal order (application < prediction < outcome).
- Train XGBoost with time-aware isotonic calibration; report AUC, KS, ECE, Brier and calibration slope.
- Add SHAP attribution and constrained recourse; measure top-k stability, recourse validity and coverage.
- Run an offline fairness stress test and deliver an officer/applicant dashboard.

### 1.4 The research questions

| RQ | Question |
|---|---|
| RQ1 | Does calibration improve probability quality without materially changing ranking performance? |
| RQ2 | How sensitive are predictive and calibration performance to the assumed strength of the behavioural signal? |
| RQ3 | Can constrained recourse generate valid feature-space counterfactuals under explicit actionability constraints? |
| RQ4 | How do recourse coverage and cost vary across synthetic proxy-defined groups? |
| RQ5 | Can the fairness stress test distinguish deliberately introduced disparity from benign proxy correlation? |

### 1.5 The claimed contribution

The novelty is **integration and evaluation**, not a new algorithm and not the model. Each component (calibration, SHAP, constrained recourse, recourse fairness, group calibration, threshold post-processing) exists in the literature; CreditSetu combines them in one leakage-controlled pipeline, evaluates them together with uncertainty, and machine-checks every published claim, for an under-served setting (thin-file micro-businesses in India).

The precise contribution statement, with the prior work it builds on, is in `docs/related_work_and_positioning.md`. That document also corrects an earlier wording: fairness of recourse across groups **has** been studied (Ustun et al. 2019; Gupta et al. 2019; Sharma et al. 2020; von Kügelgen et al. 2022), so CreditSetu does not claim to have introduced it. Its strongest specific results are:

1. **Recourse burden under measurement bias** (Section 17.5): an equally creditworthy group whose activity is under-recorded still receives less recourse.
2. **An audit validated against a known-answer oracle**, with a power curve (Section 17.6).
3. **Mitigation trade-offs made concrete**, replicated on real data (Sections 17.9–17.10).

### 1.6 Why synthetic data

No public dataset combines India, an informal/MSME population, pre-application behavioural data and a verifiable repayment outcome. Five real candidates were evaluated and rejected (see `docs/CreditSetu_Data_Source_Decision.pdf`):

| Dataset | Why rejected |
|---|---|
| L&T vehicle-loan default | Wrong target (first-EMI default), no behavioural data |
| Home Credit Default Risk | Not confirmed Indian; bureau/POS data, not alternative data; unresolved reuse rights |
| Kiva Loans | No pre-application behavioural data |
| West Bengal / VFS MFI RCT | Treatment variable is loan-contract design, 2006–2010, covariates unverified |
| India Financial Diaries | No loan/default label; only 86 households |

So the generator is the sole data source. Its ranges are grounded in published findings (India Financial Diaries, *Portfolios of the Poor*), and every parameter is a stated, documented assumption.

---

## 2. CreditSetu in one page

An applicant's behavioural profile goes in. Out come:

| Output | Example | Produced by |
|---|---|---|
| Calibrated probability of repayment | P(repay) = 72.8% | `src/model.py` + `src/calibrate.py` |
| Decision | REJECT (approve needs ≥ 75.66%) | `src/decision.py` |
| Explanation | "Recharge irregularity −0.169 log-odds, digital engagement −0.083, …" | `src/explain.py` |
| Explanation stability | 0.93 (top-3 features barely change under ±5% noise) | `src/explain.py` |
| Recourse | "Recharge more regularly: CV 0.82 → 0.70; route more sales through digital payments: 30 → 35/month" | `src/recourse_engine.py` |
| Audit record | Saved with model version and thresholds; never edited | `src/db/` |

Separately, an **offline** audit checks the whole model for bias across synthetic groups, and the **experiment suite** measures everything with confidence intervals.

**Tech stack:** Python 3.11+ (NumPy, pandas, scikit-learn, XGBoost, Fairlearn, Matplotlib), FastAPI + SQLAlchemy (SQLite locally, PostgreSQL in Docker), React + TypeScript + Recharts (Vite), pytest, Docker, GitHub Actions.

---

## 3. Architecture: live path and offline path

```mermaid
flowchart LR
  subgraph live["Live path (per applicant)"]
    A[Applicant features] --> M[Monotone XGBoost]
    M --> C[Centered isotonic calibrator<br/>time-aware cross-fit + embargo]
    C --> P{Decision policy<br/>approve / refer / reject}
    M --> S[Exact TreeSHAP<br/>+ top-k stability]
    P --> R[Constrained recourse<br/>≤3 features, improving only]
    P & S & R --> API[FastAPI] --> DB[(Append-only audit log<br/>PostgreSQL / SQLite)]
    API --> UI[React dashboard<br/>officer + applicant]
  end
  subgraph offline["Offline (batch)"]
    G[Synthetic generator<br/>drift + 4 oracle scenarios] --> E[Experiments A–E<br/>CIs over seeds / block bootstrap]
    E --> F[Fairness audit · recourse by group]
    E --> REP[results.json → figures → summary]
  end
```

Two points about this architecture come up in every review:

1. **The decision policy is its own stage.** A calibrated probability is not a decision. Something must choose thresholds and turn 0.82 into Approve/Refer/Reject. SHAP explains that decision and recourse responds to it. Keeping "how good is the probability" separate from "what did we decide" is deliberate (deep-dive Section 10.4).
2. **The fairness audit is not in the live path.** It runs offline over a held-out population, never per applicant. Auditing fairness means comparing groups, which only makes sense over a population, not for one person.

---

## 4. Project history: Phase 1, the verification review, and v2

### 4.1 What Phase 1 delivered

Phase 1 (5th semester, part 1) produced the proposal, the literature review, the locked methodology and a first codebase:

- `synthetic_generator.py`: a solid generator with target definition, censoring, signal strengths, regime B and negative controls.
- `train_baseline.py`: chronological split and Experiment A.
- `calibrate.py`: `CalibratedClassifierCV(cv=5)` isotonic and Platt.
- `explain.py`: SHAP via XGBoost and a stability check.
- `recourse_cost.py`: the recourse cost function and validity rules.
- Stubs: `recourse_engine.py` (random search on a toy model), `fairness_audit.py` (two metrics on a hand-typed table), `api/routes/predict.py` (**returned a hardcoded 0.82 / Approve**), and `db/models.py`.

### 4.2 The verification review (findings F1–F16)

An internal review re-ran the code (`docs/CreditSetu_Code_Verification_Findings.pdf`, script archived at `docs/review/verify_pipeline_v1.py`). It found that the code *ran*, but much of what the results *claimed* did not hold:

| ID | Finding |
|---|---|
| F1 | README said XGBoost "proven" best; over 20 seeds LR 0.606 > RF 0.596 > XGB 0.581 (ceiling 0.608) |
| F2 | Two pure-noise features took 18–19% of XGBoost importance |
| F3 | Thresholds 0.65 / 0.45 approved 96–99% of applicants |
| F4 / F6 | Calibration folds were ordinary k-fold (not time-aware); 35% of training labels unobservable at prediction time; the leakage assertion could never fail |
| F7 | Mixed flat and package imports; not importable as a package |
| F8 | Missing/unpinned dependencies |
| F9 | Research summary claimed "proven" generalisation without running the test |
| F10 | "ECE < 1%" was uninformative: a constant predictor scored 0.008 |
| F11 | The generator was stationary, so the chronological split tested nothing |
| F12 | SHAP explained one of five fold models, not the scoring model (up to 25-point disagreement) |
| F13 | Top-k stability used exact set match instead of the locked overlap metric |
| F15 | Database: re-scoring failed (unique constraint), thresholds not stored, any decision text accepted |
| F16 | ECE dropped p = 1.0; docstring/code mismatch; recourse could "improve" by worsening a feature |

### 4.3 What v2 is

v2 is a rebuild that fixes every finding, completes Phases 6–9 (recourse search, fairness audit, API + dashboard, final experiments), and keeps the locked target, population, feature set and recourse weights unchanged. Git history:

```
95be7f8  Baseline: CreditSetu Phase 1 code and documents as received
2c6cf01  Add .gitattributes so binaries are never line-ending converted
cbdc48c  ML core v2: drift and fairness scenarios, embargoed splits, monotone XGBoost,
         centered isotonic, sparse recourse, oracle audit
8fce760  Served pipeline, experiment protocol, real API, append-only audit DB, and test suite
c48fa5a  Dashboard, report figures, generated summary, packaging, and README
```

The baseline commit means the original Phase 1 code can always be compared with v2 (`git diff 95be7f8`).

---

## 5. Repository map: every file and what it does

```
CreditSetu-proj/
├── README.md                    Front page: status, quick start, headline results, change log
├── proj_explanation.md          This document
├── requirements.txt             Pinned runtime dependencies (exact tested versions)
├── requirements-dev.txt         + pytest, httpx
├── requirements-postgres.txt    + psycopg2-binary (used by Docker)
├── .env.example                 Every configurable setting, documented
├── pytest.ini                   Test discovery + warning filters
├── Dockerfile                   Build dashboard → install Python deps → train model → serve
├── docker-compose.yml           PostgreSQL 16 + app
├── .github/workflows/ci.yml     CI: pytest + pipeline smoke run + frontend build
├── .gitattributes / .gitignore  Binary-safe line endings; ignore models/, outputs/, node_modules/
├── data/synthetic_applicants_sample.csv   10,000-row v1 sample (kept for reference)
├── docs/                        Proposal, deep-dive, data-source & model-selection records,
│   │                            mentor explainer, verification findings, Phase 1 deck (PDFs)
│   └── review/verify_pipeline_v1.py       The v1 review script (historical; targets v1 APIs)
├── research_plots/              11 report figures + research_summary.md (all generated)
├── src/
│   ├── config.py                Paths, DB URL, generator preset, policy quantiles, API settings
│   ├── synthetic_generator.py   Module 1: data generator (v2)
│   ├── splits.py                Module 2: chronological split + embargo + expanding folds
│   ├── metrics.py               Module 3: metrics, calibration slope/intercept, block bootstrap
│   ├── model.py                 Module 4: CreditModel, tuning, ModelBundle, versioning
│   ├── calibrate.py             Module 5: centered isotonic, Platt, identity calibrators
│   ├── decision.py              Module 6: thresholds, decisions, threshold sensitivity
│   ├── explain.py               Module 7: TreeSHAP, reasons, top-k stability, negative controls
│   ├── recourse_cost.py         Module 8a: cost function + validity rules
│   ├── recourse_engine.py       Module 8b: sparse grid search + recourse metrics
│   ├── fairness_audit.py        Module 9: DP/EOD/CAL, flag rule, oracle runner
│   ├── pipeline.py              The one generate → split → fit → decide path
│   ├── train.py                 Builds the served bundle + model card
│   ├── experiments.py           Strands A–E, split check, cross-regime → results.json
│   ├── generate_research_plots.py   Figures from results.json + bundle
│   ├── report.py                research_summary.md from results.json
│   ├── cli.py                   `python -m src.cli reproduce|train|experiments|plots|report|serve|…`
│   ├── api/
│   │   ├── main.py              FastAPI app, CORS, health, serves frontend/dist
│   │   ├── schemas.py           Pydantic request/response models (bounds from FEATURE_META)
│   │   ├── service.py           ScoringService: score, what-if, persistence, model card
│   │   └── routes/score.py, routes/research.py
│   └── db/
│       ├── models.py            Applicant + append-only ScoreLog
│       └── session.py           Engine, session factory, init_db, get_db
├── tests/                       pytest suite, counts in TESTS.md (generator, pipeline, recourse+audit, API, validation extensions)
├── frontend/                    React dashboard (see Section 16.3)
├── models/   (gitignored)       creditsetu_model.joblib (served bundle)
└── outputs/  (gitignored)       results.json, results_quick.json, model_card.json, logs
```

---

## 6. Module 1: the synthetic data generator

File: `src/synthetic_generator.py`. Main function: `generate_synthetic_applicants(n, regime, signal_strength, seed, base_default_rate, cutoff, temporal_drift, seasonality, covariate_drift, window_days, disparity_scenario, disparity_strength)`.

### 6.1 Target definition (locked)

- **Y = 1 ("good")**: the borrower's worst delinquency stays below **90 days past due (DPD)** at every observation point within **180 days** after disbursal.
- **Y = 0 ("default")**: otherwise.
- **Base default rate: 22%** (so ~78% repay). This is a stated assumption for an informal/thin-file microloan population, not a discovered fact.
- **Censoring:** if an application's 180-day outcome would fall after the data cutoff, its label is unknown. Such rows are flagged `censored=True`, get `Y = NaN`, and are **dropped, never imputed**. With the default cutoff (end of window + 180 + 14 days) nothing is censored; passing an earlier `cutoff` simulates a live, partially matured snapshot.

### 6.2 Population (locked)

Micro and informal businesses with limited or absent formal credit history, requesting small working-capital loans of ₹5,000–₹1,50,000.

### 6.3 The features

Every feature lives on a documented range. `FEATURE_META` stores range, recourse weight and realism cap; `MONOTONE_DIRECTION` stores whether higher is better (+1) or worse (−1). These tables are imported by the model, recourse engine, API and dashboard, so they can never drift apart.

| Feature | Meaning | Range | Generator coefficient | Direction | Recourse weight | Cap |
|---|---|---|---|---|---|---|
| `recharge_interval_cv` | Coefficient of variation of days between mobile recharges (lower = more regular) | 0.05–1.20 | 1.4 on (1 − normalised) | −1 | 2.0 | 25% |
| `transaction_frequency` | Digital transactions per month | 2–60 | 0.9 | +1 | 1.0 | 30% |
| `transaction_amount_stability` | CV of transaction amounts (lower = more consistent) | 0.05–1.50 | 0.7 on (1 − normalised) | −1 | 2.0 | 25% |
| `inventory_turnover_sim` | Simulated inventory turns per year | 1–12 | 0.6 | +1 | 2.5 | 20% |
| `digital_engagement_score` | Use of digital financial services, 0–1 | 0–1 | 0.5 | +1 | 2.0 | 25% |
| `loan_amount_requested` | Requested amount, INR | 5,000–1,50,000 | −0.3 | −1 | 1.0 | 40% |
| `business_vintage_months` | Business age in months (conventional feature) | 1–240 | 0.4 (not scaled by signal strength) | +1 | immutable | 0 |
| `age` | Applicant age (context only, **not a model input**) | 18–70 | none | n/a | immutable | 0 |
| `noise_feature_1` | Negative control: N(0,1) clipped to [−3, 3] | −3–3 | none | n/a | never in recourse | 0 |
| `noise_feature_2` | Negative control: U(0,1) | 0–1 | none | n/a | never in recourse | 0 |
| `region_proxy` | Synthetic group for the fairness audit only (`rural_proxy` 55%, `urban_proxy` 45%) | category | none (except fairness scenarios) | n/a | never a feature | n/a |

Why the wide ranges: the India Financial Diaries (BFA Global, 86 households, Varanasi) and *Portfolios of the Poor* document that low-income informal households make many small, frequent transactions with irregular timing. That justifies `transaction_frequency` 2–60/month and recharge CV up to 1.20 rather than salaried regularity. The honesty boundary is documented: this is grounded in published findings *about* the diaries, not recomputed from their raw microdata.

Feature lists exported by the module:

- `MODEL_FEATURES` (7): the six behavioural features + `business_vintage_months`. **This is what the served model uses.**
- `CONTROL_FEATURES` (2): the noise columns.
- `EXPERIMENT_FEATURES` = MODEL + CONTROL (used only in Experiment E).
- `ACTIONABLE_FEATURES` (6): model features with a recourse weight.

v1 put the noise columns inside `MODEL_FEATURES`, which meant pure noise was being served in production and the API schema disagreed with the model. v2 separates them.

### 6.4 How one row is generated (step by step)

1. **Timing.** `application_date` = window start (1 Jan 2024) + uniform offset in [0, `window_days`). `outcome_date` = application + 180 days. `censored` = outcome after cutoff.
2. **Demographics.** `age` and `business_vintage_months` uniform on their ranges. `region_proxy` drawn 55/45.
3. **Behavioural features.** For each feature, a latent value u in [0, 1]:
   - `u = clip(Uniform(0,1) + vintage_dependency × (vintage_norm − 0.5), 0, 1)`. Older businesses are mildly more regular and active. Dependencies: recharge −0.15, transactions +0.20, amount variability −0.10, inventory +0.15, digital +0.10, loan +0.05.
   - (v2) Covariate drift and group shifts are applied to u (Sections 6.6, 6.7).
   - The feature value = `min + clip(u + regime_shift, 0, 1) × (max − min)`.
4. **Negative controls**, independent of everything.
5. **Latent repayment logit**, always computed from the **true** behaviour:

   ```
   logit = scale × [ 1.4·(1 − rcv) + 0.9·tf + 0.7·(1 − tas) + 0.6·inv + 0.5·dig − 0.3·loan ]
           + 0.4·vintage                                  (conventional, NOT scaled)
           − temporal_drift · t_years                     (v2, Section 6.6)
           + seasonality · cos(2π·(day_of_year − 320) / 365.25)   (v2)
   ```
   where each feature is normalised to [0, 1] on its range, and `scale` is 0.3 / 0.6 / 1.0 for weak / medium / strong signal.
6. **Intercept.** The logit is centred, then `_solve_intercept_for_base_rate` binary-searches the intercept so that mean P(repay) = 1 − 0.22. This keeps the base rate a directly settable parameter rather than an accident of the coefficients.
7. **Outcome.** `p_repay_true = sigmoid(logit + intercept)`; `Y ~ Bernoulli(p_repay_true)`.

`p_repay_true` is kept in the output **only** for validation. It defines the **ceiling**: no model can rank better than the true probabilities. It is never a feature.

Every generated DataFrame records its settings in `df.attrs["generation_params"]`, so a dataset documents itself.

### 6.5 Signal strength and regime B (Phase 1, unchanged)

- **Signal strength** (weak 0.3 / medium 0.6 / strong 1.0) scales only the alternative-data coefficients. Running the pipeline at all three settings is the RQ2 sensitivity experiment. **Medium is the locked primary setting.**
- **Regime B** shifts each behavioural feature's latent baseline by a documented fraction of its range (recharge +0.28, transactions −0.30, amount variability +0.25, inventory −0.28, digital −0.35, loan +0.15), simulating a different population without changing the relationship. Train on A, test on B is the cross-generator test. (v1's docstring said 10–15%; the code used 25–35% because 8–15% gave a gap too small to test anything. v2 corrected the docstring.)

### 6.6 v2 addition: real temporal structure (fixes F11)

v1 was stationary: the relationship and base rate were identical across the whole window. A chronological split therefore behaved exactly like a random split, and "time-based split" was only a label. v2 adds three mechanisms, all **off by default** (so `generate_synthetic_applicants` with default arguments reproduces v1 byte-for-byte; this was verified against the baseline commit's generator with `pandas.testing.assert_frame_equal` during development, but is not part of the automated test suite):

| Parameter | Meaning | Pipeline value |
|---|---|---|
| `temporal_drift` | Log-odds **per year** by which repayment worsens (macro-stress assumption) | 0.125 |
| `seasonality` | Amplitude of an annual cycle in repayment log-odds, peaking around day 320 (mid-November, festive/post-harvest quarter) | 0.15 |
| `covariate_drift` | Fraction of range per year by which digital engagement and transaction frequency rise (digital adoption) | 0.075 |
| `window_days` | Length of the application window | 1460 (48 months) |

`t_years` is measured from the window midpoint, so drift doesn't shift the overall base rate.

**Why the window is 48 months in the pipeline.** With a 180-day outcome horizon, every leakage-safe step costs a 180-day embargo: once for the outer train/test split and again inside calibration. On a 24-month window the model was left with roughly one month of observable labels and collapsed to a constant (AUC 0.50 in a development run). 48 months leaves enough honest history. The v1 default of 730 days remains for reproducing Phase 1.

### 6.7 v2 addition: fairness oracle scenarios

For the fairness audit to be *tested*, the right answer must be known in advance (deep-dive Section 10.5). `disparity_scenario` builds four worlds, with protected group = `rural_proxy` and strength s = 0.40:

| Scenario | Construction | Ground truth | Expected audit verdict |
|---|---|---|---|
| 1 (or None) | Region independent of everything (v1 behaviour) | No disparity | `none` |
| 2 | Rural applicants transact more (+s) but recharge less regularly (+0.257 latent, sized so 0.9·s = 1.4·0.257): **compensating** | True repayment equal across groups | `none` |
| 3 | Rural applicants genuinely transact less and use digital services less (−s each), and repay less because of it | Real, outcome-consistent disparity | `disparity` |
| 4 | Rural behaviour identical, but their **recorded** transaction frequency and digital engagement read lower (−s), e.g. cash and shared phones under-recorded. Outcomes come from the **true** values | Measurement bias: the model will under-score rural applicants | `indirect` |

The group shift transform is `u → u·(1 − s) + s` (up) or `u → u·(1 − |s|)` (down). It moves the mean by s/2 **without** piling values up at the bounds, which a plain `clip(u + s)` would do.

A check run during development (n = 40,000, seed 1) confirmed the construction:

| Scenario | Rural true repay | Urban true repay | Rural transactions/mo | Rural digital |
|---|---|---|---|---|
| 1 | 0.780 | 0.780 | 30.8 | 0.50 |
| 2 | 0.781 | 0.779 | 42.5 | 0.50 |
| 3 | 0.768 | 0.795 | 19.3 | 0.30 |
| 4 | 0.780 | 0.780 | 19.3 (recorded) | 0.30 (recorded) |

### 6.8 `validate_generator()` (Phase 1 checks, still runnable)

`python -m src.cli validate-generator` runs four checks with plain logistic regression:

1. Censoring: default cutoff ≈ 0%, early cutoff > 0%.
2. Signal-strength sensitivity: AUC rises from weak to strong.
3. Negative controls: noise features rank last by |coefficient| (current run: positions 7 and 8 of 9).
4. Cross-generator test: train A, test A vs B (current run: 0.606 vs 0.592, gap 0.014).

---

## 7. Module 2: leakage-controlled splitting

File: `src/splits.py`.

### 7.1 What leakage is and why it matters here

**Look-ahead leakage** means training on information that would not exist at prediction time. In credit, a label (did they repay?) only exists **180 days after** the application. If a training row's outcome date is after the moment we are pretending to predict, the model has learned from the future, and its test score is optimistic.

### 7.2 `temporal_train_test_split(df, test_size=0.3, embargo=True)`

1. Drop censored rows.
2. Sort by `application_date` (stable merge sort).
3. The first 70% is train, the last 30% is test.
4. **Embargo (purge):** drop every training row whose `outcome_date` is after the first test application. In real life that label would not exist yet.
5. `assert_no_label_leakage` checks that no training application is after the test start and that **no training outcome is after the test start**. This second check is the one that can actually fail (v1 only checked the order it had just created, so it could never fail; F6). A test (`test_leakage_assertion_can_actually_fail`) proves it fails when the embargo is turned off.

With the served settings (n = 20,000): test = 6,000 rows (11 Oct 2026 → 30 Dec 2027); training = 11,565 rows after purging ~2,435 rows whose labels would not yet be known.

### 7.3 `random_train_test_split`

A shuffled split, used **only** as the comparison arm of the F11 check (does the chronological split behave differently now?).

### 7.4 `expanding_window_folds(train_df, n_blocks=5)`

For time-aware cross-fitting inside the training data. The time-sorted training set is cut into 5 contiguous blocks. For block k = 1..4, the model is fit on blocks 0..k−1 **minus** any row whose outcome is after block k starts (the same embargo rule), and predicts block k. Block 0 has no past and is skipped, as is any fold with fewer than 50 fit rows. This yields **out-of-fold (OOF)** predictions made only from the past.

---

## 8. Module 3: evaluation metrics and uncertainty

File: `src/metrics.py`. Two families are kept separate: **ranking** (does the model order applicants correctly?) and **probability quality** (are the numbers right?).

### 8.1 Ranking metrics

- **AUC-ROC:** the probability that a randomly chosen good borrower gets a higher score than a randomly chosen defaulter. 0.5 = random, 1.0 = perfect.
- **KS statistic:** the maximum gap between the score distributions of good and bad borrowers (two-sample Kolmogorov–Smirnov). Common in Indian and global credit practice.

### 8.2 Probability-quality metrics

- **Brier score:** mean of (p − y)². Lower is better.
- **Brier skill score (BSS):** `1 − Brier(model) / Brier(always predicting the training base rate)`. 0 = no better than a constant guess; this is what exposes a model that looks calibrated but carries no information. v1 reported only ECE, and a no-information constant predictor matched it (F10).
- **ECE (expected calibration error):** split predictions into 10 equal-width bins; ECE = Σ (bin size / n) × |mean predicted − observed rate|. v1 dropped predictions equal to 1.0; v2 closes the last bin on the right (F16; tested).
- **Calibration slope:** fit `logit P(Y=1) = a + b·logit(p)`. b = 1 is ideal; b < 1 means predictions are too extreme, b > 1 too timid.
- **Calibration-in-the-large (intercept):** fit `logit P(Y=1) = a + logit(p)` with the slope fixed at 1. a = 0 is ideal. **a < 0 means the model over-predicts repayment** on average; a > 0 means it under-predicts.

Slope and intercept are fit with a small unpenalised Newton–Raphson logistic regression written in the module (`_logistic_fit`), so no extra dependency is needed. A test checks that both are recovered (≈1 and ≈0) on perfectly calibrated data.

### 8.3 Uncertainty

Every headline number has an uncertainty estimate (deep-dive Section 8):

- **Across seeds:** mean ± standard deviation over independent generator seeds (`mean_sd`).
- **Moving-block bootstrap** on one time-ordered test set (`block_bootstrap_ci`): resample contiguous blocks (size n/30, i.e. 200 rows for n = 6,000), 500 resamples, 95% percentile interval. Blocks preserve temporal dependence; an ordinary iid bootstrap would understate uncertainty when observations near in time are related.
- For group gaps and stability, an iid bootstrap over applicants (400 resamples) is used, because those statistics are about independent individuals.

---

## 9. Module 4: the risk model

File: `src/model.py`.

### 9.1 Why XGBoost

XGBoost builds an ensemble of shallow decision trees, each correcting the previous ones' errors (gradient boosting). The model choice rests on the **real-data literature**: on tabular credit data, gradient-boosted trees consistently match or beat neural networks and are the field's converged standard after 2020 (`docs/CreditSetu_Model_Selection_Justification.pdf`). Trees also allow **exact** SHAP values (TreeSHAP), which neural networks do not.

Honest caveat: on **our** synthetic data, logistic regression is at the ceiling because the generator is near-linear by construction (Section 17.1). We report that as found and did not change the generator to make XGBoost win.

### 9.2 Monotone constraints

`monotone_constraints` forces the model's output to move in one direction as a feature increases (e.g. more transactions can never lower the score). Directions come from `MONOTONE_DIRECTION`, which is read off the generator's coefficient signs, so they are **documented assumptions of the synthetic world**. They do two jobs:

1. **Regularisation:** the model can't fit noise wiggles in the wrong direction (noise importance fell sharply; F2).
2. **Recourse consistency:** moving a feature in its improving direction can never reduce the score, so recourse never has to ask someone to make something worse (F16).

A parametrised test checks monotonicity for each of the 7 features.

### 9.3 Hyperparameters and tuning

Fallback defaults (from the verification note): 200 trees, depth 2, learning rate 0.05, `min_child_weight` 40, subsample 0.8, column sample 0.8, L2 `reg_lambda` 5.

**Tuning** (`CreditModel.tune`): a 16-combination grid (depth {2, 3} × learning rate {0.03, 0.06} × trees {150, 300} × min child weight {20, 60}), each scored by **log loss** on the **last 20% of the training window** (with the same embargo). The test set is never used for tuning. The served model chose: 150 trees, depth 2, learning rate 0.03, min child weight 60. Tuning is used for the served model; repeated-seed experiments use the defaults for speed.

### 9.4 `CreditModel.fit`: one base model, one calibrator

This is the key fix for F12. The class holds **one** XGBoost base model and **one** calibrator. The same base model scores and is explained.

`scheme="crossfit"` (served, the locked design):

1. Use `expanding_window_folds` to get OOF raw scores from past-only fold models.
2. Fit **one** calibrator on (OOF raw score, true label).
3. Refit **one** base model on the whole training set.
4. At prediction time: calibrated P = calibrator(base raw probability).

`scheme="holdout"` (comparison arm): base model on the older 65% of the training window, embargo, calibrator on the most recent 35%.

Known caveat (standard for cross-fitting): the final base model sees more data than any fold model, so its raw scores are slightly more spread out than the OOF scores the calibrator learned from.

Inference methods: `predict_raw` (uncalibrated), `predict_proba` (calibrated), `predict_one` (single dict), `margin` (raw log-odds), `shap_values` (Section 12).

### 9.5 Versioning and the model bundle

- `fingerprint()`: SHA-1 of features, hyperparameters, monotone flag, calibration method, scheme and holdout fraction.
- `make_version()`: `cs-v2-{calibration}-{scheme}-{fingerprint}-{generator hash}`. The served model is **`cs-v2-isotonic-crossfit-bef6533e-241df2`**.
- `ModelBundle` (saved with joblib to `models/creditsetu_model.joblib`) contains the model, approve/refer thresholds, version, training timestamp, generation parameters, test metrics with CIs, the threshold-sensitivity table, reliability bins, and demo sample applicants. Everything the API needs to score **and reproduce** a decision is in one file.

---

## 10. Module 5: calibration

File: `src/calibrate.py`.

### 10.1 Why calibrate

Boosted trees rank well but often output probabilities that are systematically too extreme or too timid (Niculescu-Mizil & Caruana, 2005). A lender pricing or limiting risk needs the probability itself to be right, not just the order. Calibration is a **monotone** mapping from raw score to probability, so it improves probability quality while leaving ranking (AUC) unchanged.

### 10.2 The three calibrators

| Class | Method |
|---|---|
| `IdentityCalibrator` | No calibration (the "uncalibrated" arm) |
| `PlattCalibrator` | Logistic regression on logit(raw score): a smooth S-shaped correction with two parameters |
| `IsotonicCalibrator` | **Centered isotonic regression (CIR)**: the served method |

### 10.3 Centered isotonic regression, and why plain isotonic was replaced

**Isotonic regression** fits the best non-decreasing step function from raw score to observed repayment rate. It is flexible, but it outputs **plateaus**: whole ranges of raw scores map to the same probability.

On this weak-signal data, plain isotonic collapsed the served scores into about **40 distinct values**. Three things went wrong:

1. Applicants inside a plateau became indistinguishable (AUC dropped).
2. Quantile thresholds collapsed onto one plateau: 86% approved and the Refer band disappeared.
3. The small between-group differences the fairness audit must detect were flattened.

**CIR** (Oron & Flournoy, 2017) fits ordinary isotonic regression, then replaces each constant block with one point at the block's mean raw score and interpolates linearly between those points. The result is **strictly increasing**: it keeps the isotonic fit's calibration but preserves the base model's ranking. After the switch, the test set had 5,987 distinct scores instead of ~40 (tested: >50 unique values over a grid).

---

## 11. Module 6: the decision policy

File: `src/decision.py`.

```
APPROVE  if P(repay) ≥ approve_threshold
REFER    if P(repay) ≥ refer_threshold
REJECT   otherwise
```

### 11.1 How thresholds are set

No cost model of lending errors exists in this project (the cost of approving a defaulter vs rejecting a good payer is unknown), so **no threshold is claimed to be optimal**. Symmetric rules such as Youden's J were explicitly avoided because credit errors are not symmetric (deep-dive 10.4).

Thresholds are **illustrative quantiles**: approve the top 60% and reject the bottom 20% of the **served model's** scores on the **training applicants** (`APPROVE_QUANTILE = 0.40`, `REFER_QUANTILE = 0.20`). This is a label-free, capacity-style policy. Served values: **approve ≥ 0.7566, refer ≥ 0.7491**.

Why the served model's scores, not the OOF scores: an early version used OOF scores from the fold models, whose distribution differs from the final model's; that approved 86% on test. Both env vars `APPROVE_THRESHOLD` and `REFER_THRESHOLD` can override the quantiles for a sensitivity run.

The refer band is narrow (0.75 to 0.76) because, at medium signal, most scores sit between 0.7 and 0.9 around the 78% base rate. This is a property of the weak signal, not a bug, and it is disclosed.

On the held-out test period the mix is **71.0% approve / 16.6% refer / 12.4% reject**. Approvals are above the intended 60% because covariate drift (rising digital adoption) pushes later scores up. That is itself evidence that a policy fit on the past needs monitoring.

### 11.2 Threshold sensitivity

`threshold_sensitivity(scores, y)` evaluates 25 candidate approve thresholds (quantiles 2%–98%) and reports for each: approval rate, default rate among approved, share of good payers declined, and share of defaulters approved. The dashboard's research page has a slider over this table; `threshold_sensitivity.png` plots it. At the served threshold: 70.1% approved, 19.9% default among approved, 26.0% of good payers declined.

---

## 12. Module 7: explainability (SHAP and stability)

File: `src/explain.py`.

### 12.1 SHAP in one paragraph

SHAP (Lundberg & Lee, 2017) splits a model's output for one applicant into additive contributions, one per feature, based on Shapley values from game theory: each feature's contribution is its average marginal effect over all orderings of features. Contributions plus a base value sum exactly to the model's output. **TreeSHAP** computes these exactly and quickly for tree ensembles.

### 12.2 How CreditSetu computes it

`model.shap_values(X)` calls XGBoost's built-in `pred_contribs=True`, which is exact TreeSHAP for the **served base model**. The `shap` Python package is not required. A test checks that contributions + base value equal the served model's margin to 1e-4, which is the direct proof that F12 is fixed.

**Units:** contributions are in **log-odds of the raw margin, before calibration**. Calibration is monotone, so signs and rankings carry over to P(repay), but magnitudes are not probability points. The API returns `units` with every explanation and the dashboard prints it under every chart.

### 12.3 `explain(model, applicant)`

Returns, ordered by |SHAP|, for each feature: name, label, unit, value, SHAP value, share of total absolute impact, effect (`raises` / `lowers`), and a **plain-language reason** (e.g. "Your mobile recharges are irregular" / "Your mobile recharges happen at regular intervals"). Also returns the base value, margin and raw probability.

### 12.4 Top-k stability (locked definition, fixes F13)

```
Stability_k(x) = mean over perturbations x' of  |TopK(x) ∩ TopK(x')| / k
```

- TopK = the k features with the largest |SHAP|.
- Perturbations: each **actionable** feature (not noise columns, not immutables) moves by Uniform(−r, +r) × its documented range, clipped to bounds.
- Defaults: k = 3, 50 perturbations, r = 5%, fixed seed. The API uses 30 perturbations to stay fast.
- Vectorised: all perturbations of all applicants go through the booster in one call.

v1 used exact set match (stability ≈ 0.33), perturbed the noise columns, was unseeded, and its docstring said it would "mathematically prove" robustness. "How small is small" is always reported alongside the value.

### 12.5 Negative-control report (Experiment E)

For a model trained **with** the two noise columns:

- **Permutation importance:** shuffle one feature on held-out data (10 repeats), measure the AUC drop. Used instead of XGBoost "gain" importance, which rewards overfitting (F2).
- Noise share of total positive importance.
- How often a noise column enters an applicant's top-3 SHAP set, compared with the chance rate if features were exchangeable: `1 − (7/9)(6/8)(5/7) = 58.3%` for 9 features, 2 controls, k = 3.

---

## 13. Module 8: constrained recourse

Files: `src/recourse_cost.py` (rules and cost) and `src/recourse_engine.py` (search and metrics).

### 13.1 What recourse is

Recourse (Ustun, Spangher & Liu, 2019; Wachter et al., 2017) answers: *what is the smallest realistic change to this applicant's controllable features that would flip a rejection into an approval?* It must respect immutable features, realistic bounds and plausible effort.

### 13.2 The cost function (`recourse_cost`)

```
cost(x, x') = Σ over changed actionable features  w_f × |x'_f − x_f| / (max_f − min_f)
```

- Each change is **normalised by the feature's documented range**, so "+3 transactions" and "−0.08 recharge CV" are comparable.
- **Weights** encode how controllable a feature is (Section 10.3 action-mapping table):
  - 1.0: directly or partly controllable (transaction frequency, loan amount)
  - 2.0: actionable only indirectly via a behaviour change (recharge regularity, amount variability, digital engagement)
  - 2.5: least direct, depends on market conditions (inventory turnover)
- **Realism caps** limit a single change (e.g. transactions ≤ 30% of range, inventory ≤ 20%).

### 13.3 Validity rules (`is_valid_recourse`)

A candidate x' is valid only if **all** of these hold:

1. No immutable feature (`age`, `business_vintage_months`) changed.
2. No non-actionable feature (noise) changed.
3. Every value stays within its documented bounds (added in v2).
4. Every change moves in the **improving direction** (added in v2; v1 could "find" recourse by worsening a feature, F16).
5. Every change is within its cap.
6. The model's calibrated probability at x' reaches the approve threshold.

### 13.4 The search (`find_recourse`)

v1 randomly perturbed **all six** features at once (never sparse, either direction, only on a stub model). v2 is an exhaustive **sparse grid search**:

1. For each actionable feature, build 10 target values in its improving direction, evenly spaced up to its cap (or its bound, whichever is nearer).
2. Enumerate all subsets of **at most 3** features: 6 singles × 10 + 15 pairs × 100 + 20 triples × 1,000 ≈ **21,560 candidates**.
3. Score all candidates in **one** vectorised model call (~25 ms per applicant).
4. Objective = recourse cost + **0.02 per feature changed** (sparsity penalty: "change one thing a bit more" beats "change three things a bit").
5. Among candidates that reach the threshold, pick the cheapest.
6. Re-check the winner with the **independent** `is_valid_recourse`; the search never certifies its own output.

Statuses: `not_applicable` (already approved), `found`, or `infeasible` (nothing within the caps reaches the threshold; the best reachable probability with every feature at its cap is reported).

Each suggested change carries a plain-language action, e.g. "Recharge your mobile on a more regular schedule: from 0.82 to 0.70." and "Route more of your sales and purchases through digital payments: from 30/month to 35/month."

### 13.5 Recourse metrics (`recourse_metrics`)

Denominators are stated explicitly so they can't be chosen to flatter (deep-dive Section 8):

| Metric | Definition |
|---|---|
| Validity rate | valid suggestions / suggestions generated (independent re-check) |
| Coverage | non-approved applicants with valid recourse / **all** non-approved applicants |
| Feasibility rate | non-approved with valid recourse / **eligible** non-approved, where eligible = reaches the threshold when every actionable feature moves to its cap (isolates the cost of the ≤ 3-feature rule) |
| Mean / median cost | over applicants with recourse found |
| Mean features changed | over applicants with recourse found |
| Immutable violations | must be 0 |

All are reported overall and **per proxy group** (RQ4).

### 13.6 Stated limitation

This is **feature-space** recourse: it says *what* measured behaviour would need to change, not *which real-world action* produces that change. Fully causal recourse needs a structural causal model, which is rarely available even in published research (Karimi et al., 2022). This is stated in the report, in the API output and on the dashboard.

---

## 14. Module 9: the fairness and proxy-bias audit

File: `src/fairness_audit.py`. Runs **offline** over a held-out population. It **reports** disparity; it does not correct it.

### 14.1 The three gap metrics

With protected group g = `rural_proxy` and reference group r = `urban_proxy`, "approved" = decision APPROVE:

| Metric | Formula | Meaning |
|---|---|---|
| **DP** (demographic parity difference) | approval rate(g) − approval rate(r) | Are groups approved at different rates? |
| **EOD** (equal opportunity difference) | approval rate among eventual good payers (Y=1) in g − same in r | Are equally good borrowers treated differently? (Hardt et al., 2016) |
| **CAL** (group calibration gap) | mean(Y − p) in g − mean(Y − p) in r | > 0 means g repays **more** than the model predicts, i.e. g is being **under-scored** |

CAL is CreditSetu's addition. It separates the two kinds of disparity the oracle contains. In scenario 3 the model is right about both groups (disparity follows real outcomes). In scenario 4 the model is wrong about the rural group (measurement bias).

By-group approval rates and true positive rates are computed with Fairlearn's `MetricFrame`. Each gap gets a 95% bootstrap CI (400 resamples).

### 14.2 The flag rule (frozen before the reported run)

```
disparity flag : |DP| > 0.05 or |EOD| > 0.05, AND that gap's 95% CI excludes 0   (two-sided)
indirect flag  : CAL > +0.01 AND the CI lower bound > 0                           (one-sided)
verdict        : "indirect" if indirect flag, else "disparity" if disparity flag, else "none"
```

The indirect flag is **one-sided** because indirect/proxy discrimination is about harm *to* the protected group, i.e. being under-scored.

### 14.3 Development history (reported, not hidden)

The first rule used a two-sided |CAL| > 0.02. On **development seeds (100+)** it was under-powered at n = 20,000 (standard error of CAL ≈ 0.011) and could not tell over-scoring (scenario 3, CAL < 0) from under-scoring (scenario 4, CAL > 0). The rule and the audit population size were revised **once**, on development seeds only:

- `CAL_TOLERANCE` 0.02 → 0.01, one-sided.
- `OFFLINE_AUDIT_N` = 100,000 generated per run (30% held out = 30,000-applicant audit population).

The rule was then frozen, and the reported oracle run uses **fresh seeds 1000–1004** never used in development. This mirrors pre-registration in experimental science. It is also why the reported result (18/20) is lower than the development result (16/16): fresh seeds are an honest test.

### 14.4 `run_oracle_test(build_eval_fn, scenarios, seeds)`

For each scenario and seed: generate the world, train the full pipeline, score the held-out set, audit it, and compare the verdict with `ORACLE = {1: none, 2: none, 3: disparity, 4: indirect}`. If scenario 1 or 2 is flagged, or 3 or 4 is missed, the **audit** is broken. That is the point of the test.

---

## 15. Module 10: orchestration

### 15.1 `src/config.py`

Loads `.env` and exposes: paths (`models/`, `outputs/`, `research_plots/`, `frontend/dist`), `DATABASE_URL` (SQLite by default), `MODEL_PATH`, `SIGNAL_STRENGTH` (medium), `GENERATOR_PRESET` (window 1460, drift 0.125, seasonality 0.15, covariate drift 0.075), `TRAIN_N` (20,000), `TRAIN_SEED` (42), the policy quantiles and overrides, and API host/port/CORS. It asserts refer quantile < approve quantile.

### 15.2 `src/pipeline.py`: one path for everything

- `generate(...)`: the generator with the locked preset.
- `policy_thresholds(model, train_df)`: quantile thresholds from served scores.
- `fit_and_score(df, tune, **model_kwargs)`: split → fit → thresholds → score the test set, returning a `Fitted` object (model, thresholds, train_df, test_df with probability / raw_probability / decision / approved).
- `score_frame(...)`: scores any frame.

The served model, every experiment and the test suite all go through these functions, so no experiment silently uses a different pipeline from the one demonstrated.

### 15.3 `src/train.py`

`python -m src.train` (~10 s): generate (seed 42, n = 20,000, medium, preset) → embargoed split → tuned fit → thresholds → test metrics with block-bootstrap CIs → threshold sensitivity → reliability bins (quantile deciles, because scores are concentrated) → five demo samples (strong, borderline refer, rejected with recourse, rejected without, refer without; found by actually running recourse) → save the bundle and `outputs/model_card.json` (model, policy, generation params, metrics, feature catalogue, 7 limitations).

### 15.4 `src/experiments.py`

`python -m src.experiments` (~6 minutes) or `--quick` (~2 minutes, fewer seeds). Writes `outputs/results.json` (or `results_quick.json`). Contents are described strand by strand in Section 17.

### 15.5 `src/generate_research_plots.py`

Reads `results.json` and the bundle; writes 11 PNGs to `research_plots/`. Styling follows a validated colour-blind-safe palette (blue / orange / aqua, with blue ↔ red for raises/lowers polarity), recessive grids, one y-axis per panel, and direct labels.

| Figure | Shows |
|---|---|
| `experiment_a_model_family.png` | AUC ± sd per model vs ceiling |
| `experiment_b_signal_strength.png` | Brier skill and ECE by method × signal |
| `reliability_diagram.png` | Uncalibrated vs v1 vs served calibration |
| `calibration_drift.png` | Predicted vs observed repayment by quarter, embargo gap marked |
| `threshold_sensitivity.png` | Approval rate and error trade-off vs threshold |
| `roc_curve.png` | Served model ROC vs ceiling |
| `score_distribution.png` | Score histograms by outcome with thresholds |
| `feature_importance.png` | Mean \|SHAP\| of the served model |
| `experiment_c_recourse_by_group.png` | Coverage and cost by group, scenarios 1/3/4 |
| `experiment_d_fairness_oracle.png` | DP/EOD and CAL by scenario, with match counts |
| `experiment_d_power_curve.png` | Detection rate of measurement bias vs strength |

### 15.6 `src/report.py`

Generates `research_plots/research_summary.md` from `results.json`. v1's summary was hand-written and overclaimed ("proven" generalisation, "isotonic best", loan pricing; F9). Every sentence in v2's summary is tied to a number the code produced, and it must be regenerated, never hand-edited.

### 15.7 `src/cli.py`

```
python -m src.cli reproduce [--quick]   train + experiments + plots + report
python -m src.cli train | experiments [--quick] | plots | report
python -m src.cli validate-generator     Phase 1 generator checks
python -m src.cli init-db                create tables
python -m src.cli serve [--port 8000]    API + dashboard
```

---

## 16. Module 11: database, API and dashboard

### 16.1 Database (`src/db/`)

Two tables, via SQLAlchemy 2.x. SQLite (`creditsetu.db`) is the zero-setup default; PostgreSQL 16 is used in Docker. The same models serve both.

**`applicants`**: `id`, `created_at` (timezone-aware), `reference` (officer's case ref), the six behavioural features, `business_vintage_months`, `age` (nullable, context only). No `region_proxy`: the live system never stores the audit's proxy group.

**`score_logs`** (append-only audit log, many per applicant):

| Column | Purpose |
|---|---|
| `applicant_id` | FK (not unique, so re-scoring works) |
| `scored_at` | timezone-aware |
| `raw_score`, `calibrated_score` | Base model output and P(repay) |
| `decision` | CHECK in (APPROVE, REFER, REJECT) |
| `approve_threshold`, `refer_threshold` | The policy that produced this decision |
| `model_version` | Non-null; exact model that decided |
| `shap_values` | Ordered list of {feature, value, shap} (JSON objects lose key order in PostgreSQL JSONB) |
| `shap_units` | "log-odds (raw model margin, before calibration)" |
| `top_k_stability`, `stability_k`, `stability_noise` | Stability value and how it was measured |
| `recourse_status` | CHECK in (not_applicable, found, infeasible) |
| `recourse_suggestions`, `recourse_cost`, `recourse_new_score`, `recourse_violations` | Recourse result |
| `notes` | Full JSON of explanation, recourse and stability, so the response can be rebuilt exactly |

Constraints: CHECK on decision, recourse status and score in [0, 1]. **Append-only enforcement:** SQLAlchemy `before_update` / `before_delete` listeners on `ScoreLog` raise `AuditLogImmutableError`. A decision can never be edited or deleted, only superseded by a re-score. Tests cover both, and that `'MAYBE-LOL'` is rejected.

### 16.2 API (`src/api/`)

FastAPI app; interactive docs at `/docs`.

| Method + path | What it does |
|---|---|
| `GET /api/health` | Status and loaded model version (503-style "degraded" if no model) |
| `POST /api/score` | Body `{reference?, features}` → full scoring, saved to the audit log |
| `POST /api/whatif` | Body = features → probability, decision, top 4 contributions; **nothing saved** (powers the sliders) |
| `GET /api/applicants?limit=` | Recent applicants with their latest decision |
| `GET /api/applicants/{id}` | Application + full decision history |
| `POST /api/applicants/{id}/rescore` | Score stored inputs again with the current model; earlier decisions kept |
| `GET /api/model-card` | Model card + thresholds, metrics with CIs, sensitivity, reliability, samples, feature catalogue |
| `GET /api/samples` | Demo sample applicants |
| `GET /api/research/results` | Experiment results (full if present, else quick) |
| `GET /api/audit/latest` | Fairness and recourse sections of the results |

**Validation** (`schemas.py`): every feature field takes its bounds from `FEATURE_META` (out-of-range values return 422), and `extra="forbid"` rejects unknown fields (e.g. sending `region_proxy` returns 422).

**Service flow** (`service.py`, `ScoringService.score`): features → calibrated P → decision → explanation (same model) → top-3 stability (30 perturbations) → recourse (applies only to REFER/REJECT) → persisted by `persist_score`. `log_to_response` rebuilds the exact response from the stored log. The model bundle is loaded once (`lru_cache`); tests override it via FastAPI dependency injection.

When `frontend/dist` exists, FastAPI also serves the dashboard at `/` (single-page-app fallback), so the whole demo is one process.

### 16.3 Dashboard (`frontend/`)

React 18 + TypeScript (strict) + React Router + Recharts, built with Vite. In development, Vite on :5173 proxies `/api` to :8000.

| Page (route) | Audience | Contents |
|---|---|---|
| Workspace (`/`) | Loan officer | Sample-applicant loader, case reference, feature form with bounds, "Score and save"; result panel; recent decisions table |
| Case (`/applicants/:id`) | Loan officer | Application, **audit trail** (every decision with model version and threshold), re-score button, full latest result |
| Applicant view (`/applicants/:id/applicant-view`) | Applicant | Decision headline, probability in plain words, "what worked / what held it back" reasons, recourse steps, **what-if simulator** (sliders call `/whatif`, debounced, nothing saved; "try these" applies the suggested recourse) |
| Model & research (`/research`) | Reviewer / mentor | Held-out metrics with CIs, threshold-sensitivity slider and chart, reliability diagram, model card; tabs for Experiments A–E and Limitations |
| Fairness audit (`/fairness`) | Reviewer / mentor | Oracle table (expected vs verdicts), DP/EOD and CAL charts, power curve, served model's own audit, recourse-by-group table with CIs |

Shared components (`components/ui.tsx`, `ScoreResult.tsx`):

- **Probability bar** coloured by the three policy zones, with threshold ticks (labels anchored apart because the thresholds are close).
- **Diverging SHAP bars** (blue raises, red lowers), with units printed.
- Recourse step cards, stat tiles and the feature form.

Design: light and dark themes via CSS tokens, a validated categorical palette for charts, a "Synthetic-data prototype" badge on every page, a phone-width layout (grid children can shrink; tables scroll), and chart animations disabled.

---

## 17. Experiments and results, strand by strand

All numbers below come from `outputs/results.json` (full run on 18 Oct 2026, 361 s). Medium signal unless stated; "±" is sd over seeds; brackets are 95% CIs.

### 17.1 Strand A: model family (ranking)

**Question:** Does model family matter? **Method:** 10 seeds, n = 20,000, chronological split with embargo; logistic regression (standardised), random forest (200 trees, depth 6), XGBoost with v1 settings (100 trees, depth 4, learning rate 0.1), the served XGBoost (monotone, regularised, uncalibrated for ranking), and the ceiling.

| Model | AUC | KS | AUC − LR | Beats LR |
|---|---|---|---|---|
| Logistic Regression | 0.607 ± 0.010 | 0.161 ± 0.015 | 0 | n/a |
| Random Forest | 0.596 ± 0.010 | 0.147 ± 0.015 | −0.011 | 0/10 |
| XGBoost (v1 default) | 0.581 ± 0.008 | 0.127 ± 0.015 | −0.027 | 0/10 |
| **XGBoost (served)** | **0.603 ± 0.010** | 0.158 ± 0.018 | −0.004 | 1/10 |
| Ceiling (true probabilities) | 0.611 ± 0.010 | 0.165 ± 0.016 | +0.004 | 9/10 |

**Reading:** the generator's outcome is a near-linear logistic function of the features, so logistic regression is essentially the true model and sits at the ceiling. Regularisation and monotone constraints close most of v1's XGBoost gap (−0.027 → −0.004). This does **not** show XGBoost is worse on real data; model choice rests on the real-data literature. The ceiling of ~0.61 is low because "medium" signal is deliberately modest: alternative data is a weak signal, and the project does not pretend otherwise.

### 17.2 Leakage check (F11): does the chronological split matter now?

10 seeds, served pipeline, chronological vs shuffled split:

| Split | AUC | Brier skill | Calibration-in-the-large |
|---|---|---|---|
| Chronological | 0.603 ± 0.010 | 0.0226 ± 0.0046 | −0.113 ± 0.063 |
| Random | 0.606 ± 0.011 | 0.0176 ± 0.0054 | +0.167 ± 0.059 |

Intercept gap: **−0.281 ± 0.062**. With drift, a shuffled split gives a materially different (and wrong) picture of how the model behaves on future applicants. In v1 the two splits were indistinguishable (AUC difference −0.002 ± 0.016 over 30 seeds), so the time split was only a label. Now it is a real control.

### 17.3 Strand B: calibration (RQ1) across signal strengths (RQ2)

5 seeds per signal; five methods share the same base model where possible.

**Medium signal:**

| Method | AUC | Brier skill | ECE | Slope | Intercept |
|---|---|---|---|---|---|
| Uncalibrated | 0.599 | 0.0147 | 0.043 | 0.78 | −0.26 |
| Platt (time-aware cross-fit) | 0.599 | 0.0205 | 0.024 | 1.22 | −0.14 |
| **CIR (time-aware cross-fit), served** | **0.599** | **0.0200** | **0.025** | **1.07** | **−0.14** |
| CIR (time-aware holdout) | 0.597 | 0.0157 | 0.038 | 0.73 | −0.22 |
| Isotonic, random 5-fold ensemble (v1) | 0.599 | 0.0149 | 0.042 | 0.74 | −0.25 |
| Ceiling | 0.606 | 0.0285 | 0.011 | 0.93 | −0.03 |

Weak signal: served Brier skill 0.0083 vs uncalibrated 0.0010 (ceiling 0.0156). Strong: 0.0525 vs 0.0502 (ceiling 0.0629). Primary seed 42 with block-bootstrap CIs: served Brier skill 0.0297 [0.0228, 0.0348], uncalibrated 0.0244 [0.0164, 0.0305].

**RQ1 answer:** calibration leaves ranking unchanged **by construction** (a monotone map of one base model, so AUC is identical) and improves probability quality: Brier skill +0.0147 → +0.0200, ECE 0.043 → 0.025. Time-aware cross-fitting beats v1's random-fold ensemble and the holdout variant. **Platt and CIR are statistically indistinguishable**, so "isotonic is best" is not claimed (v1's summary claimed it).

**RQ2 answer:** the pattern holds at all three signal strengths; absolute skill scales with the assumed signal. This shows the pipeline recovers what was put into the generator; it does **not** establish real-world validity (deep-dive 10.1, the circularity risk).

**Drift finding:** every calibrator retains a negative calibration-in-the-large on the held-out future (served: −0.15 [−0.23, −0.07] on seed 42). The model **over-predicts** repayment as conditions worsen (`calibration_drift.png` shows mean predicted rising slightly while observed repayment falls). A real deployment would need periodic recalibration on recent outcomes.

### 17.4 Served model on the held-out future

| Metric | Value [95% block-bootstrap CI] |
|---|---|
| AUC | 0.622 [0.601, 0.637]; ceiling 0.635 |
| Brier skill | 3.0% [2.2%, 3.7%] |
| ECE | 0.026 [0.014, 0.042] |
| Calibration slope | 1.07 [0.84, 1.36] |
| Calibration-in-the-large | −0.15 [−0.23, −0.07] |
| Repayment rate | 78.8% train vs 76.0% test period |

### 17.5 Strand C: recourse (RQ3, RQ4)

**RQ3: served model, all 1,742 non-approved held-out applicants:**

| Metric | Value |
|---|---|
| Validity rate | **100%** (every suggestion passes the independent check) |
| Coverage | **83.7%** of all non-approved applicants get valid recourse |
| Feasibility rate | 93.8% (1,554 eligible) |
| Mean / median cost | 0.305 / 0.240 |
| Mean features changed | 1.64 (max 3) |
| Immutable violations | 0 |

**RQ4: recourse across groups** (rural − urban). The served row uses a bootstrap CI over applicants. Scenario rows are replicated over **5 independent seeds** (400 non-approved applicants each): mean gap with a paired t-interval, plus how many seeds had rural coverage higher.

| World | Coverage urban | Coverage rural | Coverage gap | Cost urban | Cost rural | Cost gap | Seeds rural higher |
|---|---|---|---|---|---|---|---|
| Served (no disparity) | 84.6% | 83.0% | −1.6 pts [−4.7, +2.2] | 0.304 | 0.305 | 0.000 [−0.027, +0.028] | n/a |
| Scenario 1 (control) | 88.9% | 88.7% | −0.3 pts [−3.8, +3.3] | 0.314 | 0.315 | +0.002 [−0.029, +0.033] | 3/5 |
| Scenario 3 (real outcome gap) | 92.7% | 87.5% | −5.6 pts [−9.8, −1.5] | 0.292 | 0.313 | +0.023 [−0.026, +0.071] | 0/5 |
| **Scenario 4 (measurement bias)** | 91.7% | 88.3% | **−3.5 pts [−6.3, −0.7]** | 0.301 | 0.331 | +0.029 [−0.028, +0.086] | 0/5 |

**Robustness** (coverage gap re-run on 3 further independent seeds per variant):

| Variant | Scenario 3 | Scenario 4 |
|---|---|---|
| Documented weights, approve top 60% | −1.9 pts [−11.0, +7.2] | **−3.7 pts [−5.2, −2.1]** |
| Uniform weights | −1.9 pts [−11.0, +7.2] | **−3.7 pts [−5.2, −2.1]** |
| Approve top 70% (looser) | −1.7 pts [−5.8, +2.3] | −3.8 pts [−8.1, +0.6] |
| Approve top 50% (stricter) | −9.1 pts [−16.4, −1.8] | **−6.0 pts [−8.9, −3.2]** |

The documented and uniform-weight rows are identical **by design, not by error**: cost weights only decide *which* valid change is suggested, never *whether* one exists, so coverage cannot change.

**The headline finding (scenario 4).** When the protected group is **equally creditworthy** but its activity is under-recorded, its rejected applicants still get **3.5 points less recourse coverage** [0.7, 6.3]. This holds in all 5 seeds, and in 3 of the 4 robustness variants (the looser threshold is marginal). The burden comes from how the data records people, not from their risk. Auditing approval rates alone would not reveal that rejected applicants from this group also have a narrower path back. This links measurement bias (Jacobs & Wallach 2021) to recourse fairness.

**What did not hold up, and why that matters.** An earlier version of this project reported, from **a single seed**, that in scenario 3 the protected group got 6.7 points less coverage *and* 18% costlier recourse. Replication changed that:

- The cost gap is **not** statistically supported over 5 seeds (+0.023 [−0.026, +0.071]).
- The coverage gap is significant on the main seeds (−5.6 pts) but did **not** replicate under most robustness variants.

So scenario 3 is reported as suggestive, and the claim was withdrawn. This is exactly what the claims registry (Section 17.11) exists to catch. Be ready to explain it in the viva: it is evidence of rigour, not a weakness.

**Control.** With no disparity (scenario 1) the gap is indistinguishable from zero, so the analysis does not invent problems.

### 17.6 Strand D: does the audit find what was introduced? (RQ5)

Fresh seeds 1000–1004, audit population 30,000 per run, rule frozen beforehand.

| Scenario | Expected | Verdicts | Match | DP | EOD | CAL |
|---|---|---|---|---|---|---|
| 1 No disparity | none | none ×5 | 5/5 | −0.002 | −0.001 | −0.0027 |
| 2 Compensating proxy | none | none ×5 | 5/5 | +0.002 | −0.004 | −0.0022 |
| 3 Real outcome gap | disparity | disparity ×5 | 5/5 | −0.145 | −0.136 | −0.0117 |
| 4 Measurement bias | indirect | indirect ×3, disparity ×2 | 3/5 | −0.105 | −0.100 | +0.0143 |

**Overall: 18/20 (90%).**

- **No false alarms:** the benign scenarios, including the tricky compensating-proxy world, are never flagged.
- **No misses:** every scenario with introduced disparity is flagged.
- **Attribution is the hard part:** the audit always flags scenario 4, but correctly calls it *indirect* (measurement bias) only 3/5 times. The other two runs are labelled plain *disparity*. The group calibration gap (+0.014) sits just above the tolerance (0.01) at this signal strength.

**Power curve** (scenario 4, 3 seeds per strength): s = 0.1 → 0%, 0.2 → 0%, 0.3 → 67%, 0.4 → 67%, 0.6 → 67%. Small measurement biases are not detected at medium signal. This is reported as a limitation and as future work (larger audit populations, or stronger signal).

**Served model's own audit** (the scenario-free world): verdict `none`; DP +0.009 [−0.016, 0.032]; CAL −0.0165 [−0.036, 0.004].

### 17.7 Strand E: robustness

**Top-k stability** (300 test applicants, 50 perturbations each, actionable features only):

| k | ±2% | ±5% | ±10% |
|---|---|---|---|
| 3 | 0.972 [0.966, 0.977] | **0.934** [0.924, 0.942] | 0.887 [0.875, 0.898] |
| 5 | 0.984 [0.981, 0.988] | 0.967 [0.962, 0.971] | 0.944 [0.939, 0.950] |

Explanations are stable under realistic measurement noise and degrade gracefully as noise grows.

**Negative controls:**

| Config | Noise share of permutation importance | Noise in top-3 SHAP | Chance |
|---|---|---|---|
| Served config | **2.2%** | 7.2% | 58.3% |
| v1 config (unconstrained) | 3.3% | 11.2% | 58.3% |

v1 gave the noise columns 18–19% of (gain) importance. Now they are near zero, comparable only to the weakest real feature (loan amount, whose generator coefficient is deliberately small at −0.3 × 0.6).

### 17.8 Cross-regime test (train on A, test on shifted B)

| Test population | AUC | Brier skill | Calibration-in-the-large | Approval | Ceiling |
|---|---|---|---|---|---|
| Regime A | 0.622 [0.601, 0.637] | 0.0304 | −0.15 | 71.0% | 0.635 |
| Regime B | 0.588 [0.573, 0.605] | **−0.0788** | **+0.51** | **16.1%** | 0.603 |

**Reading:** ranking degrades modestly, roughly tracking B's lower ceiling. **Calibration and the decision policy do not transfer:** in regime B the model badly under-predicts repayment (applicants look "worse" on paper because the population's features shifted) and approval collapses from 71% to 16%. v1's summary claimed generalisation was "proven"; v2 shows it is **not**, and says so. A population shift needs recalibration and new thresholds.

---

### 17.9 Real-data portability check (`src/real_data.py`)

**Question:** does the same code behave sensibly on real credit data? This is **not** a change of data source. The public datasets are not Indian, not micro-businesses and not alternative data; they test whether the *method* transfers.

- **Taiwan credit-card default** (Yeh & Lien 2009; OpenML 42477): 30,000 clients, target = default in the next month. Model features: credit limit, 6 months of repayment status, bill amounts and payment amounts (20 features). Sex, age, education and marital status are **never** model inputs; they are used only for the audit. Monotone directions are documented domain assumptions (a higher limit and larger payments are better, more months of delay is worse, bills unconstrained).
- **German credit** (Statlog; OpenML 31): 1,000 applicants, one-hot features, personal status/age/foreign-worker excluded.
- Both are cross-sectional (no dates), so splits are stratified random, and calibration uses **stratified 5-fold cross-fitting** (`CreditModel(scheme="kfold")`). The served configuration is **re-tuned inside each training split**: the synthetic project's `min_child_weight` was sized for ~20k rows and made trees unable to split on German's ~700. Results use 10 split seeds with paired intervals.
- Recourse on Taiwan uses a `RecourseSpec` where only the last three monthly repayments are actionable; repayment-status history and the credit limit are immutable.

| | Taiwan | German |
|---|---|---|
| Served XGBoost vs logistic regression (AUC) | **+0.056 [+0.053, +0.059]** | +0.016 [−0.004, +0.036] (not significant) |
| Calibration vs uncalibrated | Brier skill +0.0012 [+0.0007, +0.0018]: small but significant (the base model is already well calibrated) | ECE change −0.009 [−0.021, +0.002] (not significant) |
| Ranking after calibration | Unchanged (AUC diff 2e-7) | Unchanged |
| SHAP fidelity | Max error 1.9e-6 | n/a |
| Recourse | Validity 100%, coverage 59.7%, 0 immutable violations | n/a |
| Audit: age under 26 | Approved **14.7 pts less** [13.6, 15.8]; flagged in 10/10 splits | reported |

**Reading:** the synthetic Experiment A result reverses on real, non-linear data, as the model-selection literature predicts. That answers "why XGBoost if LR wins?". The audit finds a real, consistent age disparity in a real dataset.

### 17.10 Mitigation (`src/mitigation.py`)

Two standard post-processing mitigations, evaluated on scenarios 1, 3 and 4 over **10 fresh seeds** (n = 100,000 each) and on Taiwan:

- **M1, group-aware recalibration:** one centered-isotonic calibrator per group, fit on that group's out-of-fold scores (calibration within groups / multicalibration: Kleinberg et al. 2017; Pleiss et al. 2017; Hébert-Johnson et al. 2018).
- **M2, equal-opportunity thresholds:** group-specific approve thresholds chosen on training out-of-fold scores so each group's good payers are approved at the same rate (Hardt et al. 2016, made deterministic so recourse still has a fixed target).

Expectations were written down **before** running: M1 fixes scenario 4 and barely changes scenario 3; M2 shrinks the gap everywhere at a cost.

| Result (paired vs no mitigation) | Value |
|---|---|
| M1, scenario 4 | Removes the **calibration** gap (abs(CAL) −0.011 [−0.015, −0.007]); the approval-gap reduction is not significant |
| M1, scenario 3 | Does **not** shrink the gap; point estimate widens it (abs(DP) +0.039 [−0.005, +0.083]). Contradicts the stated expectation |
| M2, scenarios 3 and 4 | Shrinks the EOD gap (−0.111 and −0.083, both significant) |
| Cost of M2 in scenario 3 | Default rate among approved protected-group applicants **+0.56 pts** [+0.44, +0.69] |
| Accuracy | Neither mitigation moves AUC by more than 0.001 |
| Taiwan, age groups | M2 shrinks the approval gap (−0.122 [−0.135, −0.109]); M1 does not |

**Reading:** there is no free fix. Calibrating each group to its own repayment rate is the right answer to measurement bias but cannot close a gap that reflects real risk. Forcing equal opportunity closes the gap by approving riskier applicants. This is the calibration-versus-parity tension (Kleinberg et al.; Chouldechova), shown end to end, including for recourse. Both mitigations use the protected attribute at decision time, which is a legal and policy question in Indian lending (e.g. the RBI Fair Practices Code), not a technical one.

### 17.11 Validating our own results: the claims registry (`src/claims.py`)

v1 published claims its own output contradicted. v2 makes that structurally impossible:

- Every factual sentence used in the README, report, paper or viva is a registered **claim** with an executable check against `results.json`.
- A comparison passes only if the **paired 95% interval over independent seeds** excludes zero in the claimed direction (`metrics.paired_diff`, which also reports a sign test). A "no difference" claim passes only if the interval includes zero.
- `python -m src.cli validate` prints PASS/FAIL with evidence and writes `research_plots/claims_report.md`. The research summary's readings are generated **conditionally** on these claims, so the text cannot assert something the numbers do not support. CI runs the check on every push.

On the full run, **9 of the original 34 claims failed** and were reworded, never by loosening a check (the one exception: "identical AUC" was given a 1e-4 tolerance because calibrator clamping creates ties at the extremes):

- scenario-3 recourse cost and its robustness;
- M1's effect on the approval gap;
- strong-signal calibration;
- German-credit significance.

After rewording, **34/34 claims pass**. The registry verifies statements against results; it is not pre-registration. The pre-registered parts are the audit flag rule and the stated mitigation expectations.

## 18. Design decisions, deviations, and what we chose not to do

### 18.1 Deviations from the Phase 1 plan (each with its reason)

| Change | Reason |
|---|---|
| Temporal drift, seasonality and covariate drift added to the generator (off by default) | v1 was stationary; the chronological split tested nothing (F11) |
| 48-month window in the pipeline (730-day default preserved) | Two 180-day embargoes left ~1 month of labels on 24 months; model collapsed |
| 180-day embargo in every split and calibration fold | 35% of training labels were unobservable at prediction time (F4, F6) |
| One served base model + one calibrator (manual cross-fit) | v1's SHAP explained a different model than the one that scored (F12) |
| Centered isotonic instead of plain isotonic | Plain isotonic collapsed scores to ~40 plateaus, broke thresholds and hid group differences |
| Noise controls out of the served model | v1 served pure noise; API schema disagreed with model |
| Monotone constraints + regularisation, tuned on an in-training time slice | Noise took 18–19% importance; recourse could worsen features (F2, F16) |
| Quantile thresholds + sensitivity analysis | 0.65 / 0.45 approved 96–99% (F3) |
| Audit indirect rule revised once (on dev seeds), reported on fresh seeds | First rule under-powered and could not separate over- from under-scoring |
| Overlap-fraction stability, seeded, actionable features only | v1 used the wrong metric and perturbed noise (F13) |
| Append-only, one-to-many audit log with thresholds and version | v1 could not re-score or reproduce decisions (F15) |
| `recommended_limit` column dropped | The loan-limit / risk-pricing claim was removed in the deep-dive (Section 7); no cost model exists |

### 18.2 A decision that was revisited, honestly

During development the calibration scheme briefly switched to a **holdout** design, because on the 24-month window the cross-fit folds were tiny. Once the window was extended to 48 months, the original reason no longer held, so the **locked cross-fit design was restored**. This was decided on the arithmetic, not by picking whichever scored better on the test set. The holdout scheme is still reported as a comparison arm in Strand B (it performs worse, which is consistent with the reasoning).

### 18.3 Things deliberately not done

- **No neural network / transformer.** The literature shows trees win on engineered tabular features of this size; deep models win on raw transaction sequences, which this project does not have.
- **No fairness mitigation.** The audit reports; it does not correct. Mitigation is future work.
- **No causal recourse.** Requires a structural causal model.
- **The generator was not tuned to make XGBoost win**, and signal strength was not raised to make tests pass. Both would test the world against the pipeline instead of the pipeline against the world.
- **No real dataset was adopted**, per the closed data-source decision.

---

## 19. Testing, packaging and reproducibility

### 19.1 Test suite (current counts: TESTS.md)

`python -m pytest`. A session-scoped fixture trains a small but real pipeline (n = 8,000, seed 7) through the same code path as the served model.

| File | What it checks |
|---|---|
| `test_generator.py` (9) | Base rate ≈ 22%; censoring engages; outcome after application; noise/age/region not model features; drift raises default rate over time; scenario 2 equal true repayment but shifted features; scenario 3 real gap; scenario 4 measurement bias only; noise independent of Y |
| `test_pipeline.py` (17) | Embargo holds; leakage assertion **can fail**; folds past-only and embargoed; ECE counts p = 1; Brier skill of constant = 0; slope/intercept recover truth; bootstrap CI brackets point; **SHAP sums to the served model's margin**; calibration strictly monotone; **monotone constraint holds for each of 7 features**; thresholds actually split applicants |
| `test_recourse_and_audit.py` (7) | Cost function flags each violation type; **every found recourse is independently valid**, ≤ 3 features, no immutables, improving direction, within cap; not applicable when approved; stability seeded, an overlap fraction, and 1.0 with zero noise; audit quiet without disparity, flags approval gaps, flags under-prediction |
| `test_api.py` (7) | Health; `/score` returns the real model output (not hardcoded); out-of-range and unknown fields → 422; re-score appends and history is kept; **ScoreLog update/delete raise**; decision CHECK rejects `'MAYBE-LOL'`; `/whatif` persists nothing |

### 19.2 Dependencies

`requirements.txt` pins the exact tested versions (numpy 2.5.4, pandas 3.0.6, scikit-learn 1.9.1, xgboost 3.4.1, scipy 1.18.1, fairlearn 0.15.0, fastapi 0.143.5, SQLAlchemy 2.1.5, matplotlib 3.11.2, …). Python 3.11+. `requirements-dev.txt` adds pytest/httpx; `requirements-postgres.txt` adds psycopg2-binary.

### 19.3 Docker

- `Dockerfile`: stage 1 builds the dashboard (Node 22); stage 2 installs Python deps (Python 3.12), copies the code and built dashboard, **trains the model at build time** (deterministic), and runs uvicorn on port 8000.
- `docker-compose.yml`: PostgreSQL 16 with a health check, plus the app, wired by `DATABASE_URL`.

### 19.4 CI

`.github/workflows/ci.yml` runs on every push: pytest, then `src.train` and `src.experiments --quick` as a pipeline smoke run, plus a frontend `npm ci && npm run build`.

### 19.5 Reproducibility guarantees

- Every random process is seeded (generator, model, bootstrap, stability, recourse sampling).
- `python -m src.cli reproduce` rebuilds every number, figure and the summary from scratch.
- The model version hash ties every stored decision to the exact configuration.
- `.gitattributes` keeps PDFs, PNGs and model files binary-safe across Windows/Linux line endings.

---

## 20. Glossary

| Term | Meaning |
|---|---|
| **AUC-ROC** | Probability a random good borrower outranks a random defaulter |
| **Actionable feature** | One the applicant can plausibly change; has a recourse weight |
| **Base rate** | Overall repayment rate (78% by design) |
| **Block bootstrap** | Resampling contiguous chunks of time-ordered data to get honest CIs |
| **Brier score / skill** | Mean squared probability error / improvement over a constant guess |
| **Calibration** | Whether predicted probabilities match observed frequencies |
| **Calibration-in-the-large** | Average over- (< 0) or under- (> 0) prediction, on the log-odds scale |
| **Calibration slope** | Whether predictions are too extreme (< 1) or too timid (> 1) |
| **Ceiling** | Performance of the generator's true probabilities; no model can beat it |
| **Censoring** | Outcome not yet observable; row dropped, never imputed |
| **CIR** | Centered isotonic regression: strictly increasing isotonic calibration |
| **Coverage** | Share of all non-approved applicants who get valid recourse |
| **Cross-fitting** | Calibrator trained on out-of-fold predictions so it never sees its own training fit |
| **DP / EOD** | Demographic parity / equal opportunity differences between groups |
| **DPD** | Days past due |
| **ECE** | Expected calibration error, binned |
| **Embargo / purge** | Removing training rows whose labels would not exist yet at prediction time |
| **Feasibility rate** | Share of *eligible* non-approved applicants who get valid recourse |
| **Group calibration gap (CAL)** | Difference in (observed − predicted) between groups; > 0 = protected group under-scored |
| **Immutable feature** | Cannot change (age, business vintage); recourse may never touch it |
| **KS statistic** | Maximum separation between good and bad score distributions |
| **Log-odds / margin** | log(p / (1 − p)); the scale SHAP values are in |
| **Monotone constraint** | Forces the model's output to move one way as a feature increases |
| **Negative control** | A feature known to be irrelevant; if the model uses it, something is broken |
| **OOF** | Out-of-fold prediction, made by a model that did not train on that row |
| **Oracle test** | Test where the correct answer is known in advance by construction |
| **Permutation importance** | Drop in held-out AUC when one feature is shuffled |
| **Platt scaling** | Logistic calibration of the raw score |
| **Proxy discrimination** | Disparity via features correlated with a protected group |
| **Recourse** | Smallest realistic change that would flip a rejection |
| **Regime B** | Shifted synthetic population for the cross-generator test |
| **SHAP / TreeSHAP** | Additive per-feature attribution / its exact algorithm for trees |
| **Signal strength** | How strongly the synthetic behaviour drives repayment (weak/medium/strong) |
| **Top-k stability** | Average overlap of the top-k explanation features under small perturbations |
| **Validity rate** | Share of generated recourse suggestions that pass every rule |

---

## 21. Limitations and open items

### 21.1 What the project does not show

- That these behavioural features predict repayment for **real** Indian borrowers. The literature justifies the feature *family*, not this dataset (deep-dive 10.7: precedent is not proof).
- That XGBoost is the best model family.
- That any threshold is economically optimal.
- A fairness finding about any real population; the groups are synthetic proxies.
- Causal recourse.
- That the system beats manual underwriting; no such comparison exists in the design.

### 21.2 Known weaknesses surfaced by the experiments

- Medium signal gives a low ceiling (AUC ≈ 0.61–0.64), so scores are concentrated and the refer band is narrow.
- Calibration decays under drift and fails under population shift.
- The audit's ability to *attribute* measurement bias is limited at medium signal (3/5; power 67% at s ≥ 0.3, 0% below).

### 21.3 Open items for the team

1. **Docker build untested**: the Docker daemon was not running on the build machine. Run `docker compose up --build` once.
2. **Two USNs in the README team table**: the Phase 1 deck's extracted text did not make clear which of 1RV24CD039 / 1RV24CI009 belongs to Rajath and which to Adarsh.
3. **True phone-width check**: layout fixes are in, but a real 390 px render with data was not verified; check on an actual phone.
4. **Push to GitHub** so CI runs.

### 21.4 Future work

- Test on real, consented data through the Account Aggregator framework.
- Fairness mitigation (e.g. constrained training or post-processing), now that the audit is validated.
- Drift monitoring and scheduled recalibration.
- Causal recourse with a structural causal model.
- Larger audit populations or adaptive tests to raise power for measurement bias.
- Sequence models if raw transaction-level data ever becomes available.

---

## 22. How to run, demo and present it

### 22.1 Setup and run

```bash
python -m venv .venv
.venv\Scripts\activate                # Windows   (macOS/Linux: source .venv/bin/activate)
pip install -r requirements-dev.txt

python -m src.cli train               # served model (~10 s)
python -m src.cli reproduce           # all experiments, figures, summary (~8 min)
python -m pytest                      # current counts: TESTS.md
python -m src.cli validate            # re-check all 34 published claims

cd frontend && npm install && npm run build && cd ..
python -m src.cli serve               # http://127.0.0.1:8000   (API docs: /docs)
```

Hot-reload development: `uvicorn src.api.main:app --reload` plus `cd frontend && npm run dev` → http://localhost:5173.

Docker: `docker compose up --build` → http://localhost:8000.

### 22.2 Suggested 8-minute demo script

1. **Workspace (1 min).** Load "Strong applicant" → Score → Approve at ~97%, recourse not applicable. Point at the model version.
2. **Rejected with recourse (2 min).** Load "Rejected, recourse available" → Decline at ~73%. Walk through the SHAP bars (units printed), stability 0.93, and the two-step recourse that reaches 75.7%.
3. **Applicant view (2 min).** Open it from the case: plain-language reasons; click "Try these in the simulator" and show the decision flip; move a slider the wrong way to show the score drop.
4. **Audit trail (30 s).** Re-score the case: a new entry appears, the old one is kept. Mention the database refuses edits.
5. **Rejected, no feasible recourse (30 s).** Show the honest "infeasible" message.
6. **Fairness page (1.5 min).** Oracle table (18/20; the 3/5 attribution limit stated openly), then the RQ4 table: scenario 4 (equally creditworthy, under-recorded) still gets less recourse; mention that the single-seed scenario-3 cost claim was withdrawn after replication. Finish on the mitigation table (no free fix).
7. **Research page (30 s).** CIs on every metric, the threshold slider, and the Limitations tab.

### 22.3 Paper outline (IEEE, ~6 pages)

1. Introduction: thin-file MSMEs, SDG 9.3, the four needs.
2. Related work: alternative data, calibration, SHAP, recourse, fairness (Section 24).
3. Method: generator (with drift and oracle scenarios), leakage control, model + CIR cross-fit, policy, SHAP, recourse, audit with CAL.
4. Experiments: strands A–E with CIs.
5. Results: RQ1 (calibration), RQ4 (recourse disparity, headline), RQ5 (audit vs oracle, with power curve).
6. Limitations and threats to validity (circularity, synthetic data).
7. Conclusion.

---

## 23. Viva question bank with answers

**Q: Why not use a real dataset?**
No public dataset combines India, informal/MSME applicants, pre-application behavioural data and a verified repayment outcome. Five candidates were evaluated and each failed at least one requirement (Section 1.6, Data Source Decision PDF).

**Q: Isn't synthetic data circular? The model just finds what you put in.**
Yes, and we say so. The signal-strength experiment does not establish real-world validity; it shows the pipeline recovers a known relationship as its strength varies. We add negative controls (noise is not used), a cross-generator test (calibration does not transfer, reported), and fairness scenarios where the right answer is known. Real-world validation is future work.

**Q: Your own Experiment A shows logistic regression is better. Why XGBoost?**
The generator is near-linear by construction, so LR is the true model here. On real tabular credit data the literature consistently favours gradient boosting, and trees give exact TreeSHAP. We report LR alongside XGBoost and did not change the generator to make XGBoost win.

**Q: The AUC is only 0.62. Isn't that bad?**
The ceiling is 0.635: no model can do better on this data, because medium signal is deliberately modest. The project's claims are about calibration, recourse and auditing, not raw accuracy. At strong signal the AUC is ~0.66 and the same conclusions hold.

**Q: What is calibration and how do you know yours works?**
It means predicted probabilities match observed frequencies. We report Brier skill against a constant predictor (ECE alone was shown to be uninformative), calibration slope and intercept, and reliability diagrams, all with CIs. Calibration raised Brier skill from 0.0147 to 0.0200 and cut ECE from 0.043 to 0.025, with AUC unchanged by construction.

**Q: Why centered isotonic instead of ordinary isotonic?**
Ordinary isotonic collapsed the weak-signal scores into ~40 plateaus, which destroyed ranking within plateaus, broke the quantile thresholds (86% approved, no Refer band), and flattened the group differences the audit needs. CIR keeps the calibration but is strictly increasing.

**Q: How do you prevent look-ahead leakage?**
Chronological split, plus a 180-day embargo: any training row whose outcome would not yet be known at the first test application is removed, and the same rule applies inside calibration folds. The assertion checks outcome dates, and a test proves it fails when the embargo is off. Because the generator now drifts, we showed the chronological split genuinely differs from a random one (intercept gap −0.28).

**Q: Why is the calibration intercept negative?**
Repayment worsens over time in the generator (temporal drift). A calibrator learned on the past over-predicts the future. We report it as a finding: a deployed model would need periodic recalibration.

**Q: How are the thresholds chosen? Are they optimal?**
They are illustrative quantiles (approve the top 60%, reject the bottom 20% of the served model's scores on training applicants). No cost model exists, so no threshold is claimed optimal; we provide a threshold-sensitivity analysis instead.

**Q: What exactly does SHAP explain here, and in what units?**
Exact TreeSHAP of the same single base model that scored, in log-odds of the raw margin before calibration. A test proves contributions sum to the served model's output. Signs and rankings carry over to the calibrated probability; magnitudes do not, and this is labelled everywhere.

**Q: How do you know explanations are stable?**
Top-3 overlap under ±5% perturbation of actionable features is 0.934 [0.924, 0.942] over 300 applicants, and it degrades smoothly as noise grows (0.97 at ±2%, 0.89 at ±10%).

**Q: How is recourse different from SHAP?**
SHAP says which features mattered. Recourse says what realistic change would flip the outcome: at most three actionable features, improving direction only, within realism caps and bounds, never touching immutables, at minimum weighted cost. Each suggestion is re-checked by an independent validator.

**Q: Couldn't recourse just tell people to borrow less?**
Loan amount is actionable (weight 1.0, cap 40%), and it is sometimes suggested. That is legitimate advice. The cost function makes every change comparable, and the sparsity penalty prefers fewer changes.

**Q: Is the recourse causal? Will following it actually get them approved?**
It is feature-space recourse: if the measured behaviour changed as suggested, this model would approve. It does not say which real-world action produces that change. That is a known open problem (Karimi et al.), stated as a limitation.

**Q: Why does the fairness audit not run per applicant?**
Fairness metrics compare groups, so they need a population. The audit runs offline in batch over held-out data, as in the locked architecture.

**Q: How do you know the fairness audit itself works?**
We built four synthetic worlds where the correct verdict is known in advance and froze the flag rule before running fresh seeds. Result: 18/20. No false alarms, no misses, and measurement bias correctly attributed in 3/5 runs. We also report a power curve showing small measurement biases go undetected.

**Q: You changed the audit rule after seeing results. Isn't that p-hacking?**
The rule was revised once, on development seeds (100+) only, because the first version was under-powered and could not tell over-scoring from under-scoring. It was then frozen, and the reported result uses fresh seeds (1000–1004) never seen during development. The history is documented in the code and in this document.

**Q: What is your main research finding?**
When a group is equally creditworthy but its activity is under-recorded (measurement bias), its rejected applicants still get about 3.5 points less recourse coverage [0.7, 6.3], consistently across independent seeds. An approval-only audit would miss this. Second, there is no free mitigation: group recalibration repairs measurement bias but not real risk gaps, while equal-opportunity thresholds close gaps by approving riskier applicants. That pattern also replicates on real Taiwan data.

**Q: Your earlier result said 18% costlier recourse. What happened?**
That came from a single seed. When we replicated it over 5 seeds and robustness variants, the cost gap was not statistically supported, so we withdrew the claim. Every claim is now machine-checked against paired intervals over seeds, and that check is what caught it.

**Q: Does any of this hold on real data?**
On Taiwan (30,000 clients), XGBoost beats logistic regression by 0.056 AUC, reversing our synthetic result as the literature predicts. Calibration keeps ranking intact, SHAP is exact, recourse is always valid, and the audit finds that applicants under 26 are approved 14.7 points less often. On German credit (1,000 applicants) the effects are directionally similar but not significant. Neither dataset is Indian or MSME, so this tests the method, not our synthetic assumptions.

**Q: Isn't recourse fairness already studied?**
Yes: Ustun et al. 2019, Gupta et al. 2019, Sharma et al. 2020, von Kügelgen et al. 2022. We don't claim to have introduced it. Our contribution is the integration and joint evaluation for this setting, plus the measurement-bias recourse result, the oracle-validated audit and the mitigation trade-offs (see `docs/related_work_and_positioning.md`).

**Q: Does the model generalise?**
Ranking partly does (AUC 0.62 → 0.59, tracking the lower ceiling). Calibration and the policy do not: under the shifted regime the model under-predicts, and approvals collapse from 71% to 16%. So generalisation is not claimed.

**Q: What would you do with real data?**
Plug into the Account Aggregator rail with consent, re-validate everything (especially calibration and the audit), add drift monitoring and scheduled recalibration, and consider sequence models if raw transaction data is available.

**Q: How do you guarantee a decision can be reproduced later?**
Every decision stores the model version (a hash of the exact configuration), the thresholds used, the inputs, SHAP values, stability and recourse. The log is append-only and enforced at the ORM level. Re-scoring creates a new entry instead of editing the old one.

**Q: What did you fix from your own internal review?**
All sixteen findings (Section 4.2): for example, the hardcoded API, the explainer explaining the wrong model, leakage, the uninformative ECE claim, noise importance, broken thresholds, and the non-reproducible database. Each has a regression test.

---

## 24. References

- Barocas, S., & Selbst, A. (2016). Big Data's Disparate Impact. *California Law Review*.
- BFA Global (2012–13). *India Financial Diaries* (86 households, Varanasi).
- Björkegren, D., & Grissen, D. (2020). Behavior Revealed in Mobile Phone Usage Predicts Credit Repayment. *World Bank Economic Review*.
- Collins, D., Morduch, J., Rutherford, S., & Ruthven, O. (2009). *Portfolios of the Poor*. Princeton University Press.
- Field, E., Pande, R., Papp, J., & Rigol, N. (2013). Does the Classic Microfinance Model Discourage Entrepreneurship Among the Poor? *American Economic Review*. (Citation only; openICPSR DOI 10.3886/E112672V1.)
- Garcin, M., & Stéphan, S. (2021). Credit scoring using neural networks and SURE posterior probability calibration. arXiv:2107.07206.
- Grinsztajn, L., Oyallon, E., & Varoquaux, G. (2022). Why do tree-based models still outperform deep learning on tabular data? *NeurIPS Datasets & Benchmarks*.
- Hardt, M., Price, E., & Srebro, N. (2016). Equality of Opportunity in Supervised Learning. *NeurIPS*.
- Karimi, A.-H., Barthe, G., Schölkopf, B., & Valera, I. (2022). A Survey of Algorithmic Recourse. *ACM Computing Surveys* 55(5).
- Khandani, A., Kim, A., & Lo, A. (2010). Consumer credit-risk models via machine-learning algorithms. *Journal of Banking & Finance*.
- Kozodoi, N., Jacob, J., & Lessmann, S. (2022). Fairness in credit scoring: Assessment, implementation and profit implications. *EJOR* 297(3).
- Lundberg, S., & Lee, S.-I. (2017). A Unified Approach to Interpreting Model Predictions. *NeurIPS*.
- Lundberg, S., et al. (2020). From local explanations to global understanding with explainable AI for trees. *Nature Machine Intelligence*.
- Mothilal, R., Sharma, A., & Tan, C. (2020). Explaining ML Classifiers through Diverse Counterfactual Explanations (DiCE). *ACM FAccT*.
- Ng, C.C., et al. (2025). AI-BAAM: Bank Statement Analytics as Alternative Data for Malaysian MSME Credit Scoring. arXiv:2510.16066.
- Niculescu-Mizil, A., & Caruana, R. (2005). Predicting Good Probabilities with Supervised Learning. *ICML*.
- Oron, A., & Flournoy, N. (2017). Centered Isotonic Regression: Point and Interval Estimation for Dose–Response Studies. *Statistics in Biopharmaceutical Research*.
- Reserve Bank of India (2025). *Report of the FREE-AI Committee*, 13 August 2025.
- Ustun, B., Spangher, A., & Liu, Y. (2019). Actionable Recourse in Linear Classification. *ACM FAccT*.
- Wachter, S., Mittelstadt, B., & Russell, C. (2017). Counterfactual Explanations without Opening the Black Box. *Harvard Journal of Law & Technology*.

Project documents in `docs/`: Proposal; Literature Review & Implementation Deep-dive; Data Source Decision; Model Selection Justification; Mentor Approval Explainer; Code Verification Findings; Phase 1 deck.
