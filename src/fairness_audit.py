"""
CreditSetu -- Fairness & Proxy-Bias Audit (Phase 7, v2) -- OFFLINE, batch only

Runs over a held-out evaluation population, never inside the request path (deep-dive
Section 9). It REPORTS disparity; it does not correct it.

Metrics, per synthetic proxy group (region_proxy; protected group = rural_proxy):
  DP   demographic-parity difference   = approval rate gap
  EOD  equal-opportunity difference    = approval-rate gap among eventual good payers (Y=1)
  CAL  group calibration gap           = mean(Y - p) in protected group minus in reference
       group. ~0 means the model is equally right about both groups; > 0 means the
       protected group repays MORE than the model predicts (it is being under-scored).

FLAG RULE (frozen before the reported oracle run, deep-dive 10.5):
  disparity flag  : |DP| > 0.05 or |EOD| > 0.05, AND the 95% bootstrap CI of that gap
                    excludes 0 (two-sided: any material gap in approvals is reported)
  indirect flag   : CAL > +0.01 AND the CI lower bound > 0 (one-sided: the protected group
                    repays MORE than the model predicts, i.e. it is being under-scored --
                    the harm that defines indirect/proxy discrimination)
  verdict         : "indirect" if indirect flag, else "disparity" if disparity flag, else "none"

Development history (reported, not hidden): the first rule used a two-sided |CAL| > 0.02.
On DEVELOPMENT seeds (100+) that was under-powered at n=20k (SE of CAL ~0.011) and could
not tell over-scoring (scenario 3, CAL < 0) from under-scoring (scenario 4, CAL > 0). The
rule and the audit population size (OFFLINE_AUDIT_N) were revised once, on dev seeds only;
the reported oracle run uses fresh seeds (1000+) that were never used during development.

ORACLE (generator scenarios, see synthetic_generator.py):
  1 -> none, 2 -> none, 3 -> disparity (outcome-consistent), 4 -> indirect
If scenario 1 or 2 is flagged, or 3 / 4 is missed or mislabelled, the AUDIT is broken.
"""

import numpy as np
import pandas as pd
from fairlearn.metrics import MetricFrame, selection_rate, true_positive_rate

from src.synthetic_generator import PROTECTED_GROUP

DP_EOD_TOLERANCE = 0.05
CAL_TOLERANCE = 0.01
OFFLINE_AUDIT_N = 100_000   # generated per scenario run; 30% held out = audit population
ORACLE = {1: "none", 2: "none", 3: "disparity", 4: "indirect"}


def _gaps(y, approved, p, group, protected):
    g = group == protected
    r = ~g
    dp = approved[g].mean() - approved[r].mean()
    good_g, good_r = g & (y == 1), r & (y == 1)
    eod = approved[good_g].mean() - approved[good_r].mean()
    cal = (y[g] - p[g]).mean() - (y[r] - p[r]).mean()
    return dp, eod, cal


def audit(df_eval, prob_col="probability", approved_col="approved", y_col="Y",
          group_col="region_proxy", protected=PROTECTED_GROUP, n_boot=400, seed=0):
    y = df_eval[y_col].to_numpy(int)
    approved = df_eval[approved_col].to_numpy(int)
    p = df_eval[prob_col].to_numpy(float)
    group = df_eval[group_col].to_numpy()

    mf = MetricFrame(metrics={"approval_rate": selection_rate, "tpr": true_positive_rate},
                     y_true=y, y_pred=approved, sensitive_features=group)
    by_group = mf.by_group.to_dict(orient="index")
    for gname in by_group:
        mask = group == gname
        by_group[gname].update(n=int(mask.sum()), repay_rate=float(y[mask].mean()),
                               mean_predicted=float(p[mask].mean()))

    dp, eod, cal = _gaps(y, approved, p, group, protected)
    rng = np.random.default_rng(seed)
    boots = []
    n = len(y)
    for _ in range(n_boot):
        idx = rng.integers(0, n, n)
        boots.append(_gaps(y[idx], approved[idx], p[idx], group[idx], protected))
    boots = np.array(boots)
    ci = {k: [float(v) for v in np.quantile(boots[:, i], [0.025, 0.975])]
          for i, k in enumerate(["dp", "eod", "cal"])}

    def excludes_zero(lohi):
        return lohi[0] > 0 or lohi[1] < 0

    disparity = ((abs(dp) > DP_EOD_TOLERANCE and excludes_zero(ci["dp"]))
                 or (abs(eod) > DP_EOD_TOLERANCE and excludes_zero(ci["eod"])))
    indirect = cal > CAL_TOLERANCE and ci["cal"][0] > 0
    verdict = "indirect" if indirect else ("disparity" if disparity else "none")
    return {
        "protected_group": protected,
        "demographic_parity_diff": float(dp),
        "equal_opportunity_diff": float(eod),
        "group_calibration_gap": float(cal),
        "ci95": ci,
        "flags": {"disparity": bool(disparity), "indirect": bool(indirect)},
        "verdict": verdict,
        "by_group": {k: {kk: float(vv) for kk, vv in v.items()} for k, v in by_group.items()},
        "rule": {"dp_eod_tolerance": DP_EOD_TOLERANCE, "cal_tolerance": CAL_TOLERANCE,
                 "indirect_direction": "protected group under-predicted (CAL > 0)",
                 "ci": "95% percentile bootstrap, CI must exclude 0"},
    }


def run_oracle_test(build_eval_fn, scenarios=(1, 2, 3, 4), seeds=(0, 1, 2, 3, 4)):
    """
    build_eval_fn(scenario, seed) -> df_eval with probability/approved/Y/region_proxy.
    Returns per-scenario verdict counts and whether the audit matched the oracle.
    """
    out = {}
    for sc in scenarios:
        runs = [audit(build_eval_fn(sc, s), seed=s) for s in seeds]
        verdicts = [r["verdict"] for r in runs]
        out[sc] = {
            "expected": ORACLE[sc],
            "verdicts": verdicts,
            "match_rate": float(np.mean([v == ORACLE[sc] for v in verdicts])),
            "mean_dp": float(np.mean([r["demographic_parity_diff"] for r in runs])),
            "mean_eod": float(np.mean([r["equal_opportunity_diff"] for r in runs])),
            "mean_cal_gap": float(np.mean([r["group_calibration_gap"] for r in runs])),
            "first_run": runs[0],
        }
    return out


if __name__ == "__main__":
    # Hand-checkable example (the v1 stub data), now through the real audit.
    df_stub = pd.DataFrame({
        "region_proxy": ["urban_proxy"] * 50 + ["rural_proxy"] * 50,
        "Y": [1] * 40 + [0] * 10 + [1] * 30 + [0] * 20,
        "approved": [1] * 38 + [0] * 12 + [1] * 25 + [0] * 25,
    })
    df_stub["probability"] = df_stub["approved"] * 0.3 + 0.5
    r = audit(df_stub)
    print({k: r[k] for k in ["demographic_parity_diff", "equal_opportunity_diff",
                             "group_calibration_gap", "verdict"]})
