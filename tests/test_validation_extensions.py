"""Real-data adapters, mitigations, paired statistics and the claims registry.
No network: the real-data loader is exercised on a fabricated frame in OpenML's layout."""
import numpy as np
import pandas as pd
import pytest

from src.claims import CLAIMS, evaluate_claims
from src.metrics import paired_diff, bootstrap_mean_ci
from src.mitigation import (GroupCalibratedModel, apply_mitigation, equal_opportunity_thresholds,
                            MITIGATIONS)
from src.model import CreditModel
from src.real_data import (TAIWAN_FEATURES, TAIWAN_PROTECTED, TAIWAN_ACTIONABLE, TAIWAN_MONOTONE,
                           load_taiwan, taiwan_spec)
from src.recourse_cost import is_valid_recourse
from src.recourse_engine import FOUND, find_recourse


# --- paired statistics ------------------------------------------------------------------
def test_paired_diff_detects_consistent_improvement():
    rng = np.random.default_rng(0)
    b = rng.normal(0.5, 0.05, 10)
    d = paired_diff(b + 0.02 + rng.normal(0, 0.002, 10), b)
    assert d["ci_excludes_zero"] and d["lo"] > 0 and d["wins"] == 10


def test_paired_diff_does_not_claim_noise():
    rng = np.random.default_rng(1)
    b = rng.normal(0.5, 0.05, 10)
    d = paired_diff(b + rng.normal(0, 0.01, 10), b)
    assert d["lo"] < 0 < d["hi"]


def test_bootstrap_mean_ci_brackets_mean():
    c = bootstrap_mean_ci([1.0, 2.0, 3.0, 4.0])
    assert c["lo"] <= 2.5 <= c["hi"]


# --- real-data adapter (fabricated OpenML-shaped frame) -------------------------------------
@pytest.fixture(scope="module")
def fake_taiwan():
    rng = np.random.default_rng(3)
    n = 3000
    raw = pd.DataFrame({f"x{i}": rng.integers(0, 5, n) for i in range(1, 24)})
    raw["x1"] = rng.integers(10, 500, n) * 1000                 # LIMIT_BAL
    raw["x2"] = rng.integers(1, 3, n)                            # SEX 1/2
    raw["x5"] = rng.integers(21, 70, n)                          # AGE
    raw["x6"] = rng.integers(-2, 4, n)                           # PAY_0
    for i in range(18, 24):
        raw[f"x{i}"] = rng.integers(0, 20000, n)                 # PAY_AMT1-6
    logit = -0.8 * raw["x6"] + raw["x18"] / 10000 - 0.3
    default = rng.binomial(1, 1 / (1 + np.exp(logit)))
    raw["y"] = pd.Categorical(default.astype(str))
    return load_taiwan(raw)


def test_taiwan_loader_maps_columns_and_target(fake_taiwan):
    df = fake_taiwan
    assert set(TAIWAN_FEATURES) <= set(df.columns)
    assert not set(TAIWAN_PROTECTED) & set(TAIWAN_FEATURES)        # never model inputs
    assert set(df["sex"]) <= {"female", "male"} and set(df["age_group"]) <= {"under_26", "26_plus"}
    assert df["Y"].isin([0, 1]).all()


def test_kfold_scheme_and_real_recourse_validity(fake_taiwan):
    df = fake_taiwan
    tr, te = df.iloc[:2200], df.iloc[2200:]
    m = CreditModel(features=TAIWAN_FEATURES, monotone_map=TAIWAN_MONOTONE, scheme="kfold",
                    params=dict(min_child_weight=2, n_estimators=100)).fit(tr)
    assert len(m.oof_raw_) == len(tr) and not np.isnan(m.oof_raw_).any()
    spec = taiwan_spec(df)
    thr = float(np.quantile(m.predict_proba(tr), 0.4))
    found = 0
    for _, r in te[m.predict_proba(te) < thr].head(40).iterrows():
        x = {f: float(r[f]) for f in TAIWAN_FEATURES}
        res = find_recourse(m, x, thr, spec=spec)
        if res["status"] == FOUND:
            found += 1
            x2 = dict(x, **{c["feature"]: c["suggested"] for c in res["changes"]})
            assert is_valid_recourse(x, x2, m.predict_one, thr, spec)[0]
            assert all(c["feature"] in TAIWAN_ACTIONABLE for c in res["changes"])
    assert found > 0


# --- mitigations ------------------------------------------------------------------------------
def test_group_recalibration_and_eo_thresholds(fitted):
    f = fitted
    gcm = GroupCalibratedModel(f.model, f.train_df, "region_proxy")
    assert set(gcm.calibrators) == {"rural_proxy", "urban_proxy"}
    p = gcm.predict_proba_df(f.test_df)
    assert ((p >= 0) & (p <= 1)).all()
    thr, target = equal_opportunity_thresholds(f.model, f.train_df, "region_proxy",
                                               f.approve_threshold, f.refer_threshold)
    groups = f.train_df.loc[f.model.oof_index_, "region_proxy"].to_numpy()
    s, y = f.model.oof_calibrated_, f.model.oof_y_
    for g, t in thr.items():
        tpr = (s[(groups == g) & (y == 1)] >= t["approve"]).mean()
        assert abs(tpr - target) < 0.03


def test_m0_is_the_unmitigated_pipeline(fitted):
    f = fitted
    te, _, _ = apply_mitigation("M0_none", f.model, f.train_df, f.test_df,
                                f.approve_threshold, f.refer_threshold, "region_proxy")
    assert np.allclose(te["probability"], f.test_df["probability"])
    assert (te["decision"] == f.test_df["decision"]).all()
    assert len(MITIGATIONS) == 3


# --- claims registry -------------------------------------------------------------------------
def test_claims_report_missing_results_instead_of_crashing():
    rows = evaluate_claims({})
    assert len(rows) == len(CLAIMS) and all(r["status"] == "MISSING" for r in rows)
    assert len({c.id for c in CLAIMS}) == len(CLAIMS)
