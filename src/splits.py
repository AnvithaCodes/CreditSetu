"""
CreditSetu -- Leakage-controlled temporal splitting (Phase 2, v2)

v1 sorted by application_date and sliced, then asserted the order -- an assertion that
could not fail. It also let 35% of training rows carry outcomes that would not yet be
observable when the first test application arrived (finding F6). v2:

  * drops censored rows (outcome not yet known at generation time),
  * splits chronologically on application_date,
  * EMBARGOES (purges) every training row whose outcome_date falls after the first test
    application -- in real life that label would not exist yet at prediction time,
  * asserts on outcome_date, which is the check that can actually fail.

expanding_window_folds() applies the same rule inside the training set for time-aware
cross-fitted calibration (F4).
"""

import numpy as np
import pandas as pd


def temporal_train_test_split(df, test_size=0.3, embargo=True):
    """Chronological split with a label embargo. Returns (train_df, test_df)."""
    df = df[~df["censored"]].copy()
    df = df.sort_values("application_date", kind="mergesort").reset_index(drop=True)

    split_idx = int(len(df) * (1 - test_size))
    train_df = df.iloc[:split_idx]
    test_df = df.iloc[split_idx:]
    first_test_app = test_df["application_date"].min()

    if embargo:
        train_df = train_df[train_df["outcome_date"] <= first_test_app]

    assert_no_label_leakage(train_df, test_df, embargo=embargo)
    return train_df.reset_index(drop=True), test_df.reset_index(drop=True)


def assert_no_label_leakage(train_df, test_df, embargo=True):
    """Every training label must have been observable before the first test application."""
    first_test_app = test_df["application_date"].min()
    if train_df["application_date"].max() > first_test_app:
        raise AssertionError("Leakage: a training application is dated after the test period starts")
    if embargo and (train_df["outcome_date"] > first_test_app).any():
        n = int((train_df["outcome_date"] > first_test_app).sum())
        raise AssertionError(f"Leakage: {n} training outcomes were not yet observable "
                             f"at the first test application ({first_test_app:%Y-%m-%d})")


def random_train_test_split(df, test_size=0.3, seed=0):
    """Shuffled split -- used ONLY as the comparison arm of the F11 check."""
    df = df[~df["censored"]].copy()
    idx = np.random.default_rng(seed).permutation(len(df))
    cut = int(len(df) * (1 - test_size))
    return df.iloc[idx[:cut]].reset_index(drop=True), df.iloc[idx[cut:]].reset_index(drop=True)


def expanding_window_folds(train_df, n_blocks=5):
    """
    Yields (fit_idx, oof_idx) for time-aware cross-fitting. train_df must be sorted by
    application_date. The data is cut into n_blocks contiguous blocks; for block k >= 1 the
    model is fit on blocks 0..k-1 MINUS any row whose outcome was not yet observable when
    block k starts, and predicts block k. Block 0 has no past and gets no OOF prediction.
    """
    dates = pd.to_datetime(train_df["application_date"]).values
    if not np.all(dates[:-1] <= dates[1:]):
        raise ValueError("train_df must be sorted by application_date")
    outcome = pd.to_datetime(train_df["outcome_date"]).values
    bounds = np.linspace(0, len(train_df), n_blocks + 1).astype(int)
    for k in range(1, n_blocks):
        start, end = bounds[k], bounds[k + 1]
        block_start_date = dates[start]
        past = np.arange(0, start)
        fit_idx = past[outcome[past] <= block_start_date]
        if len(fit_idx) < 50:
            continue
        yield fit_idx, np.arange(start, end)
