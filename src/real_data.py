"""
CreditSetu -- Real-data portability check

Does the SAME pipeline (one monotone XGBoost + cross-fitted centered isotonic calibrator,
quantile decision policy, exact TreeSHAP + top-k stability, constrained recourse, oracle-tested
audit with its frozen rule) behave sensibly on real credit data?

This is a PORTABILITY CHECK, not a change of data source. The locked decision stands
(docs/CreditSetu_Data_Source_Decision.pdf): no public dataset matches the target population,
so these datasets are NOT Indian, NOT micro/informal businesses and NOT alternative data. What
they can answer is narrower and still important:
  * does the synthetic world's 'LR is at the ceiling' result (Experiment A) flip on real,
    non-linear data, as the model-selection literature predicts?
  * does time-free cross-fitted calibration improve probability quality on real data?
  * are explanations stable, and is recourse valid, on a real feature space?
  * what does the audit say about REAL protected attributes (sex, age)?

Datasets (public, fetched from OpenML into data/external/, gitignored):
  taiwan  "default of credit card clients", Yeh & Lien (2009), 30,000 clients, Taiwan,
          April-September 2005; target = default in October 2005. OpenML id 42477.
  german  "Statlog German credit" (Hofmann), 1,000 applicants. OpenML id 31 ('credit-g').

Both are cross-sectional (no application dates), so splits are stratified and random, and
calibration uses stratified k-fold cross-fitting (CreditModel scheme='kfold'). Uncertainty is
mean +/- sd over 10 split seeds, with paired t-intervals for every comparison.
Protected attributes (sex, age, marital status, education, foreign-worker status) are NEVER
model features; they are kept only for the audit.
"""

import numpy as np
import pandas as pd
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from xgboost import XGBClassifier

from src import config
from src.decision import decide_many, APPROVE, thresholds_from_quantiles
from src.explain import top_k_stability
from src.fairness_audit import audit
from src.metrics import all_metrics, auc, ks_statistic, mean_sd, paired_diff
from src.mitigation import MITIGATIONS, apply_mitigation, evaluate, summarise_runs
from src.model import CreditModel, _as_matrix
from src.recourse_cost import RecourseSpec
from src.recourse_engine import recourse_metrics

DATA_HOME = config.DATA_DIR / "external"
OPENML_IDS = {"taiwan": 42477, "german": 31}

# --- Taiwan ------------------------------------------------------------------------------
TAIWAN_COLUMNS = (["LIMIT_BAL", "SEX", "EDUCATION", "MARRIAGE", "AGE",
                   "PAY_0", "PAY_2", "PAY_3", "PAY_4", "PAY_5", "PAY_6"]
                  + [f"BILL_AMT{i}" for i in range(1, 7)] + [f"PAY_AMT{i}" for i in range(1, 7)])
TAIWAN_PROTECTED = ["SEX", "EDUCATION", "MARRIAGE", "AGE"]
TAIWAN_FEATURES = [c for c in TAIWAN_COLUMNS if c not in TAIWAN_PROTECTED]
# Documented domain assumptions (standard in credit scorecards), stated rather than learned:
# a higher credit limit and larger repayments go with lower risk; more months of repayment
# delay (PAY_x) go with higher risk; bill amounts are left unconstrained (ambiguous sign).
TAIWAN_MONOTONE = {"LIMIT_BAL": +1,
                   **{c: -1 for c in TAIWAN_FEATURES if c.startswith("PAY_") and "AMT" not in c},
                   **{c: +1 for c in TAIWAN_FEATURES if c.startswith("PAY_AMT")}}
# Recourse: only the three most recent monthly repayment amounts are treated as actionable
# ("repay more"). Repayment-status history, credit limit (set by the lender) and bills are
# immutable here. Feature-space recourse: it describes what would need to differ, not a
# guaranteed action -- same limitation as the synthetic engine.
TAIWAN_ACTIONABLE = ["PAY_AMT1", "PAY_AMT2", "PAY_AMT3"]
TAIWAN_LABELS = {"LIMIT_BAL": ("Credit limit", "NT$"),
                 "PAY_AMT1": ("Repayment, most recent month", "NT$"),
                 "PAY_AMT2": ("Repayment, 2 months ago", "NT$"),
                 "PAY_AMT3": ("Repayment, 3 months ago", "NT$")}


def _fetch(name):
    from sklearn.datasets import fetch_openml
    DATA_HOME.mkdir(parents=True, exist_ok=True)
    return fetch_openml(data_id=OPENML_IDS[name], as_frame=True, data_home=str(DATA_HOME),
                        parser="auto").frame


def load_taiwan(raw=None):
    """Returns a frame with TAIWAN_FEATURES, Y (1 = repaid, i.e. NOT defaulted), and audit-only
    groups 'sex' (female/male) and 'age_group' (under_26 / 26_plus)."""
    raw = _fetch("taiwan") if raw is None else raw
    df = raw.rename(columns={f"x{i + 1}": c for i, c in enumerate(TAIWAN_COLUMNS)}).copy()
    df["Y"] = 1 - df["y"].astype(int)          # OpenML target y = 1 means default next month
    df["sex"] = np.where(df["SEX"].astype(int) == 2, "female", "male")
    df["age_group"] = np.where(df["AGE"].astype(int) <= 25, "under_26", "26_plus")
    for c in TAIWAN_FEATURES:
        df[c] = df[c].astype(float)
    return df[TAIWAN_FEATURES + ["Y", "sex", "age_group"]].reset_index(drop=True)


def load_german(raw=None):
    """One-hot encoded features (protected attributes excluded), Y (1 = good), audit groups."""
    raw = _fetch("german") if raw is None else raw
    df = raw.copy()
    y = (df["class"].astype(str) == "good").astype(int)
    sex = np.where(df["personal_status"].astype(str).str.startswith("female"), "female", "male")
    age_group = np.where(df["age"].astype(int) <= 25, "under_26", "26_plus")
    X = df.drop(columns=["class", "personal_status", "age", "foreign_worker"])
    X = pd.get_dummies(X, dtype=float)
    X.columns = [str(c).replace(" ", "_").replace("<", "lt").replace(">", "gt").replace("=", "eq")
                 .replace("/", "_").replace(",", "") for c in X.columns]
    out = X.copy()
    out["Y"], out["sex"], out["age_group"] = y.to_numpy(), sex, age_group
    return out.reset_index(drop=True), list(X.columns)


def taiwan_spec(df):
    """Recourse/stability ranges from the data (1st-99th percentile), documented weights/caps."""
    meta = {}
    for c in TAIWAN_FEATURES:
        lo, hi = np.quantile(df[c], [0.01, 0.99])
        if hi <= lo:
            hi = lo + 1.0
        meta[c] = dict(min=float(lo), max=float(hi),
                       weight=1.0 if c in TAIWAN_ACTIONABLE else None,
                       cap_frac=0.30 if c in TAIWAN_ACTIONABLE else 0.0)
    for c in TAIWAN_ACTIONABLE:
        meta[c]["min"] = 0.0
    return RecourseSpec(meta=meta, direction={c: TAIWAN_MONOTONE[c] for c in TAIWAN_ACTIONABLE},
                        actionable=list(TAIWAN_ACTIONABLE),
                        immutable=[c for c in TAIWAN_FEATURES if c not in TAIWAN_ACTIONABLE],
                        labels=TAIWAN_LABELS,
                        action_text={"PAY_AMT1": "Repay more each month (most recent month)",
                                     "PAY_AMT2": "Repay more each month (2 months ago)",
                                     "PAY_AMT3": "Repay more each month (3 months ago)"})


def _split(df, seed, test_size=0.3):
    tr, te = train_test_split(df, test_size=test_size, stratify=df["Y"], random_state=seed)
    return tr.copy(), te.copy()


GRIDS = {
    # ~21k training rows: the synthetic project's grid applies
    "taiwan": dict(max_depth=[2, 3], learning_rate=[0.03, 0.06], n_estimators=[150, 300],
                   min_child_weight=[20, 60]),
    # ~700 training rows: min_child_weight must be small enough for leaves to exist at all
    "german": dict(max_depth=[2, 3], learning_rate=[0.03, 0.1], n_estimators=[100, 300],
                   min_child_weight=[0.5, 2, 5]),
}


def _served(features, monotone_map, calibration="isotonic", seed=0, params=None, grid=None):
    monotone = monotone_map is not None
    return CreditModel(features=features, monotone=monotone, monotone_map=monotone_map or {},
                       calibration=calibration, scheme="kfold", random_state=seed,
                       params=params, tuning_grid=grid)


def _score(model, tr, te):
    a, r = thresholds_from_quantiles(model.predict_proba(tr), config.APPROVE_QUANTILE, config.REFER_QUANTILE)
    te = te.copy()
    te["probability"] = model.predict_proba(te)
    te["decision"] = decide_many(te["probability"], a, r)
    te["approved"] = (te["decision"] == APPROVE).astype(int)
    return te, a, r


def _per_seed(df, features, monotone_map, grid, s, group_cols):
    """Everything for one split seed. The served configuration is re-tuned INSIDE this
    seed's training split (validation slice of the training data only), then reused by
    every arm, so no arm sees the test split during tuning."""
    tr, te = _split(df, s)
    Xtr, ytr, Xte, yte = _as_matrix(tr, features), tr["Y"].to_numpy(), _as_matrix(te, features), te["Y"].to_numpy()
    served = _served(features, monotone_map, "isotonic", s, grid=grid).fit(tr, tune=True)
    params = served.params

    ranking = {
        "Logistic Regression": make_pipeline(StandardScaler(), LogisticRegression(max_iter=3000)).fit(Xtr, ytr).predict_proba(Xte)[:, 1],
        "Random Forest": RandomForestClassifier(n_estimators=300, max_depth=8, min_samples_leaf=5, random_state=0, n_jobs=-1).fit(Xtr, ytr).predict_proba(Xte)[:, 1],
        "XGBoost (default, unconstrained)": XGBClassifier(n_estimators=100, max_depth=4, learning_rate=0.1, random_state=0, n_jobs=1).fit(Xtr, ytr).predict_proba(Xte)[:, 1],
        "XGBoost (served config, re-tuned)": served.predict_raw(te),
    }
    ranking = {k: {"auc": auc(yte, p), "ks": ks_statistic(yte, p)} for k, p in ranking.items()}

    ref = served.train_base_rate_
    cal = {"Uncalibrated": served.predict_raw(te),
           "Isotonic CIR (cross-fit) [served method]": served.predict_proba(te),
           "Platt (cross-fit)": _served(features, monotone_map, "platt", s, params=params).fit(tr).predict_proba(te)}
    v1 = CalibratedClassifierCV(served._new_base(), method="isotonic", cv=5).fit(Xtr, ytr)
    cal["Isotonic, 5-fold ensemble (v1)"] = v1.predict_proba(Xte)[:, 1]
    cal = {k: all_metrics(yte, p, ref) for k, p in cal.items()}

    scored, a, r = _score(served, tr, te)
    aud, mit = {}, {}
    for gcol, protected in group_cols:
        aud[gcol] = audit(scored, group_col=gcol, protected=protected, seed=s, n_boot=300)
        mit[gcol] = {name: evaluate(apply_mitigation(name, served, tr, te, a, r, gcol)[0], served, gcol, protected, seed=s)
                     for name in MITIGATIONS}
    return {"ranking": ranking, "calibration": cal, "audit": aud, "mitigation": mit, "params": params}


def _aggregate(per_seed, group_cols):
    out = {"model_family": {}, "calibration": {}, "audit": {}, "mitigation": {},
           "tuned_params": [p["params"] for p in per_seed]}
    models = list(per_seed[0]["ranking"])
    for k in models:
        out["model_family"][k] = {m: mean_sd([p["ranking"][k][m] for p in per_seed]) for m in ("auc", "ks")}
        if k != "Logistic Regression":
            out["model_family"][k]["auc_vs_lr"] = paired_diff([p["ranking"][k]["auc"] for p in per_seed],
                                                              [p["ranking"]["Logistic Regression"]["auc"] for p in per_seed])
    keys = ["auc", "brier_skill", "ece", "cal_slope", "cal_intercept"]
    for k in per_seed[0]["calibration"]:
        out["calibration"][k] = {m: mean_sd([p["calibration"][k][m] for p in per_seed]) for m in keys}
    served = "Isotonic CIR (cross-fit) [served method]"
    out["calibration"]["paired_served_vs_uncalibrated"] = {
        m: paired_diff([p["calibration"][served][m] for p in per_seed], [p["calibration"]["Uncalibrated"][m] for p in per_seed])
        for m in ("brier_skill", "ece", "auc")}
    for gcol, protected in group_cols:
        runs = [p["audit"][gcol] for p in per_seed]
        out["audit"][gcol] = {"protected": protected, "verdicts": [r["verdict"] for r in runs],
                              "dp": mean_sd([r["demographic_parity_diff"] for r in runs]),
                              "eod": mean_sd([r["equal_opportunity_diff"] for r in runs]),
                              "cal_gap": mean_sd([r["group_calibration_gap"] for r in runs]),
                              "first_run": runs[0]}
        out["mitigation"][gcol] = summarise_runs([p["mitigation"][gcol] for p in per_seed])
    return out


def taiwan_extras(df, seed, n_recourse):
    """Primary split: SHAP fidelity, stability, recourse by sex."""
    spec = taiwan_spec(df)
    tr, te = _split(df, seed)
    m = _served(TAIWAN_FEATURES, TAIWAN_MONOTONE, "isotonic", seed, grid=GRIDS["taiwan"]).fit(tr, tune=True)
    te, a, r = _score(m, tr, te)
    sample = te.iloc[:300]
    contribs, base = m.shap_values(sample)
    fidelity = float(np.max(np.abs(contribs.sum(axis=1) + base - m.margin(sample))))
    rng = np.random.default_rng(0)
    stab = []
    for label, feats in [("actionable features (repayments)", TAIWAN_ACTIONABLE), ("all model features", TAIWAN_FEATURES)]:
        for noise in (0.02, 0.05, 0.10):
            v = top_k_stability(m, sample, k=3, noise_level=noise, perturb_features=feats, seed=1, meta=spec.meta)
            boots = [rng.choice(v, len(v)).mean() for _ in range(400)]
            stab.append({"perturbed": label, "noise_level": noise, "mean": float(v.mean()),
                         "lo": float(np.quantile(boots, 0.025)), "hi": float(np.quantile(boots, 0.975))})
    na = te[te["approved"] == 0]
    if n_recourse and len(na) > n_recourse:
        na = na.sample(n_recourse, random_state=0)
    rec = recourse_metrics(m, na, a, group_col="sex", spec=spec)
    y, p = te["Y"].to_numpy(), te["probability"].to_numpy()
    return {"params": m.params, "thresholds": {"approve": a, "refer": r},
            "test_metrics": all_metrics(y, p, m.train_base_rate_),
            "decision_mix": te["decision"].value_counts(normalize=True).to_dict(),
            "shap_fidelity_max_abs_error": fidelity, "stability": stab, "recourse": rec,
            "recourse_actionable": TAIWAN_ACTIONABLE, "n_test": int(len(te))}


def run(quick=False, log=print):
    seeds = list(range(3)) if quick else list(range(10))
    groups = [("sex", "female"), ("age_group", "under_26")]
    taiwan = load_taiwan()
    german, german_features = load_german()
    out = {"note": "Portability check on public, non-Indian datasets. Not a change of data source.",
           "seeds": seeds,
           "datasets": {
               "taiwan": {"n": int(len(taiwan)), "repay_rate": float(taiwan["Y"].mean()),
                          "n_features": len(TAIWAN_FEATURES), "source": "Yeh & Lien (2009); OpenML 42477",
                          "female_share": float((taiwan["sex"] == "female").mean()),
                          "under_26_share": float((taiwan["age_group"] == "under_26").mean())},
               "german": {"n": int(len(german)), "repay_rate": float(german["Y"].mean()),
                          "n_features": len(german_features), "source": "Statlog German credit (Hofmann); OpenML 31",
                          "female_share": float((german["sex"] == "female").mean()),
                          "under_26_share": float((german["age_group"] == "under_26").mean())}}}
    for name, df, feats, mono in [("taiwan", taiwan, TAIWAN_FEATURES, TAIWAN_MONOTONE),
                                  ("german", german, german_features, None)]:
        log(f"  R: {name} ({len(seeds)} split seeds)")
        out[name] = _aggregate([_per_seed(df, feats, mono, GRIDS[name], s, groups) for s in seeds], groups)
    log("  R: taiwan primary (fidelity, stability, recourse)")
    out["taiwan_primary"] = taiwan_extras(taiwan, 0, 300 if quick else 1000)
    return out
