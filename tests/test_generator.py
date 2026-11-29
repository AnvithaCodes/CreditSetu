"""Phase 1 generator: v1 guarantees still hold, v2 mechanisms do what they claim."""
from datetime import timedelta

import numpy as np
import pandas as pd

from src.synthetic_generator import (GENERATION_WINDOW_START, MODEL_FEATURES, CONTROL_FEATURES,
                                     generate_synthetic_applicants)


def test_defaults_reproduce_v1_shape_and_base_rate():
    df = generate_synthetic_applicants(20000, seed=1)
    assert df["censored"].mean() == 0
    assert abs((df["Y"] == 0).mean() - 0.22) < 0.015


def test_censoring_engages_with_early_cutoff():
    df = generate_synthetic_applicants(5000, seed=1, cutoff=GENERATION_WINDOW_START + timedelta(days=400))
    assert df["censored"].mean() > 0.3
    assert df.loc[df["censored"], "Y"].isna().all()


def test_temporal_ordering_is_structural():
    df = generate_synthetic_applicants(2000, seed=2)
    assert (df["outcome_date"] > df["application_date"]).all()


def test_noise_controls_are_not_model_features():
    assert not set(CONTROL_FEATURES) & set(MODEL_FEATURES)
    assert "age" not in MODEL_FEATURES and "region_proxy" not in MODEL_FEATURES


def test_drift_makes_default_rate_rise_over_time():
    df = generate_synthetic_applicants(60000, seed=3, window_days=1460, temporal_drift=0.25)
    year = pd.to_datetime(df["application_date"]).dt.year
    rates = (1 - df.groupby(year)["Y"].mean()).to_numpy()
    assert rates[-1] - rates[0] > 0.03


def test_scenario_2_equal_true_repayment_but_shifted_features():
    df = generate_synthetic_applicants(80000, seed=4, disparity_scenario=2)
    g = df.groupby("region_proxy")
    assert abs(g["p_repay_true"].mean().diff().iloc[-1]) < 0.01
    assert g["transaction_frequency"].mean()["rural_proxy"] > g["transaction_frequency"].mean()["urban_proxy"] + 5


def test_scenario_3_real_outcome_gap():
    df = generate_synthetic_applicants(80000, seed=5, disparity_scenario=3)
    m = df.groupby("region_proxy")["p_repay_true"].mean()
    assert m["urban_proxy"] - m["rural_proxy"] > 0.015


def test_scenario_4_measurement_bias_only():
    df = generate_synthetic_applicants(80000, seed=6, disparity_scenario=4)
    g = df.groupby("region_proxy")
    assert abs(g["p_repay_true"].mean().diff().iloc[-1]) < 0.01           # same true risk
    assert g["digital_engagement_score"].mean()["rural_proxy"] < 0.35       # but recorded lower


def test_negative_controls_independent_of_outcome():
    df = generate_synthetic_applicants(40000, seed=8)
    for c in CONTROL_FEATURES:
        assert abs(np.corrcoef(df[c], df["Y"])[0, 1]) < 0.02
