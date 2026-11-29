"""
CreditSetu -- One pipeline, used everywhere

generate -> leakage-controlled split -> fit (model + calibrator) -> decision policy -> score
the held-out set. The served model (train.py), every experiment (experiments.py) and the
tests all go through these functions, so no experiment quietly uses a different pipeline
from the one being demonstrated.
"""

from dataclasses import dataclass

import numpy as np
import pandas as pd

from src import config
from src.decision import decide_many, thresholds_from_quantiles, APPROVE
from src.model import CreditModel
from src.splits import temporal_train_test_split
from src.synthetic_generator import generate_synthetic_applicants


def generate(seed=config.TRAIN_SEED, n=config.TRAIN_N, signal_strength=config.SIGNAL_STRENGTH,
             regime="A", disparity_scenario=None, preset=True, **overrides):
    kwargs = dict(config.GENERATOR_PRESET) if preset else {}
    kwargs.update(overrides)
    return generate_synthetic_applicants(n, regime=regime, signal_strength=signal_strength,
                                         seed=seed, disparity_scenario=disparity_scenario,
                                         **kwargs)


def policy_thresholds(model, train_df, approve_q=config.APPROVE_QUANTILE,
                      refer_q=config.REFER_QUANTILE):
    """Quantile thresholds over the SERVED model's scores on the training applicants.
    Label-free: a capacity-style policy ('approve the top 60%'), disclosed as illustrative."""
    if config.APPROVE_THRESHOLD_OVERRIDE and config.REFER_THRESHOLD_OVERRIDE:
        return float(config.APPROVE_THRESHOLD_OVERRIDE), float(config.REFER_THRESHOLD_OVERRIDE)
    return thresholds_from_quantiles(model.predict_proba(train_df), approve_q, refer_q)


@dataclass
class Fitted:
    model: CreditModel
    approve_threshold: float
    refer_threshold: float
    train_df: pd.DataFrame
    test_df: pd.DataFrame       # with probability / raw_probability / decision / approved


def fit_and_score(df, tune=False, test_size=0.3, **model_kwargs):
    train_df, test_df = temporal_train_test_split(df, test_size=test_size)
    model = CreditModel(**model_kwargs).fit(train_df, tune=tune)
    a, r = policy_thresholds(model, train_df)
    test_df = score_frame(model, test_df, a, r)
    return Fitted(model, a, r, train_df, test_df)


def score_frame(model, df, approve_threshold, refer_threshold):
    df = df.copy()
    df["probability"] = model.predict_proba(df)
    df["raw_probability"] = model.predict_raw(df)
    df["decision"] = decide_many(df["probability"], approve_threshold, refer_threshold)
    df["approved"] = (df["decision"] == APPROVE).astype(int)
    return df
