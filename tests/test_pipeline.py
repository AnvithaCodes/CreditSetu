"""Leakage controls, metrics and the served model (findings F4, F6, F10, F12, F16)."""
import numpy as np
import pandas as pd
import pytest

from src.metrics import (brier_skill, calibration_slope_intercept, expected_calibration_error,
                         block_bootstrap_ci, auc)
from src.pipeline import generate
from src.splits import assert_no_label_leakage, expanding_window_folds, temporal_train_test_split
from src.synthetic_generator import MONOTONE_DIRECTION


def test_embargo_removes_unobservable_labels():
    tr, te = temporal_train_test_split(generate(seed=1, n=6000))
    assert (tr["outcome_date"] <= te["application_date"].min()).all()


def test_leakage_assertion_can_actually_fail():
    tr, te = temporal_train_test_split(generate(seed=1, n=6000), embargo=False)
    with pytest.raises(AssertionError):
        assert_no_label_leakage(tr, te, embargo=True)


def test_crossfit_folds_are_past_only_and_embargoed():
    tr, _ = temporal_train_test_split(generate(seed=2, n=8000))
    for fit_idx, oof_idx in expanding_window_folds(tr):
        assert fit_idx.max() < oof_idx.min()
        assert (tr["outcome_date"].iloc[fit_idx] <= tr["application_date"].iloc[oof_idx[0]]).all()


def test_ece_counts_probability_one():
    assert expected_calibration_error(np.array([1, 1]), np.array([1.0, 1.0])) == 0
    assert expected_calibration_error(np.array([0]), np.array([1.0])) == 1


def test_brier_skill_of_constant_is_zero():
    y = np.array([0, 1, 1, 1, 0, 1])
    assert abs(brier_skill(y, np.full(6, y.mean()), y.mean())) < 1e-12


def test_calibration_slope_and_intercept_recover_truth():
    rng = np.random.default_rng(0)
    p = rng.uniform(0.2, 0.9, 40000)
    y = rng.binomial(1, p)
    slope, intercept = calibration_slope_intercept(y, p)
    assert abs(slope - 1) < 0.08 and abs(intercept) < 0.05


def test_block_bootstrap_ci_brackets_point():
    rng = np.random.default_rng(1)
    p = rng.uniform(0, 1, 3000); y = rng.binomial(1, p)
    ci = block_bootstrap_ci(auc, y, p, n_boot=100)
    assert ci["lo"] <= ci["value"] <= ci["hi"]


def test_shap_explains_the_served_model(fitted):
    """F12: contributions + base value must equal the served model's own margin."""
    m, te = fitted.model, fitted.test_df.iloc[:200]
    contribs, base = m.shap_values(te)
    assert np.allclose(contribs.sum(axis=1) + base, m.margin(te), atol=1e-4)


def test_calibration_is_strictly_monotone_in_raw_score(fitted):
    raw = np.linspace(0.5, 0.95, 200)
    cal = fitted.model.calibrator_.transform(raw)
    assert np.all(np.diff(cal) >= 0)
    assert len(np.unique(cal)) > 50          # centered isotonic, not a handful of plateaus


@pytest.mark.parametrize("feature", list(MONOTONE_DIRECTION))
def test_monotone_constraints_hold(fitted, feature):
    m = fitted.model
    row = fitted.test_df.iloc[[0]][m.features].copy()
    lo, hi = row[feature].iloc[0] * 0.5, row[feature].iloc[0] * 1.5
    grid = pd.concat([row] * 20, ignore_index=True)
    grid[feature] = np.linspace(lo, hi, 20)
    p = m.predict_proba(grid)
    steps = np.diff(p) * MONOTONE_DIRECTION[feature]
    assert np.all(steps >= -1e-9)


def test_policy_thresholds_split_applicants(fitted):
    mix = fitted.test_df["decision"].value_counts(normalize=True)
    assert mix.get("APPROVE", 0) < 0.9 and mix.get("REJECT", 0) > 0.03
    assert fitted.refer_threshold < fitted.approve_threshold
