"""
CreditSetu -- Synthetic Applicant Data Generator (Phase 1)

Pins down every parameter Sections 10.1 / 10.2 / 10.6 of the research document required
to be locked before implementation: target definition, temporal structure, signal
strength, regime shift (cross-generator test), and negative controls. Nothing here is
"to be decided later" -- every number below is a stated, documented assumption.

TARGET DEFINITION (Section 10.2, locked)
-----------------------------------------
Y = 1 ("good")    borrower's worst delinquency stays below 90 days-past-due (DPD) at
                  every observation point within a 180-day window after disbursal.
Y = 0 ("default") otherwise.
Observation/outcome window : 180 days post-disbursal (OUTCOME_HORIZON_DAYS).
Missing outcomes           : applicants disbursed less than 180 days before the
                              generation cutoff are right-censored and DROPPED from
                              training (never imputed) -- exposed as `censored=True`.
Base default rate          : 22% (documented assumption for an informal/thin-file
                              microloan population; a stated assumption, not a discovered
                              fact -- change `base_default_rate` and re-document if the
                              team finds better literature-backed evidence, do not tune
                              this to make later results look good).

POPULATION (Section 10.2b, locked)
-----------------------------------
Micro/informal businesses with limited or absent formal credit history, requesting
small working-capital loans (loan_amount_requested in INR 5,000-150,000).

EXTERNAL GROUNDING (added post-freeze, in-scope under Section 10.1's own "external
evidence -> synthetic assumption" requirement -- this does NOT reopen the target
definition, feature set, or architecture):
    - Transaction-frequency and income-irregularity ranges are grounded in the published
      findings of the India Financial Diaries (BFA Global / GAFIS project, 86 households,
      376 individuals, Varanasi, 2012-13; https://bfaglobal.com/our-work/india-financial-diaries/)
      and the broader Financial Diaries literature (Collins, Morduch, Rutherford & Ruthven,
      "Portfolios of the Poor", 2009), which consistently document low-income informal
      households juggling MANY small, frequent financial transactions across multiple
      informal instruments per month, with irregular (not smooth) income timing -- this is
      why transaction_frequency's plausible range is wide (2-60/month) and
      recharge_interval_cv's range allows high irregularity (up to 1.20), rather than
      assuming salaried-style regularity.
    - IMPORTANT HONESTY NOTE: the above is grounded in published, secondary findings ABOUT
      these studies, not a recomputation from the raw Financial Diaries microdata itself --
      this script does not have direct access to that dataset. Pulling exact percentiles
      from the raw diaries (available via https://finmark.org.za/data-portal/IND/financial-diaries)
      is a legitimate Phase 1 refinement for the team to do themselves; don't claim more
      numeric precision here than this citation-level grounding actually supports.
    - Field, Pande, Papp & Rigol's RCT with Village Financial Services (Kolkata MFI,
      N=845-1,026, openICPSR DOI 10.3886/E112672V1) is cited in the project report as
      real-world evidence that repayment behaviour and schedule design materially affect
      default in an Indian MFI population -- supporting the general premise that
      behavioural/repayment-pattern signals carry real information. It is NOT used as a
      data source here: it is a contract-design RCT (treatment = weekly/monthly/grace-
      period), not an applicant-scoring dataset, and its available covariates were never
      verified to include alternative-data-style features. Adopting it as a training
      source would require redesigning Module 1's feature set around whatever a 2006-2010
      survey happened to collect -- exactly the kind of mid-implementation scope change
      Section 12 exists to block. Citation only, not a dependency.

TEMPORAL STRUCTURE (Section 10.6, locked)
-------------------------------------------
application_date drawn uniformly over a 24-month synthetic window. Every behavioural
feature is generated as-of application_date (never using future information -- there is
no "trailing history table" to leak from, values ARE the pre-application summary by
construction). outcome_date = application_date + 180 days. This guarantees
t(application) <= t(prediction) < t(outcome) for every row structurally, not just via a
train/test split label.

SIGNAL STRENGTH (Section 10.1, locked)
-----------------------------------------
signal_strength in {"weak","medium","strong"} scales ONLY the alternative-data
coefficients (recharge/transaction/inventory/digital-engagement), not the conventional
business_vintage term. Run the same generator at all three settings and compare
downstream AUC/ECE/fairness -- that comparison IS Section 10.1's sensitivity experiment.

REGIME (Section 10.1, locked -- enables the cross-generator test)
---------------------------------------------------------------------
regime in {"A","B"}. Regime B shifts each behavioural feature's baseline by a documented
fraction of its own range (25-35%; 15% for loan_amount_requested -- see REGIME_SHIFT for
why the first-pass 8-15% was widened), simulating a modestly different population/time
period, WITHOUT changing the signal-strength relationship itself. Train on A, test on B.

TEMPORAL DRIFT (v2 -- added to answer verification finding F11)
-----------------------------------------------------------------
v1 was stationary, so a chronological split could not behave differently from a random
one: "time-based split" was a label, not a leakage control (deep-dive Section 10.6). v2
adds three documented, independently switchable mechanisms, all OFF by default so that
validate_generator() and the Phase 1 numbers are unchanged:
    temporal_drift  -- log-odds PER YEAR by which repayment worsens linearly over time
                       (a stated macro-stress assumption, e.g. post-boom tightening)
    seasonality     -- amplitude (log-odds) of an annual cycle in repayment, peaking in
                       the festive/post-harvest quarter (Oct-Dec) for informal businesses
    covariate_drift -- fraction of range PER YEAR by which digital_engagement_score and
                       transaction_frequency rise (digital adoption)
    window_days     -- length of the application window. Default 730 (v1). Every
                       leakage-safe step costs one 180-day label embargo (outer test split,
                       then the calibration holdout), so the pipeline preset uses 1460: on
                       730 days the base model was left with ~1 month of observable labels.
The pipeline's chosen values live in config.GENERATOR_PRESET, not here.

FAIRNESS ORACLE SCENARIOS (v2 -- deep-dive Section 10.5, locked before the audit ran)
--------------------------------------------------------------------------------------
disparity_scenario in {None, 1, 2, 3, 4}; group = region_proxy == "rural_proxy".
    1 / None -- region_proxy independent of everything (v1 behaviour). Expected: no flag.
    2 -- region correlates with legitimate predictive features, in COMPENSATING directions
         (rural: more frequent transactions, less regular recharges), so true repayment
         is equal across groups. Expected: no substantive flag.
    3 -- rural applicants genuinely have lower transaction frequency and digital
         engagement, and repay less because of it. Expected: flag disparity
         (outcome-consistent -- the model stays calibrated within each group).
    4 -- MEASUREMENT bias: rural applicants' true behaviour is identical, but their
         OBSERVED transaction_frequency / digital_engagement_score read lower (e.g. cash
         and shared-phone usage under-recorded). Outcomes are computed from the true
         values. Expected: flag potential indirect disparity (the model under-predicts
         the rural group -- visible as a group calibration gap).
Group shifts use u -> u*(1-s) (down) or u*(1-s)+s (up) on the latent [0,1] draw, which
moves the mean by s/2 without any clipping mass at the bounds.

NEGATIVE CONTROLS (Section 10.1, locked)
-------------------------------------------
noise_feature_1, noise_feature_2 have realistic-looking distributions but are
mathematically independent of Y. A model assigning them high importance/SHAP rank
indicates a pipeline bug, not a discovery -- see validate_generator() below.
"""

import numpy as np
import pandas as pd
from datetime import datetime, timedelta

# ---------------------------------------------------------------------------------
# Feature metadata == Section 10.3's feature action-mapping table, encoded as code.
# recourse_cost.py imports this directly so the two documents can never silently
# drift apart the way the proposal and deep-dive PDF did.
# ---------------------------------------------------------------------------------
FEATURE_META = {
    # name                           min      max     weight  cap_frac   note
    "recharge_interval_cv":          dict(min=0.05,  max=1.20,   weight=2.0,  cap_frac=0.25),  # "Caution" tier
    "transaction_frequency":         dict(min=2,     max=60,     weight=1.0,  cap_frac=0.30),  # "Allowed, capped"
    "transaction_amount_stability":  dict(min=0.05,  max=1.50,   weight=2.0,  cap_frac=0.25),  # "Caution" tier
    "inventory_turnover_sim":        dict(min=1.0,   max=12.0,   weight=2.5,  cap_frac=0.20),  # "Caution" tier (highest cost: least direct)
    "digital_engagement_score":      dict(min=0.0,   max=1.0,    weight=2.0,  cap_frac=0.25),
    "loan_amount_requested":         dict(min=5000,  max=150000, weight=1.0,  cap_frac=0.40),  # applicant's own decision variable
    # Immutable / excluded from the recourse search space entirely (hard constraint):
    "business_vintage_months":       dict(min=1,     max=240,    weight=None, cap_frac=0.0),
    "age":                           dict(min=18,    max=70,     weight=None, cap_frac=0.0),
    # Negative controls -- never in the recourse search space, never expected to matter:
    "noise_feature_1":               dict(min=-3.0,  max=3.0,    weight=None, cap_frac=0.0),
    "noise_feature_2":               dict(min=0.0,   max=1.0,    weight=None, cap_frac=0.0),
}

# region_proxy is a SYNTHETIC PROTECTED-ATTRIBUTE PROXY for the offline fairness audit
# (Section 9 / 10.5) ONLY. It is NEVER passed to the model as a training feature -- keep
# it in a separate column and drop it before calling .fit().
REGION_PROXY_VALUES = ["urban_proxy", "rural_proxy"]
REGION_PROXY_P = [0.45, 0.55]

SIGNAL_STRENGTH_SCALE = {"weak": 0.3, "medium": 0.6, "strong": 1.0}

# Regime shift: additive shift to each feature's underlying [0,1] latent before rescaling,
# expressed as a fraction of that feature's own (max-min) range.
#
# First pass used 8-15% shifts and produced a same-regime-vs-cross-regime AUC gap of only
# 0.005 -- too small to tell you anything; that is not "the model is robust," it's "this
# test isn't testing anything." Widened to 25-35% (still labelled a "modestly different
# population," not an adversarial shift) so the cross-generator experiment actually has
# power to detect overfitting to regime A's specific assumptions.
REGIME_SHIFT = {
    "A": {k: 0.0 for k in FEATURE_META},
    "B": {
        "recharge_interval_cv": 0.28, "transaction_frequency": -0.30,
        "transaction_amount_stability": 0.25, "inventory_turnover_sim": -0.28,
        "digital_engagement_score": -0.35, "loan_amount_requested": 0.15,
        "business_vintage_months": 0.0, "age": 0.0,
        "noise_feature_1": 0.0, "noise_feature_2": 0.0,
    },
}

GENERATION_WINDOW_START = datetime(2024, 1, 1)
GENERATION_WINDOW_DAYS = 730           # 24-month synthetic application window
OUTCOME_HORIZON_DAYS = 180             # T in the target definition
DEFAULT_DPD_THRESHOLD = 90             # days-past-due defining Y=0
# GENERATION_CUTOFF is deliberately set past (window_start + WINDOW_DAYS + HORIZON_DAYS)
# so a *training* generation run has ~0% censoring by default -- there is no reason to
# throw away a third of the synthetic dataset to a censoring mechanism nobody asked for.
# The mechanism itself is still real and testable: pass an earlier `cutoff` into
# generate_synthetic_applicants() (e.g. to simulate a live, partially-mature snapshot)
# and censoring will engage correctly -- see validate_generator()'s censoring check.
GENERATION_CUTOFF = GENERATION_WINDOW_START + timedelta(days=GENERATION_WINDOW_DAYS + OUTCOME_HORIZON_DAYS + 14)

# Coefficients on the STANDARDIZED [0,1] behavioural features (positive = more likely to
# repay). These are the generator's stated, documented assumption -- not discovered, not
# hidden. recharge_interval_cv is inverted (lower CV = more regular = better repayment).
ALT_DATA_COEFFICIENTS = {
    "recharge_interval_cv":          1.4,   # applied to (1 - norm) -- see _logit()
    "transaction_frequency":         0.9,
    "transaction_amount_stability":  0.7,   # applied to (1 - norm)
    "inventory_turnover_sim":        0.6,
    "digital_engagement_score":      0.5,
    "loan_amount_requested":        -0.3,   # larger ask -> slightly riskier
}
BUSINESS_VINTAGE_COEFFICIENT = 0.4   # conventional feature, deliberately OUTSIDE signal_strength scaling

# Direction in which each model feature moves P(repay) in the generator (+1 = higher is
# better). Read straight off the coefficient signs above -- a documented ASSUMPTION of the
# synthetic world, used for XGBoost monotone constraints (F2) and recourse direction (F16).
MONOTONE_DIRECTION = {
    "recharge_interval_cv": -1,
    "transaction_frequency": +1,
    "transaction_amount_stability": -1,
    "inventory_turnover_sim": +1,
    "digital_engagement_score": +1,
    "loan_amount_requested": -1,
    "business_vintage_months": +1,
}

# Human-readable labels/units, shared by the API and the dashboard.
FEATURE_LABELS = {
    "recharge_interval_cv":         ("Recharge irregularity", "CV of days between mobile recharges"),
    "transaction_frequency":        ("Transaction frequency", "digital transactions per month"),
    "transaction_amount_stability": ("Transaction amount variability", "CV of transaction amounts"),
    "inventory_turnover_sim":       ("Inventory turnover", "simulated turns per year"),
    "digital_engagement_score":     ("Digital engagement", "score 0-1"),
    "loan_amount_requested":        ("Loan amount requested", "INR"),
    "business_vintage_months":      ("Business age", "months"),
    "age":                          ("Applicant age", "years"),
}

PROTECTED_GROUP = "rural_proxy"
DISPARITY_STRENGTH = 0.40   # latent shift s for scenarios 2-4 (mean moves by s/2 = 20% of range)


def _mm(feat):
    m = FEATURE_META[feat]
    return m["min"], m["max"]


def _rescale(u01, lo, hi, shift_frac=0.0):
    """Map Uniform(0,1) onto [lo, hi], with an optional regime shift expressed as a
    fraction of the feature's own range -- keeps every feature on an interpretable,
    documented scale instead of an arbitrary z-score."""
    shifted = np.clip(u01 + shift_frac, 0.0, 1.0)
    return lo + shifted * (hi - lo)


def _norm01(x, feat):
    lo, hi = _mm(feat)
    return (x - lo) / (hi - lo)


def _solve_intercept_for_base_rate(logit, target_default_rate, tol=1e-4, max_iter=200):
    """Binary-search the logit intercept so the realized Y=1 ('good') rate matches
    (1 - base_default_rate) in expectation, keeping base_default_rate an honest,
    directly-settable parameter instead of an emergent accident of the coefficients."""
    target_p1 = 1 - target_default_rate
    lo_b, hi_b = -10.0, 10.0
    mid = 0.0
    for _ in range(max_iter):
        mid = (lo_b + hi_b) / 2
        p = 1 / (1 + np.exp(-(logit + mid)))
        if p.mean() < target_p1:
            lo_b = mid
        else:
            hi_b = mid
        if abs(p.mean() - target_p1) < tol:
            break
    return mid


def _group_shift(u01, in_group, s):
    """Shift the latent draw for rows in the protected group by s/2 on average without
    piling mass at the bounds: s > 0 maps [0,1] -> [s,1], s < 0 maps [0,1] -> [0,1-|s|]."""
    if s == 0 or not in_group.any():
        return u01
    out = u01.copy()
    if s > 0:
        out[in_group] = u01[in_group] * (1 - s) + s
    else:
        out[in_group] = u01[in_group] * (1 + s)
    return out


def generate_synthetic_applicants(n, regime="A", signal_strength="medium", seed=42,
                                   base_default_rate=0.22, cutoff=None,
                                   temporal_drift=0.0, seasonality=0.0, covariate_drift=0.0,
                                   window_days=GENERATION_WINDOW_DAYS,
                                   disparity_scenario=None, disparity_strength=DISPARITY_STRENGTH):
    """
    Generate n synthetic applicant rows. Returns a DataFrame with model features,
    region_proxy (fairness-audit-only), application_date/outcome_date/censored, and Y
    (NaN where censored). df.attrs["generation_params"] records every setting used, so a
    generated CSV is self-documenting even if separated from this script.

    `cutoff` overrides GENERATION_CUTOFF -- pass an earlier datetime to simulate a live,
    partially-mature snapshot (some applications still awaiting their 180-day outcome)
    instead of a full training-ready generation.

    temporal_drift / seasonality / covariate_drift and disparity_scenario are the v2
    mechanisms documented in the module docstring; all default to off (v1 behaviour).
    """
    if regime not in REGIME_SHIFT:
        raise ValueError(f"regime must be one of {list(REGIME_SHIFT)}")
    if signal_strength not in SIGNAL_STRENGTH_SCALE:
        raise ValueError(f"signal_strength must be one of {list(SIGNAL_STRENGTH_SCALE)}")
    if disparity_scenario not in (None, 1, 2, 3, 4):
        raise ValueError("disparity_scenario must be None or one of 1, 2, 3, 4")

    rng = np.random.default_rng(seed)
    shift = REGIME_SHIFT[regime]
    scale = SIGNAL_STRENGTH_SCALE[signal_strength]
    if cutoff is not None:
        effective_cutoff = cutoff
    elif window_days == GENERATION_WINDOW_DAYS:
        effective_cutoff = GENERATION_CUTOFF
    else:
        effective_cutoff = GENERATION_WINDOW_START + timedelta(
            days=window_days + OUTCOME_HORIZON_DAYS + 14)
    c = ALT_DATA_COEFFICIENTS
    s = float(disparity_strength)

    # 1. Application timing (Section 10.6) ------------------------------------------
    app_offsets = rng.integers(0, window_days, size=n)
    application_date = np.array(
        [GENERATION_WINDOW_START + timedelta(days=int(d)) for d in app_offsets])
    outcome_date = application_date + timedelta(days=OUTCOME_HORIZON_DAYS)
    censored = outcome_date > effective_cutoff
    t_years = (app_offsets - window_days / 2) / 365.25                 # years from window midpoint
    day_of_year = np.array([d.timetuple().tm_yday for d in application_date])

    # 2. Base / demographic attributes ------------------------------------------------
    age = _rescale(rng.random(n), *_mm("age"))
    business_vintage_months = _rescale(rng.random(n), *_mm("business_vintage_months"))
    region_proxy = rng.choice(REGION_PROXY_VALUES, size=n, p=REGION_PROXY_P)
    in_group = region_proxy == PROTECTED_GROUP
    vintage_norm = _norm01(business_vintage_months, "business_vintage_months")

    # Per-scenario latent shifts. TRUE shifts change behaviour (and therefore outcomes);
    # OBSERVED-only shifts (scenario 4) change what the lender records, not the outcome.
    true_shift = {f: 0.0 for f in FEATURE_META}
    observed_only_shift = {f: 0.0 for f in FEATURE_META}
    if disparity_scenario == 2:
        # rural: more frequent transactions (good) offset by less regular recharges (bad),
        # sized so the expected logit contribution cancels: c_tf * s_tf == c_rc * s_rc.
        true_shift["transaction_frequency"] = s
        true_shift["recharge_interval_cv"] = s * c["transaction_frequency"] / c["recharge_interval_cv"]
    elif disparity_scenario == 3:
        true_shift["transaction_frequency"] = -s
        true_shift["digital_engagement_score"] = -s
    elif disparity_scenario == 4:
        observed_only_shift["transaction_frequency"] = -s
        observed_only_shift["digital_engagement_score"] = -s

    drifting = {"digital_engagement_score", "transaction_frequency"}

    # 3. Behavioural-proxy features (mild, documented dependency on business vintage) --
    def draw(feat, vintage_dependency=0.0):
        """Returns (observed_value, true_value). They differ only under scenario 4."""
        lo, hi = _mm(feat)
        base = np.clip(rng.random(n) + vintage_dependency * (vintage_norm - 0.5), 0, 1)
        if covariate_drift and feat in drifting:
            base = np.clip(base + covariate_drift * t_years, 0, 1)
        base = _group_shift(base, in_group, true_shift[feat])
        true_val = _rescale(base, lo, hi, shift_frac=shift[feat])
        obs_base = _group_shift(base, in_group, observed_only_shift[feat])
        return _rescale(obs_base, lo, hi, shift_frac=shift[feat]), true_val

    recharge_interval_cv, recharge_true = draw("recharge_interval_cv", vintage_dependency=-0.15)
    transaction_frequency, tf_true = draw("transaction_frequency", vintage_dependency=0.20)
    transaction_amount_stability, tas_true = draw("transaction_amount_stability", vintage_dependency=-0.10)
    inventory_turnover_sim, inv_true = draw("inventory_turnover_sim", vintage_dependency=0.15)
    digital_engagement_score, dig_true = draw("digital_engagement_score", vintage_dependency=0.10)
    loan_amount_requested, loan_true = draw("loan_amount_requested", vintage_dependency=0.05)

    # 4. Negative controls -- independent of everything, including Y ------------------
    noise_feature_1 = np.clip(rng.normal(0, 1, size=n), *_mm("noise_feature_1"))
    noise_feature_2 = rng.random(n)

    # 5. Latent repayment logit -- always from TRUE behaviour ---------------------------
    logit = (
        c["recharge_interval_cv"] * (1 - _norm01(recharge_true, "recharge_interval_cv"))
        + c["transaction_frequency"] * _norm01(tf_true, "transaction_frequency")
        + c["transaction_amount_stability"] * (1 - _norm01(tas_true, "transaction_amount_stability"))
        + c["inventory_turnover_sim"] * _norm01(inv_true, "inventory_turnover_sim")
        + c["digital_engagement_score"] * _norm01(dig_true, "digital_engagement_score")
        + c["loan_amount_requested"] * _norm01(loan_true, "loan_amount_requested")
    )
    logit = logit * scale                                    # signal_strength scales ONLY the alt-data terms
    logit = logit + BUSINESS_VINTAGE_COEFFICIENT * vintage_norm  # conventional feature, unscaled
    # Time terms (v2): repayment worsens across the window and follows an annual cycle
    # peaking around day 320 (mid-November). Zero when the knobs are off.
    logit = logit - temporal_drift * t_years
    logit = logit + seasonality * np.cos(2 * np.pi * (day_of_year - 320) / 365.25)
    logit = logit - logit.mean()                              # center before solving intercept

    intercept = _solve_intercept_for_base_rate(logit, base_default_rate)
    p_repay = 1 / (1 + np.exp(-(logit + intercept)))
    y = rng.binomial(1, p_repay).astype(float)
    y[censored] = np.nan

    df = pd.DataFrame({
        "application_date": application_date,
        "outcome_date": outcome_date,
        "censored": censored,
        "age": age,
        "business_vintage_months": business_vintage_months,
        "region_proxy": region_proxy,       # FAIRNESS-AUDIT ONLY -- never a model feature
        "recharge_interval_cv": recharge_interval_cv,
        "transaction_frequency": transaction_frequency,
        "transaction_amount_stability": transaction_amount_stability,
        "inventory_turnover_sim": inventory_turnover_sim,
        "digital_engagement_score": digital_engagement_score,
        "loan_amount_requested": loan_amount_requested,
        "noise_feature_1": noise_feature_1,
        "noise_feature_2": noise_feature_2,
        "p_repay_true": p_repay,             # latent truth, kept ONLY for generator validation -- never a feature
        "Y": y,
    })
    df.attrs["generation_params"] = dict(
        n=n, regime=regime, signal_strength=signal_strength, seed=seed,
        base_default_rate=base_default_rate, outcome_horizon_days=OUTCOME_HORIZON_DAYS,
        dpd_threshold=DEFAULT_DPD_THRESHOLD, temporal_drift=temporal_drift,
        seasonality=seasonality, covariate_drift=covariate_drift, window_days=window_days,
        disparity_scenario=disparity_scenario, disparity_strength=s,
    )
    return df


# Features the served model uses. v1 included the two negative controls here, which put
# pure noise into the production model and made the API schema disagree with the model.
# Negative controls now live in CONTROL_FEATURES and are only added for Experiment E.
MODEL_FEATURES = [f for f in FEATURE_META
                  if f not in ("age", "business_vintage_months") and "noise" not in f] + [
    "business_vintage_months"
]
CONTROL_FEATURES = ["noise_feature_1", "noise_feature_2"]
EXPERIMENT_FEATURES = MODEL_FEATURES + CONTROL_FEATURES
ACTIONABLE_FEATURES = [f for f in MODEL_FEATURES if FEATURE_META[f]["weight"] is not None]
# age is intentionally excluded from MODEL_FEATURES entirely (immutable AND not used as a
# predictor at all in v1 -- only business_vintage_months is used as the conventional
# baseline predictor). region_proxy is never in this list.


def validate_generator(n=8000):
    """
    Actually RUNS the checks the research document only described:
      1. Censoring mechanism -- confirms an early cutoff produces censoring and the
         default cutoff produces ~0%.
      2. Signal-strength sensitivity (Section 10.1) -- fits a plain logistic regression
         at weak/medium/strong and reports AUC. If AUC doesn't move sensibly with
         signal_strength, the generator's coefficients are miscalibrated.
      3. Negative controls (Section 10.1) -- confirms noise_feature_1/2 get near-zero
         coefficient magnitude relative to real features.
      4. Cross-generator test (Section 10.1) -- trains on regime A, reports AUC on A's
         own held-out split vs. on regime B, to show the honest generalization gap.
    This is Phase 1's actual deliverable, not a plan to do this later.
    """
    from sklearn.linear_model import LogisticRegression
    from sklearn.model_selection import train_test_split
    from sklearn.metrics import roc_auc_score
    from sklearn.preprocessing import StandardScaler

    print("=" * 70)
    print("1. CENSORING MECHANISM CHECK")
    print("=" * 70)
    df_default = generate_synthetic_applicants(n, seed=1)
    df_early = generate_synthetic_applicants(
        n, seed=1, cutoff=GENERATION_WINDOW_START + timedelta(days=400))
    print(f"Default cutoff censored fraction : {df_default['censored'].mean():.3f} (expect ~0.00)")
    print(f"Early cutoff censored fraction    : {df_early['censored'].mean():.3f} (expect > 0)")

    print()
    print("=" * 70)
    print("2. SIGNAL-STRENGTH SENSITIVITY (Section 10.1)")
    print("=" * 70)
    for strength in ["weak", "medium", "strong"]:
        d = generate_synthetic_applicants(n, regime="A", signal_strength=strength, seed=7)
        d = d[~d["censored"]].dropna(subset=["Y"])
        X = d[MODEL_FEATURES].values
        y = d["Y"].values
        Xtr, Xte, ytr, yte = train_test_split(X, y, test_size=0.3, random_state=0, stratify=y)
        scaler = StandardScaler().fit(Xtr)
        clf = LogisticRegression(max_iter=1000).fit(scaler.transform(Xtr), ytr)
        auc = roc_auc_score(yte, clf.predict_proba(scaler.transform(Xte))[:, 1])
        print(f"  signal_strength={strength:7s} -> held-out AUC = {auc:.3f}")

    print()
    print("=" * 70)
    print("3. NEGATIVE CONTROL CHECK (Section 10.1)")
    print("=" * 70)
    d = generate_synthetic_applicants(n, regime="A", signal_strength="strong", seed=7)
    d = d[~d["censored"]].dropna(subset=["Y"])
    X = d[MODEL_FEATURES + ["noise_feature_1", "noise_feature_2"]].values
    feat_names = MODEL_FEATURES + ["noise_feature_1", "noise_feature_2"]
    y = d["Y"].values
    scaler = StandardScaler().fit(X)
    clf = LogisticRegression(max_iter=1000).fit(scaler.transform(X), y)
    coefs = dict(zip(feat_names, np.abs(clf.coef_[0])))
    ranked = sorted(coefs.items(), key=lambda kv: -kv[1])
    for feat, coef in ranked:
        flag = "  <-- should be near the BOTTOM" if "noise" in feat else ""
        print(f"  |coef| {coef:.3f}  {feat}{flag}")
    noise_rank = [i for i, (f, _) in enumerate(ranked) if "noise" in f]
    print(f"  Noise features ranked at positions {noise_rank} of {len(ranked)} "
          f"(expect near the bottom, i.e. large index)")

    print()
    print("=" * 70)
    print("4. CROSS-GENERATOR TEST -- train on regime A, test on regime B (Section 10.1)")
    print("=" * 70)
    d_a = generate_synthetic_applicants(n, regime="A", signal_strength="medium", seed=3)
    d_a = d_a[~d_a["censored"]].dropna(subset=["Y"])
    d_b = generate_synthetic_applicants(n, regime="B", signal_strength="medium", seed=99)
    d_b = d_b[~d_b["censored"]].dropna(subset=["Y"])
    Xa, ya = d_a[MODEL_FEATURES].values, d_a["Y"].values
    Xa_tr, Xa_te, ya_tr, ya_te = train_test_split(Xa, ya, test_size=0.3, random_state=0, stratify=ya)
    scaler = StandardScaler().fit(Xa_tr)
    clf = LogisticRegression(max_iter=1000).fit(scaler.transform(Xa_tr), ya_tr)
    auc_same = roc_auc_score(ya_te, clf.predict_proba(scaler.transform(Xa_te))[:, 1])
    Xb, yb = d_b[MODEL_FEATURES].values, d_b["Y"].values
    auc_cross = roc_auc_score(yb, clf.predict_proba(scaler.transform(Xb))[:, 1])
    print(f"  Trained on regime A, tested on regime A (held-out): AUC = {auc_same:.3f}")
    print(f"  Trained on regime A, tested on regime B (shifted) : AUC = {auc_cross:.3f}")
    print(f"  Gap = {auc_same - auc_cross:.3f} -- this IS the honest generalization result, report it as-is")


if __name__ == "__main__":
    df = generate_synthetic_applicants(5000, regime="A", signal_strength="medium", seed=42)
    print("Generated:", len(df), "rows")
    print("Censored fraction:", df["censored"].mean().round(3))
    trainable = df[~df["censored"]]
    print("Trainable rows:", len(trainable))
    print("Default rate (trainable, target=0.22):", (trainable["Y"] == 0).mean().round(3))
    print(trainable[MODEL_FEATURES].describe().T[["min", "max", "mean"]].round(2))
    print()
    validate_generator()
