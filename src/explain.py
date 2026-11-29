"""
CreditSetu -- Explainability (Phase 5, v2)

Per-decision attribution = exact TreeSHAP (XGBoost pred_contribs) of the ONE base model the
API serves. v1 explained calibrated_classifiers_[0], one of five fold models, which
disagreed with the reported score by up to 25 points (finding F12).

UNITS: SHAP values are in log-odds of the base model's raw margin, before calibration.
Calibration is monotone, so signs and rankings carry over to P(repay), but magnitudes are
NOT probability points. The API and dashboard label this explicitly.

Top-k Stability (deep-dive Section 8, locked definition, finding F13):
    Stability_k(x) = mean over perturbations x' of |TopK(x) ∩ TopK(x')| / k
perturbing ACTIONABLE features only, each by Uniform(-r, +r) * (its documented range),
clipped to bounds, with a fixed seed. r (the perturbation range) is always reported next
to the value -- stability means nothing without "how small is small".
"""

import numpy as np
import pandas as pd

from src.synthetic_generator import (FEATURE_META, FEATURE_LABELS, MODEL_FEATURES,
                                     ACTIONABLE_FEATURES, MONOTONE_DIRECTION)

SHAP_UNITS = "log-odds (raw model margin, before calibration)"

# Plain-language phrasing for the applicant view: (helps, hurts)
REASON_TEXT = {
    "recharge_interval_cv": ("Your mobile recharges happen at regular intervals",
                             "Your mobile recharges are irregular"),
    "transaction_frequency": ("You make digital transactions frequently",
                              "You make few digital transactions per month"),
    "transaction_amount_stability": ("Your transaction amounts are consistent",
                                     "Your transaction amounts vary a lot"),
    "inventory_turnover_sim": ("Your stock turns over quickly",
                               "Your stock turns over slowly"),
    "digital_engagement_score": ("You use digital financial services actively",
                                 "You use digital financial services rarely"),
    "loan_amount_requested": ("The amount requested is modest for your profile",
                              "The amount requested is large for your profile"),
    "business_vintage_months": ("Your business has been running for a good while",
                                "Your business is relatively new"),
}


def explain(model, applicant: dict):
    """Ordered attribution for one applicant from the served model."""
    row = pd.DataFrame([applicant])[model.features]
    contribs, base = model.shap_values(row)
    contribs, base = contribs[0], float(base[0])
    total_abs = float(np.abs(contribs).sum()) or 1.0
    items = []
    for f, v in zip(model.features, contribs):
        helps = v >= 0
        items.append({
            "feature": f,
            "label": FEATURE_LABELS[f][0],
            "unit": FEATURE_LABELS[f][1],
            "value": float(row[f].iloc[0]),
            "shap": float(v),
            "share": float(abs(v) / total_abs),
            "effect": "raises" if helps else "lowers",
            "reason": REASON_TEXT[f][0 if helps else 1],
            # Stable i18n key + interpolation params; `reason` stays for back-compat.
            "reason_key": f"reason.{f}.{'helps' if helps else 'hurts'}",
            "params": {"value": float(row[f].iloc[0])},
        })
    items.sort(key=lambda d: abs(d["shap"]), reverse=True)
    return {
        "units": SHAP_UNITS,
        "base_value": base,
        "margin": float(base + contribs.sum()),
        "raw_probability": float(model.predict_raw(row)[0]),
        "contributions": items,
    }


def _perturb(X, rng, noise_level, features, perturb_features, meta=FEATURE_META):
    Xp = X.copy()
    for j, f in enumerate(features):
        if f not in perturb_features:
            continue
        lo, hi = meta[f]["min"], meta[f]["max"]
        Xp[:, j] = np.clip(Xp[:, j] + rng.uniform(-1, 1, len(Xp)) * noise_level * (hi - lo), lo, hi)
    return Xp


def top_k_stability(model, X, k=3, n_perturb=50, noise_level=0.05,
                    perturb_features=None, seed=0, meta=FEATURE_META):
    """
    X: DataFrame (or dict for one applicant). Returns per-applicant stability array.
    Vectorised: all perturbations of all applicants go through the booster in one call.
    """
    if isinstance(X, dict):
        X = pd.DataFrame([X])
    perturb_features = set(perturb_features or ACTIONABLE_FEATURES)
    feats = model.features
    Xm = X[feats].to_numpy(float)
    rng = np.random.default_rng(seed)

    base_contrib, _ = model.shap_values(Xm)
    base_top = np.argsort(-np.abs(base_contrib), axis=1)[:, :k]

    reps = np.repeat(Xm, n_perturb, axis=0)
    pert = _perturb(reps, rng, noise_level, feats, perturb_features, meta)
    pc, _ = model.shap_values(pert)
    pert_top = np.argsort(-np.abs(pc), axis=1)[:, :k].reshape(len(Xm), n_perturb, k)

    overlap = np.zeros((len(Xm), n_perturb))
    for i in range(len(Xm)):
        b = set(base_top[i])
        overlap[i] = [len(b.intersection(row)) / k for row in pert_top[i]]
    return overlap.mean(axis=1)


def negative_control_report(model, X, y, control_features, n_repeats=10, seed=0, k=3):
    """
    For a model trained WITH the negative-control columns (Experiment E only):
      - permutation importance (drop in AUC on held-out data; gain importance rewards
        overfitting, F2) for every feature,
      - how often a control feature lands in an applicant's top-k SHAP set, vs. the
        chance rate if all features were exchangeable.
    """
    from sklearn.metrics import roc_auc_score
    rng = np.random.default_rng(seed)
    Xm = X[model.features].to_numpy(float)
    base_auc = roc_auc_score(y, model.predict_raw(Xm))
    perm = {}
    for j, f in enumerate(model.features):
        drops = []
        for _ in range(n_repeats):
            Xp = Xm.copy()
            Xp[:, j] = rng.permutation(Xp[:, j])
            drops.append(base_auc - roc_auc_score(y, model.predict_raw(Xp)))
        perm[f] = {"mean": float(np.mean(drops)), "sd": float(np.std(drops, ddof=1))}
    contrib, _ = model.shap_values(Xm)
    top = np.argsort(-np.abs(contrib), axis=1)[:, :k]
    ctrl_idx = [model.features.index(c) for c in control_features]
    in_top = np.isin(top, ctrl_idx).any(axis=1).mean()
    p = len(model.features)
    chance = 1 - np.prod([(p - len(ctrl_idx) - i) / (p - i) for i in range(k)])
    real = [f for f in model.features if f not in control_features]
    return {
        "permutation_importance": perm,
        "control_share_of_importance": float(
            sum(max(perm[c]["mean"], 0) for c in control_features)
            / max(1e-12, sum(max(v["mean"], 0) for v in perm.values()))),
        "control_in_topk_rate": float(in_top),
        "control_in_topk_chance": float(chance),
        "min_real_feature_importance": float(min(perm[f]["mean"] for f in real)),
        "max_control_importance": float(max(perm[c]["mean"] for c in control_features)),
        "k": k,
    }


__all__ = ["explain", "top_k_stability", "negative_control_report", "SHAP_UNITS",
           "MODEL_FEATURES", "MONOTONE_DIRECTION"]
