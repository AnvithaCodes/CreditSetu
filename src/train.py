"""
CreditSetu -- Train the served model bundle

    python -m src.train

Generates the locked synthetic world (config.GENERATOR_PRESET, medium signal), applies the
embargoed chronological split, tunes on a time-ordered validation slice INSIDE the training
data, fits the cross-fitted calibrator, derives illustrative policy thresholds, evaluates
on the held-out future with block-bootstrap CIs, and writes:

    models/creditsetu_model.joblib   (ModelBundle -- what the API loads)
    outputs/model_card.json          (human-readable summary served at /api/model-card)

The bundle also carries the constellation (src/constellation.py): a 2-D PCA of the
standardised training features plus a seeded 600-point sample -- a similarity map, not a
risk map.
"""

import json

import joblib
import numpy as np

from src import config
from src.constellation import fit_constellation, metadata as constellation_metadata
from src.decision import threshold_sensitivity, APPROVE, REFER, REJECT
from src.metrics import all_metrics, block_bootstrap_ci, auc, brier_skill, calibration_slope_intercept, expected_calibration_error
from src.model import ModelBundle, make_version, utc_now_iso
from src.pipeline import generate, fit_and_score
from src.platform_release import build_platform_release
from src.recourse_engine import find_recourse, FOUND, INFEASIBLE
from src.synthetic_generator import FEATURE_META, FEATURE_LABELS, MONOTONE_DIRECTION, ACTIONABLE_FEATURES

LIMITATIONS = [
    "Trained and evaluated on literature-grounded SYNTHETIC data; not a validated Indian credit-scoring system.",
    "Not evidence that these specific behavioural features predict repayment in the real world.",
    "Fairness results are a stress test on synthetic, researcher-constructed proxy groups -- not a finding about any real population.",
    "Thresholds are illustrative quantiles of the score distribution, not economically optimal cut-offs.",
    "Recourse is feature-space (what to change), not causal (which real-world action produces the change).",
    "SHAP values are in log-odds of the raw model margin, not probability points.",
    "Under the generator's temporal drift, the calibrated model over-predicts repayment for later applicants; periodic recalibration would be needed in practice.",
]


def reliability_bins(y, p, n_bins=10):
    """Quantile bins (scores are concentrated, so equal-width bins would be mostly empty)."""
    edges = np.unique(np.quantile(p, np.linspace(0, 1, n_bins + 1)))
    ids = np.clip(np.searchsorted(edges, p, side="right") - 1, 0, len(edges) - 2)
    out = []
    for i in range(len(edges) - 1):
        m = ids == i
        if m.any():
            out.append({"mean_predicted": float(p[m].mean()), "observed": float(y[m].mean()),
                        "n": int(m.sum())})
    return out


def pick_samples(model, test_df, a, r):
    """A handful of real held-out applicants for the dashboard's 'load sample' menu."""
    rng = np.random.default_rng(0)
    out = []
    want = [("Strong applicant", APPROVE, None), ("Borderline (refer)", REFER, FOUND),
            ("Rejected, recourse available", REJECT, FOUND), ("Rejected, no feasible recourse", REJECT, INFEASIBLE),
            ("Refer, no feasible recourse", REFER, INFEASIBLE)]
    for label, decision, rec_status in want:
        pool = test_df[test_df["decision"] == decision]
        if decision == APPROVE:
            pool = pool.sort_values("probability", ascending=False).head(50)
        for idx in rng.permutation(len(pool))[:60]:
            row = pool.iloc[idx]
            x = {f: float(row[f]) for f in model.features}
            if rec_status is not None and find_recourse(model, x, a)["status"] != rec_status:
                continue
            x["age"] = float(round(row["age"]))
            out.append({"label": label, "features": {k: round(v, 4) for k, v in x.items()}})
            break
    return out


def feature_catalog():
    return [{
        "feature": f, "label": FEATURE_LABELS[f][0], "unit": FEATURE_LABELS[f][1],
        "min": FEATURE_META[f]["min"], "max": FEATURE_META[f]["max"],
        "actionable": f in ACTIONABLE_FEATURES,
        "direction": MONOTONE_DIRECTION.get(f, 0),
        "recourse_weight": FEATURE_META[f]["weight"], "cap_frac": FEATURE_META[f]["cap_frac"],
    } for f in list(MONOTONE_DIRECTION) + ["age"]]


def main():
    print("Generating locked synthetic world...", config.GENERATOR_PRESET, config.SIGNAL_STRENGTH)
    df = generate()
    gen_params = dict(df.attrs["generation_params"])
    print("Fitting (tuned on a time-ordered validation slice inside training)...")
    fitted = fit_and_score(df, tune=True)
    m, te = fitted.model, fitted.test_df
    a, r = fitted.approve_threshold, fitted.refer_threshold
    y, p = te["Y"].to_numpy(), te["probability"].to_numpy()
    ref = m.train_base_rate_

    point = all_metrics(y, p, ref)
    ci = {
        "auc": block_bootstrap_ci(auc, y, p),
        "brier_skill": block_bootstrap_ci(lambda yy, pp: brier_skill(yy, pp, ref), y, p),
        "ece": block_bootstrap_ci(expected_calibration_error, y, p),
        "cal_slope": block_bootstrap_ci(lambda yy, pp: calibration_slope_intercept(yy, pp)[0], y, p),
        "cal_intercept": block_bootstrap_ci(lambda yy, pp: calibration_slope_intercept(yy, pp)[1], y, p),
    }
    decisions = te["decision"].value_counts(normalize=True).to_dict()
    test_metrics = {
        "point": point, "ci95_block_bootstrap": ci,
        "ceiling_auc": auc(y, te["p_repay_true"].to_numpy()),
        "n_train": m.n_train_, "n_test": int(len(te)),
        "train_base_repay_rate": ref, "test_repay_rate": float(y.mean()),
        "decision_mix_test": {k: float(decisions.get(k, 0.0)) for k in (APPROVE, REFER, REJECT)},
        "test_period": [str(te["application_date"].min().date()), str(te["application_date"].max().date())],
    }

    version = make_version(m, gen_params)
    bundle = ModelBundle(
        model=m, approve_threshold=a, refer_threshold=r, version=version,
        trained_at=utc_now_iso(), generation_params=gen_params, test_metrics=test_metrics,
        threshold_sensitivity=threshold_sensitivity(p, y),
        reliability={"bins": reliability_bins(y, p)},
        samples=pick_samples(m, te, a, r),
        constellation=fit_constellation(m, fitted.train_df, a, r),
    )
    joblib.dump(bundle, config.MODEL_PATH)

    card = {
        "model_version": version, "trained_at": bundle.trained_at,
        "model": {"family": "XGBoost (monotone-constrained, regularised)",
                  "calibration": "centered isotonic regression, expanding-window cross-fit with 180-day embargo",
                  "hyperparameters": m.params, "features": m.features,
                  "tuning": "log loss on the last 20% of the (embargoed) training window"},
        "decision_policy": {"approve_threshold": a, "refer_threshold": r,
                            "rule": f"APPROVE if P(repay) >= {a}; REFER if >= {r}; else REJECT",
                            "derivation": f"quantiles {config.APPROVE_QUANTILE}/{config.REFER_QUANTILE} of the served model's scores on training applicants (illustrative)"},
        "generation_params": gen_params, "test_metrics": test_metrics,
        "features": feature_catalog(), "limitations": LIMITATIONS,
        # projection metadata only; the sampled points are served by /api/constellation
        "constellation": constellation_metadata(bundle.constellation),
    }
    (config.OUTPUTS_DIR / "model_card.json").write_text(json.dumps(card, indent=2, default=str))

    # Freeze the artefacts the Platform workspace serves. This is deliberately after the
    # bundle and model card exist so the release is a byte-for-byte copy of what was trained.
    release = build_platform_release(bundle, card)
    print(f"Frozen Platform release in {config.OUTPUTS_DIR / 'platform_research'} "
          f"({len(release['files'])} files, results from {release['results_source']})")

    print(f"\nModel {version}")
    print(f"  thresholds approve>={a} refer>={r}; test decision mix {test_metrics['decision_mix_test']}")
    for k in ["auc", "brier_skill", "ece", "cal_slope", "cal_intercept"]:
        print(f"  {k:14s} {point[k]:+.4f}  95% CI [{ci[k]['lo']:+.4f}, {ci[k]['hi']:+.4f}]")
    print(f"  ceiling AUC (true probabilities) {test_metrics['ceiling_auc']:.4f}")
    print(f"  samples: {[s['label'] for s in bundle.samples]}")
    c = bundle.constellation
    print(f"  constellation: {c['n_sample']} points, explained variance {[round(v, 3) for v in c['explained_variance_ratio']]}")
    print(f"Saved {config.MODEL_PATH}")


if __name__ == "__main__":
    main()
