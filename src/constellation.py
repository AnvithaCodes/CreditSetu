"""
CreditSetu -- Constellation: a 2-D similarity map of the training applicants

    similarity map, not a risk map

A 2-D PCA of the 7 standardised model features, fit on the TRAINING data only, plus a
fixed, seeded sample of training applicants projected onto it. Two points that sit close
together had similar INPUTS; the axes are principal components of the inputs and carry no
risk meaning, and distance on the map is not a score. Each sampled point carries the
served model's calibrated P(repay) and the policy band only so an officer can see that
similar inputs can land in different bands.

Nearest neighbours are found in the FULL standardised 7-D space (the 2-D projection
discards information and would make neighbours look closer than they are).

Point ids are an HMAC-SHA256 of the row's position under a random secret (`id_key`) drawn
at training time. The key stays in the model bundle and is never served, so an id cannot
be mapped back to a training row by hashing candidate positions. What ids do NOT hide:
each neighbour's feature deltas reveal that sampled row's raw inputs (applicant + delta).
That is acceptable here only because every training row is synthetic; do not serve
neighbours unchanged for a model trained on real people.

numpy only -- no new dependency.
"""

import hashlib
import hmac
import secrets

import numpy as np

from src.decision import decide
from src.synthetic_generator import FEATURE_LABELS, MODEL_FEATURES

NOTE = "similarity map, not a risk map"


def _anon_id(id_key: str, position: int) -> str:
    """Keyed, non-reversible id for a training row (the key is never served)."""
    digest = hmac.new(bytes.fromhex(id_key), str(position).encode(), hashlib.sha256).hexdigest()
    return "n" + digest[:10]


def _standardise(constellation, X):
    mean = np.asarray(constellation["mean"], dtype=float)
    scale = np.asarray(constellation["scale"], dtype=float)
    return (np.asarray(X, dtype=float) - mean) / scale


def _vector(constellation, features: dict):
    return np.array([float(features[f]) for f in constellation["features"]], dtype=float)


def fit_constellation(model, train_df, approve_threshold, refer_threshold, n_sample=600, seed=0,
                      id_key: str | None = None) -> dict:
    """Fit the 2-D PCA on the training frame and project a seeded sample of its rows.

    `id_key` (hex) keys the point ids; a fresh random key is drawn when omitted, so ids are
    stable within one bundle but unlinkable to row positions. Pass a key for reproducible ids.
    """
    id_key = id_key or secrets.token_hex(16)
    features = list(MODEL_FEATURES)
    X = train_df[features].to_numpy(dtype=float)
    mean = X.mean(axis=0)
    scale = X.std(axis=0, ddof=0)
    scale = np.where(scale == 0, 1.0, scale)
    Z = (X - mean) / scale

    # PCA via SVD of the standardised (hence centred) training matrix.
    _, s, vt = np.linalg.svd(Z, full_matrices=False)
    components = vt[:2].copy()
    # Deterministic sign: the largest-|loading| entry of each component is positive.
    for i in range(components.shape[0]):
        if components[i, np.argmax(np.abs(components[i]))] < 0:
            components[i] = -components[i]
    var = s ** 2
    evr = var[:2] / var.sum() if var.sum() > 0 else np.zeros(2)

    n = len(train_df)
    k = min(int(n_sample), n)
    positions = np.sort(np.random.default_rng(seed).choice(n, size=k, replace=False))
    Xs = X[positions]
    xy = ((Xs - mean) / scale) @ components.T
    p = model.predict_proba(train_df.iloc[positions])

    sample = [{"id": _anon_id(id_key, int(pos)),
               "x": round(float(xy[j, 0]), 6), "y": round(float(xy[j, 1]), 6),
               "p": float(p[j]), "band": decide(float(p[j]), approve_threshold, refer_threshold)}
              for j, pos in enumerate(positions)]

    return {
        "note": NOTE,
        "features": features,
        "mean": [float(v) for v in mean],
        "scale": [float(v) for v in scale],
        "components": [[float(v) for v in row] for row in components],
        "explained_variance_ratio": [float(v) for v in evr],
        "n_train": int(n),
        "n_sample": int(k),
        "seed": int(seed),
        "id_key": id_key,          # secret: never served, never written to the model card
        "sample": sample,
        "sample_features": [[float(v) for v in row] for row in Xs],
    }


def metadata(constellation: dict) -> dict:
    """Projection metadata only (no points) -- what goes in the model card."""
    return {k: constellation[k] for k in ("features", "mean", "scale", "components",
                                          "explained_variance_ratio", "n_sample", "n_train")} | {"note": NOTE}


def project(constellation: dict, features: dict) -> list:
    """[x, y] of one applicant on the map (rounded to 6 dp)."""
    z = _standardise(constellation, _vector(constellation, features))
    xy = z @ np.asarray(constellation["components"], dtype=float).T
    return [round(float(xy[0]), 6), round(float(xy[1]), 6)]


def nearest(constellation: dict, features: dict, k: int = 5) -> list:
    """The k sampled training applicants closest in the FULL standardised 7-D space,
    sorted by distance (ties broken by id), with raw-unit feature deltas
    (delta = neighbour - applicant)."""
    names = constellation["features"]
    x = _vector(constellation, features)
    S = np.asarray(constellation["sample_features"], dtype=float)
    d = np.sqrt((((_standardise(constellation, S) - _standardise(constellation, x)) ** 2).sum(axis=1)))
    sample = constellation["sample"]
    order = sorted(range(len(sample)), key=lambda i: (float(d[i]), sample[i]["id"]))[:k]
    out = []
    for i in order:
        pt = sample[i]
        out.append({
            "id": pt["id"], "distance": round(float(d[i]), 6),
            "x": pt["x"], "y": pt["y"], "p": pt["p"], "band": pt["band"],
            "deltas": [{"feature": f, "label": FEATURE_LABELS[f][0],
                        "applicant": float(x[j]), "neighbour": float(S[i, j]),
                        "delta": round(float(S[i, j] - x[j]), 6)}
                       for j, f in enumerate(names)],
        })
    return out
