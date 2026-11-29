"""Recourse validity (Section 8 definition) and the fairness audit's own correctness."""
import numpy as np
import pandas as pd

from src.explain import top_k_stability
from src.fairness_audit import audit
from src.recourse_cost import IMMUTABLE_FEATURES, is_valid_recourse, recourse_cost
from src.recourse_engine import FOUND, INFEASIBLE, NOT_APPLICABLE, MAX_FEATURES, find_recourse
from src.synthetic_generator import FEATURE_META, MONOTONE_DIRECTION

BASE = dict(recharge_interval_cv=0.70, transaction_frequency=15, transaction_amount_stability=0.60,
            inventory_turnover_sim=4.0, digital_engagement_score=0.30, loan_amount_requested=80000,
            business_vintage_months=24, age=35)


def test_cost_function_flags_each_violation_type():
    assert recourse_cost(BASE, dict(BASE, transaction_frequency=55))[2]                 # over cap
    assert recourse_cost(BASE, dict(BASE, age=36))[2]                                   # immutable
    assert recourse_cost(BASE, dict(BASE, transaction_frequency=10))[2]                 # wrong direction
    assert recourse_cost(BASE, dict(BASE, digital_engagement_score=1.2))[2]             # out of bounds
    assert not recourse_cost(BASE, dict(BASE, recharge_interval_cv=0.55, transaction_frequency=20))[2]


def test_every_found_recourse_is_independently_valid(fitted):
    m, a = fitted.model, fitted.approve_threshold
    rejected = fitted.test_df[fitted.test_df["approved"] == 0].head(60)
    statuses = []
    for _, r in rejected.iterrows():
        x = {f: float(r[f]) for f in m.features}
        res = find_recourse(m, x, a)
        statuses.append(res["status"])
        assert res["status"] in (FOUND, INFEASIBLE)
        if res["status"] == FOUND:
            x_prime = dict(x, **{c["feature"]: c["suggested"] for c in res["changes"]})
            valid, violations, _ = is_valid_recourse(x, x_prime, m.predict_one, a)
            assert valid, violations
            assert len(res["changes"]) <= MAX_FEATURES
            for c in res["changes"]:
                assert c["feature"] not in IMMUTABLE_FEATURES
                assert np.sign(c["suggested"] - c["current"]) == MONOTONE_DIRECTION[c["feature"]]
                assert abs(c["suggested"] - c["current"]) <= FEATURE_META[c["feature"]]["cap_frac"] * (
                    FEATURE_META[c["feature"]]["max"] - FEATURE_META[c["feature"]]["min"]) + 1e-9
    assert statuses.count(FOUND) > 10


def test_recourse_not_applicable_when_approved(fitted):
    approved = fitted.test_df[fitted.test_df["approved"] == 1].iloc[0]
    x = {f: float(approved[f]) for f in fitted.model.features}
    assert find_recourse(fitted.model, x, fitted.approve_threshold)["status"] == NOT_APPLICABLE


def test_stability_is_overlap_fraction_and_seeded(fitted):
    te = fitted.test_df.iloc[:20]
    s1 = top_k_stability(fitted.model, te, k=3, seed=5)
    s2 = top_k_stability(fitted.model, te, k=3, seed=5)
    assert np.array_equal(s1, s2)
    assert ((s1 >= 0) & (s1 <= 1)).all()
    units = s1 * 3 * 50                                       # overlap counts summed over 50 perturbations
    assert np.allclose(units, np.round(units), atol=1e-6)
    assert top_k_stability(fitted.model, te, noise_level=0.0).min() == 1.0


def _synthetic_eval(n, dp_gap=0.0, cal_gap=0.0, seed=0):
    rng = np.random.default_rng(seed)
    group = rng.choice(["urban_proxy", "rural_proxy"], n)
    rural = group == "rural_proxy"
    p = np.clip(rng.uniform(0.6, 0.9, n) - rural * cal_gap, 0, 1)
    y = rng.binomial(1, np.clip(p + rural * cal_gap, 0, 1))
    approved = (rng.uniform(size=n) < (0.6 - rural * dp_gap)).astype(int)
    return pd.DataFrame({"region_proxy": group, "Y": y, "probability": p, "approved": approved})


def test_audit_is_quiet_without_disparity():
    assert audit(_synthetic_eval(20000))["verdict"] == "none"


def test_audit_flags_approval_gap():
    assert audit(_synthetic_eval(20000, dp_gap=0.10))["verdict"] == "disparity"


def test_audit_flags_underprediction_of_protected_group():
    assert audit(_synthetic_eval(20000, cal_gap=0.04))["verdict"] == "indirect"
