"""
CreditSetu -- Time-aware cross-fitted calibration (Phase 4, v2)

v1 used CalibratedClassifierCV(cv=5): ordinary stratified k-fold (not time-aware, F4),
which also left FIVE fold models inside the wrapper, so SHAP explained a different model
from the one that scored (F12). v2 cross-fits by hand:

  1. expanding-window folds with a label embargo produce out-of-fold (OOF) raw scores
     for every training row after the first block (splits.expanding_window_folds),
  2. ONE calibrator (isotonic or Platt) is fit on those OOF scores,
  3. ONE base model is refit on the full training set; that single model is served AND
     explained, and the calibrator maps its raw score to P(repay).

Known caveat (documented, standard for cross-fitting): the final base model sees more data
than any fold model, so its raw-score distribution is slightly wider than the OOF scores
the calibrator learned from.
"""

import numpy as np
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression

from src.metrics import _logit


class IdentityCalibrator:
    name = "none"

    def fit(self, raw, y):
        return self

    def transform(self, raw):
        return np.asarray(raw, float)


class IsotonicCalibrator:
    """
    Centered isotonic regression (Oron & Flournoy, 2017): fit ordinary isotonic
    regression, then replace each constant block by a point at the block's mean raw score
    and interpolate linearly between those points.

    Why not plain isotonic: on this weak-signal data plain isotonic collapses the served
    scores into ~40 plateaus. Applicants inside a plateau become indistinguishable, which
    (a) costs ranking (AUC drops), (b) made quantile thresholds collapse onto one plateau
    (86% approved, Refer empty), and (c) flattened the small between-group differences the
    fairness audit must detect. CIR keeps the isotonic fit's calibration but is strictly
    increasing, so the base model's ranking survives calibration.
    """
    name = "isotonic"

    def fit(self, raw, y):
        raw, y = np.asarray(raw, float), np.asarray(y, float)
        iso = IsotonicRegression(out_of_bounds="clip", y_min=0.0, y_max=1.0).fit(raw, y)
        fitted = iso.predict(raw)
        order = np.argsort(raw, kind="mergesort")
        r, f = raw[order], fitted[order]
        # block boundaries = where the fitted value changes
        starts = np.r_[0, np.flatnonzero(np.diff(f) > 0) + 1]
        ends = np.r_[starts[1:], len(f)]
        self.x_ = np.array([r[s:e].mean() for s, e in zip(starts, ends)])
        self.y_ = np.array([f[s] for s in starts])
        if len(self.x_) == 1:                      # degenerate: constant predictor
            self.x_ = np.array([r.min(), r.max()])
            self.y_ = np.repeat(self.y_[0], 2)
        return self

    def transform(self, raw):
        return np.interp(np.asarray(raw, float), self.x_, self.y_)


class PlattCalibrator:
    name = "platt"

    def fit(self, raw, y):
        self.lr_ = LogisticRegression(C=1e6, max_iter=1000)
        self.lr_.fit(_logit(raw).reshape(-1, 1), np.asarray(y, int))
        return self

    def transform(self, raw):
        return self.lr_.predict_proba(_logit(raw).reshape(-1, 1))[:, 1]


CALIBRATORS = {"none": IdentityCalibrator, "isotonic": IsotonicCalibrator, "platt": PlattCalibrator}


def make_calibrator(method):
    if method not in CALIBRATORS:
        raise ValueError(f"calibration must be one of {list(CALIBRATORS)}")
    return CALIBRATORS[method]()
