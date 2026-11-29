"""
CreditSetu -- Evaluation metrics with uncertainty

Ranking:      AUC-ROC, KS statistic
Probability:  Brier, Brier skill vs a constant (base-rate) predictor, ECE (right edge
              included -- v1 dropped p == 1.0, finding F16), calibration slope and
              calibration-in-the-large (Module 2 asks for both; v1 computed neither, F10)
Uncertainty:  moving-block bootstrap over the time-ordered test set (deep-dive Section 8:
              resampling must respect temporal dependence, so not an iid bootstrap).
"""

import numpy as np
from scipy.stats import ks_2samp
from sklearn.metrics import roc_auc_score, brier_score_loss

EPS = 1e-6


def ks_statistic(y_true, y_prob):
    y_true, y_prob = np.asarray(y_true), np.asarray(y_prob)
    return float(ks_2samp(y_prob[y_true == 1], y_prob[y_true == 0]).statistic)


def auc(y_true, y_prob):
    return float(roc_auc_score(y_true, y_prob))


def brier(y_true, y_prob):
    return float(brier_score_loss(y_true, y_prob))


def brier_skill(y_true, y_prob, reference_rate):
    """1 - Brier(model) / Brier(constant predictor at reference_rate). 0 = no better than
    always predicting the (training) base rate; this is the number ECE alone hides."""
    y_true = np.asarray(y_true, dtype=float)
    ref = brier_score_loss(y_true, np.full_like(y_true, reference_rate))
    return float(1 - brier(y_true, y_prob) / ref)


def expected_calibration_error(y_true, y_prob, n_bins=10):
    """Equal-width ECE; the last bin is closed on the right so p == 1.0 is counted."""
    y_true, y_prob = np.asarray(y_true, float), np.asarray(y_prob, float)
    bins = np.linspace(0.0, 1.0, n_bins + 1)
    binids = np.clip(np.digitize(y_prob, bins[1:-1], right=False), 0, n_bins - 1)
    ece = 0.0
    for i in range(n_bins):
        mask = binids == i
        if mask.any():
            ece += abs(y_prob[mask].mean() - y_true[mask].mean()) * mask.sum()
    return float(ece / len(y_prob))


def _logit(p):
    p = np.clip(np.asarray(p, float), EPS, 1 - EPS)
    return np.log(p / (1 - p))


def _logistic_fit(x, y, offset=None, fit_slope=True, iters=50):
    """Tiny Newton-Raphson logistic regression: y ~ a + b*x (+ offset). Unpenalised."""
    offset = np.zeros_like(x) if offset is None else offset
    X = np.column_stack([np.ones_like(x), x]) if fit_slope else np.ones((len(x), 1))
    beta = np.zeros(X.shape[1])
    for _ in range(iters):
        eta = X @ beta + offset
        mu = 1 / (1 + np.exp(-eta))
        W = mu * (1 - mu) + 1e-12
        grad = X.T @ (y - mu)
        H = X.T @ (X * W[:, None])
        step = np.linalg.solve(H + 1e-9 * np.eye(len(beta)), grad)
        beta += step
        if np.max(np.abs(step)) < 1e-8:
            break
    return beta


def calibration_slope_intercept(y_true, y_prob):
    """
    slope:     b in logit(P(Y=1)) = a + b * logit(p). 1 is ideal; < 1 means predictions
               are too extreme, > 1 too timid.
    intercept: calibration-in-the-large -- a in logit(P(Y=1)) = a + logit(p) (slope fixed
               at 1). 0 is ideal; > 0 means the model under-predicts repayment on average.
    """
    y = np.asarray(y_true, float)
    lp = _logit(y_prob)
    slope = _logistic_fit(lp, y)[1]
    intercept = _logistic_fit(lp, y, offset=lp, fit_slope=False)[0]
    return float(slope), float(intercept)


def all_metrics(y_true, y_prob, reference_rate):
    slope, intercept = calibration_slope_intercept(y_true, y_prob)
    return {
        "auc": auc(y_true, y_prob),
        "ks": ks_statistic(y_true, y_prob),
        "brier": brier(y_true, y_prob),
        "brier_skill": brier_skill(y_true, y_prob, reference_rate),
        "ece": expected_calibration_error(y_true, y_prob),
        "cal_slope": slope,
        "cal_intercept": intercept,
    }


def block_bootstrap_indices(n, n_boot=500, block_size=None, seed=0):
    """Moving-block bootstrap indices for a time-ordered sample of length n."""
    rng = np.random.default_rng(seed)
    block_size = block_size or max(1, n // 30)
    n_blocks = int(np.ceil(n / block_size))
    starts_max = n - block_size + 1
    for _ in range(n_boot):
        starts = rng.integers(0, starts_max, size=n_blocks)
        idx = (starts[:, None] + np.arange(block_size)[None, :]).ravel()[:n]
        yield idx


def block_bootstrap_ci(metric_fn, *arrays, n_boot=500, alpha=0.05, seed=0, block_size=None):
    """Point estimate and percentile CI of metric_fn(*arrays) under a moving-block
    bootstrap. Arrays must already be in time order. Returns dict(value, lo, hi)."""
    arrays = [np.asarray(a) for a in arrays]
    point = metric_fn(*arrays)
    stats = []
    for idx in block_bootstrap_indices(len(arrays[0]), n_boot, block_size, seed):
        try:
            stats.append(metric_fn(*[a[idx] for a in arrays]))
        except ValueError:      # e.g. a resample with a single class
            continue
    lo, hi = np.quantile(stats, [alpha / 2, 1 - alpha / 2])
    return {"value": float(point), "lo": float(lo), "hi": float(hi)}


def mean_sd(values):
    v = np.asarray(values, float)
    return {"mean": float(v.mean()), "sd": float(v.std(ddof=1)) if len(v) > 1 else 0.0,
            "n": int(len(v))}


def paired_diff(a, b, alpha=0.05):
    """
    Paired comparison over seeds (same seed = same data for both arms): mean of a - b, its
    t-based (1 - alpha) CI, how many seeds a beat b, and a two-sided sign-test p-value.
    'A is better than B' is only claimed when the CI excludes 0 -- a higher mean alone is
    not evidence (v1's 'XGBoost outperforms' claim failed exactly this test, F1).
    """
    from scipy.stats import t, binomtest
    d = np.asarray(a, float) - np.asarray(b, float)
    n = len(d)
    mean = float(d.mean())
    if n > 1 and d.std(ddof=1) > 0:
        half = float(t.ppf(1 - alpha / 2, n - 1) * d.std(ddof=1) / np.sqrt(n))
    else:
        half = 0.0
    wins = int((d > 0).sum())
    nonzero = int((d != 0).sum())
    p_sign = float(binomtest(wins, nonzero, 0.5).pvalue) if nonzero else 1.0
    return {"mean_diff": mean, "lo": mean - half, "hi": mean + half, "wins": wins, "n": n,
            "sign_test_p": p_sign, "ci_excludes_zero": bool(mean - half > 0 or mean + half < 0)}


def bootstrap_mean_ci(values, n_boot=2000, alpha=0.05, seed=0):
    """Percentile CI for a mean over independent units (e.g. per-seed estimates)."""
    v = np.asarray(values, float)
    rng = np.random.default_rng(seed)
    boots = [rng.choice(v, len(v)).mean() for _ in range(n_boot)]
    return {"value": float(v.mean()), "lo": float(np.quantile(boots, alpha / 2)),
            "hi": float(np.quantile(boots, 1 - alpha / 2)), "n": int(len(v))}
