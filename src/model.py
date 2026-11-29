"""
CreditSetu -- The served risk model

CreditModel = one regularised, monotone-constrained XGBoost base model + one calibrator
fit on time-aware out-of-fold scores (see calibrate.py). The same base model produces the
score and the SHAP explanation, so explanations describe the model that decided.

Model choice (team decision, option 1 of the verification note): XGBoost stays the model
under study on the strength of the real-data literature and exact TreeSHAP, but
regularised and with monotone constraints whose directions come from the generator
(documented as assumptions). Logistic regression is reported alongside it as the
transparent baseline -- on this near-linear synthetic world it sits at the ceiling, and we
report that as found (docs/CreditSetu_Model_Selection_Justification.pdf, Section 5).
"""

import hashlib
import json
from dataclasses import dataclass, field
from datetime import datetime, timezone
from itertools import product

import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.metrics import log_loss

from src.calibrate import make_calibrator
from src.splits import expanding_window_folds
from src.synthetic_generator import MODEL_FEATURES, MONOTONE_DIRECTION

# Fallback hyperparameters (the regularised setting from the verification note). The
# served model is tuned on a time-ordered validation slice INSIDE the training data; these
# are only used when tuning is switched off (fast tests, repeated-seed experiments).
DEFAULT_PARAMS = dict(n_estimators=200, max_depth=2, learning_rate=0.05, min_child_weight=40,
                      subsample=0.8, colsample_bytree=0.8, reg_lambda=5.0)

TUNING_GRID = dict(max_depth=[2, 3], learning_rate=[0.03, 0.06], n_estimators=[150, 300],
                   min_child_weight=[20, 60])


def _as_matrix(X, features):
    if isinstance(X, pd.DataFrame):
        return X[features].to_numpy(dtype=float)
    if isinstance(X, dict):
        return np.array([[float(X[f]) for f in features]])
    return np.asarray(X, dtype=float)


class CreditModel:
    def __init__(self, features=None, params=None, monotone=True, calibration="isotonic",
                 scheme="crossfit", cal_frac=0.35, n_blocks=5, random_state=0,
                 monotone_map=None, tuning_grid=None):
        self.features = list(features or MODEL_FEATURES)
        # Improving direction per feature. Synthetic world: read off the generator's
        # coefficient signs. Real datasets pass their own documented map (real_data.py).
        self.monotone_map = dict(monotone_map or MONOTONE_DIRECTION)
        # Grid for tune(); the default was sized for ~10-20k training rows. Small datasets
        # (e.g. German credit, ~700 rows) need smaller min_child_weight or trees cannot split.
        self.tuning_grid = dict(tuning_grid or TUNING_GRID)
        self.params = {**DEFAULT_PARAMS, **(params or {})}
        self.monotone = monotone
        self.calibration = calibration
        self.scheme = scheme
        self.cal_frac = cal_frac
        self.n_blocks = n_blocks
        self.random_state = random_state

    # --- construction -----------------------------------------------------------------
    def _new_base(self, params=None):
        p = {**self.params, **(params or {})}
        kwargs = dict(objective="binary:logistic", eval_metric="logloss", tree_method="hist",
                      random_state=self.random_state, n_jobs=1, **p)
        if self.monotone:
            mono = getattr(self, "monotone_map", MONOTONE_DIRECTION)
            kwargs["monotone_constraints"] = tuple(mono.get(f, 0) for f in self.features)
        return xgb.XGBClassifier(**kwargs)

    def tune(self, train_df, val_frac=0.2):
        """Pick hyperparameters by log loss on the LAST val_frac of the (time-sorted)
        training data, with the same label embargo. The test set is never touched."""
        if "application_date" in train_df:
            cut = int(len(train_df) * (1 - val_frac))
            fit_df, val_df = train_df.iloc[:cut], train_df.iloc[cut:]
            fit_df = fit_df[fit_df["outcome_date"] <= val_df["application_date"].min()]
        else:   # cross-sectional data: stratified random validation slice
            from sklearn.model_selection import train_test_split
            fit_df, val_df = train_test_split(train_df, test_size=val_frac, stratify=train_df["Y"],
                                              random_state=self.random_state)
        Xf, yf = _as_matrix(fit_df, self.features), fit_df["Y"].to_numpy()
        Xv, yv = _as_matrix(val_df, self.features), val_df["Y"].to_numpy()
        results = []
        grid = getattr(self, "tuning_grid", TUNING_GRID)
        keys = list(grid)
        for combo in product(*grid.values()):
            p = dict(zip(keys, combo))
            m = self._new_base(p).fit(Xf, yf)
            results.append((log_loss(yv, m.predict_proba(Xv)[:, 1]), p))
        results.sort(key=lambda r: r[0])
        self.params = {**self.params, **results[0][1]}
        self.tuning_log_ = [{"val_logloss": round(l, 5), **p} for l, p in results]
        return self

    def fit(self, train_df, tune=False):
        """
        train_df: time-sorted, embargoed training frame (from temporal_train_test_split).

        scheme="crossfit" (served default -- the locked design): expanding-window
        out-of-fold scores with a 180-day label embargo per fold, ONE calibrator fit on the
        OOF scores, ONE base model refit on the whole training set. That single base model
        is served and explained.

        scheme="holdout" (comparison arm): base model on the older (1 - cal_frac) of the
        training window, embargo, calibrator on the most recent cal_frac.

        scheme="kfold": for cross-sectional data with no application dates (the public
        real datasets in real_data.py). Stratified 5-fold out-of-fold scores, one calibrator,
        one base model refit on everything -- the same one-model design, minus the time axis.

        History, kept for the report: on v1's 24-month window the embargo left early folds
        with a few hundred rows and holdout looked necessary; on the 48-month preset both
        are feasible, so the locked cross-fitted design is used and holdout is reported
        alongside it in Experiment B.
        """
        if "application_date" in train_df:
            train_df = train_df.sort_values("application_date", kind="mergesort")
        # original index labels in fitting order, so OOF rows can be traced back to their
        # applicants (needed for group-aware recalibration in mitigation.py)
        orig_index = train_df.index.to_numpy()
        train_df = train_df.reset_index(drop=True)
        y_all = train_df["Y"].to_numpy()
        if self.scheme == "holdout":
            cut = int(len(train_df) * (1 - self.cal_frac))
            cal_df = train_df.iloc[cut:]
            fit_df = train_df.iloc[:cut]
            fit_df = fit_df[fit_df["outcome_date"] <= cal_df["application_date"].min()]
            if tune:
                self.tune(fit_df)
            Xf, yf = _as_matrix(fit_df, self.features), fit_df["Y"].to_numpy()
            self.base_ = self._new_base().fit(Xf, yf)
            self.oof_raw_ = self.base_.predict_proba(_as_matrix(cal_df, self.features))[:, 1]
            self.oof_y_ = cal_df["Y"].to_numpy()
            self.oof_index_ = orig_index[cal_df.index.to_numpy()]
            self.n_fit_, self.n_cal_ = int(len(fit_df)), int(len(cal_df))
        elif self.scheme == "crossfit":
            if tune:
                self.tune(train_df)
            X = _as_matrix(train_df, self.features)
            oof = np.full(len(train_df), np.nan)
            for fit_idx, oof_idx in expanding_window_folds(train_df, self.n_blocks):
                m = self._new_base().fit(X[fit_idx], y_all[fit_idx])
                oof[oof_idx] = m.predict_proba(X[oof_idx])[:, 1]
            has_oof = ~np.isnan(oof)
            self.oof_raw_, self.oof_y_ = oof[has_oof], y_all[has_oof]
            self.oof_index_ = orig_index[has_oof]
            self.base_ = self._new_base().fit(X, y_all)
            self.n_fit_, self.n_cal_ = int(len(train_df)), int(has_oof.sum())
        elif self.scheme == "kfold":
            from sklearn.model_selection import StratifiedKFold
            if tune:
                self.tune(train_df)
            X = _as_matrix(train_df, self.features)
            oof = np.full(len(train_df), np.nan)
            skf = StratifiedKFold(n_splits=self.n_blocks, shuffle=True, random_state=self.random_state)
            for fit_idx, oof_idx in skf.split(X, y_all):
                m = self._new_base().fit(X[fit_idx], y_all[fit_idx])
                oof[oof_idx] = m.predict_proba(X[oof_idx])[:, 1]
            self.oof_raw_, self.oof_y_, self.oof_index_ = oof, y_all, orig_index
            self.base_ = self._new_base().fit(X, y_all)
            self.n_fit_, self.n_cal_ = int(len(train_df)), int(len(train_df))
        else:
            raise ValueError("scheme must be 'holdout', 'crossfit' or 'kfold'")

        self.calibrator_ = make_calibrator(self.calibration).fit(self.oof_raw_, self.oof_y_)
        self.oof_calibrated_ = self.calibrator_.transform(self.oof_raw_)
        self.booster_ = self.base_.get_booster()
        self.train_base_rate_ = float(y_all.mean())
        self.n_train_ = int(len(y_all))
        return self

    # --- inference ------------------------------------------------------------------------
    def predict_raw(self, X):
        return self.base_.predict_proba(_as_matrix(X, self.features))[:, 1]

    def predict_proba(self, X):
        """Calibrated P(repay)."""
        return np.clip(self.calibrator_.transform(self.predict_raw(X)), 0.0, 1.0)

    def predict_one(self, applicant: dict) -> float:
        return float(self.predict_proba(applicant)[0])

    def shap_values(self, X):
        """Exact TreeSHAP (XGBoost pred_contribs) of the served base model, in LOG-ODDS of
        the uncalibrated margin. Returns (contribs[n, n_features], base_value[n])."""
        dm = xgb.DMatrix(_as_matrix(X, self.features))
        c = self.booster_.predict(dm, pred_contribs=True)
        return c[:, :-1], c[:, -1]

    def margin(self, X):
        dm = xgb.DMatrix(_as_matrix(X, self.features))
        return self.booster_.predict(dm, output_margin=True)

    def fingerprint(self):
        blob = json.dumps({"features": self.features, "params": self.params,
                           "monotone": self.monotone, "calibration": self.calibration,
                           "scheme": self.scheme, "cal_frac": self.cal_frac},
                          sort_keys=True)
        return hashlib.sha1(blob.encode()).hexdigest()[:8]


@dataclass
class ModelBundle:
    """Everything the API needs to score, decide, explain and reproduce a decision."""
    model: CreditModel
    approve_threshold: float
    refer_threshold: float
    version: str
    trained_at: str
    generation_params: dict
    test_metrics: dict = field(default_factory=dict)
    threshold_sensitivity: list = field(default_factory=list)
    reliability: dict = field(default_factory=dict)
    samples: list = field(default_factory=list)
    # 2-D PCA similarity map of the training applicants (src/constellation.py). Bundles
    # pickled before it existed lack the attribute: read it with
    # getattr(bundle, "constellation", None) or {}.
    constellation: dict = field(default_factory=dict)


def make_version(model: CreditModel, generation_params: dict) -> str:
    gen = hashlib.sha1(json.dumps(generation_params, sort_keys=True, default=str).encode()).hexdigest()[:6]
    return f"cs-v2-{model.calibration}-{model.scheme}-{model.fingerprint()}-{gen}"


def utc_now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")
