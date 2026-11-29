"""
CreditSetu -- Mitigation experiment: from "we detect" to "we detect, and this is what fixing
it costs"

The audit (fairness_audit.py) only REPORTS. This module tests two standard, literature-backed
post-processing mitigations against the same oracle worlds, and measures what each one
changes -- including what it costs -- instead of assuming a mitigation is free:

  M0  none                       the served pipeline
  M1  group-aware recalibration  one centered-isotonic calibrator PER GROUP, fit on that
                                 group's out-of-fold scores (cf. multicalibration /
                                 calibration within groups: Kleinberg et al. 2017; Pleiss et
                                 al. 2017). Targets measurement bias: if a group is
                                 systematically under-scored (CAL > 0), its own calibrator
                                 lifts its probabilities back to its observed repayment.
  M2  equal-opportunity          group-specific approve thresholds chosen on training OOF
      thresholds                 scores so every group's good payers are approved at the
                                 same rate (Hardt, Price & Srebro 2016, made deterministic).
                                 Targets the approval gap directly, whatever its cause.

What we expect, stated before running (so the result can contradict it):
  * M1 should shrink the gaps in scenario 4 (measurement bias) and barely touch scenario 3
    (real outcome gap) -- calibration cannot invent a difference in true risk.
  * M2 should shrink EOD in BOTH scenarios, and in scenario 3 it should do so by approving
    more genuinely riskier applicants (higher default rate among approved rural applicants).

Both mitigations USE the protected attribute at decision time. That is a real policy question
(disparate treatment vs disparate impact) and is reported as such, not hidden: in this
project the groups are synthetic, so the experiment says what the mechanisms do, not that a
lender should adopt them.
"""

import numpy as np
import pandas as pd

from src.calibrate import make_calibrator
from src.decision import decide_many, APPROVE
from src.fairness_audit import audit
from src.metrics import auc, brier_skill
from src.model import _as_matrix

MITIGATIONS = ("M0_none", "M1_group_recalibration", "M2_equal_opportunity_thresholds")


class _BoundModel:
    """Adapter exposing the recourse-engine interface for one group's calibrator."""

    def __init__(self, base_model, calibrator):
        self.base = base_model
        self.calibrator = calibrator
        self.features = base_model.features

    def predict_proba(self, X):
        return np.clip(self.calibrator.transform(self.base.predict_raw(X)), 0, 1)

    def predict_one(self, x):
        return float(self.predict_proba(_as_matrix(x, self.features))[0])


class GroupCalibratedModel:
    """Shared base model; one calibrator per group, each fit on that group's OOF scores."""

    def __init__(self, model, train_df, group_col):
        self.model = model
        self.features = model.features
        self.group_col = group_col
        groups = train_df.loc[model.oof_index_, group_col].to_numpy()
        self.calibrators = {}
        for g in np.unique(groups):
            m = groups == g
            self.calibrators[g] = make_calibrator(model.calibration).fit(model.oof_raw_[m], model.oof_y_[m])

    def predict_proba_df(self, df):
        raw = self.model.predict_raw(df)
        out = np.empty(len(df))
        g = df[self.group_col].to_numpy()
        for name, cal in self.calibrators.items():
            m = g == name
            out[m] = cal.transform(raw[m])
        return np.clip(out, 0, 1)

    def for_group(self, g):
        return _BoundModel(self.model, self.calibrators[g])


def equal_opportunity_thresholds(model, train_df, group_col, approve, refer):
    """Per-group approve thresholds so each group's good payers (Y=1, training OOF scores)
    clear the bar at the same rate as the population does under the global threshold."""
    scores = model.oof_calibrated_
    y = model.oof_y_
    groups = train_df.loc[model.oof_index_, group_col].to_numpy()
    target_tpr = float((scores[y == 1] >= approve).mean())
    gap = approve - refer
    out = {}
    for g in np.unique(groups):
        pos = scores[(groups == g) & (y == 1)]
        t = float(np.quantile(pos, 1 - target_tpr)) if len(pos) else approve
        out[g] = {"approve": t, "refer": t - gap}
    return out, target_tpr


def _decide_by_group(p, groups, thresholds):
    d = np.empty(len(p), dtype=object)
    for g, t in thresholds.items():
        m = groups == g
        d[m] = decide_many(p[m], t["approve"], t["refer"])
    return d


def apply_mitigation(name, model, train_df, test_df, approve, refer, group_col):
    """Returns (scored test frame, adapter for recourse, details)."""
    te = test_df.copy()
    groups = te[group_col].to_numpy()
    if name == "M0_none":
        te["probability"] = model.predict_proba(te)
        te["decision"] = decide_many(te["probability"], approve, refer)
        adapter = lambda row: (model, approve)
        details = {}
    elif name == "M1_group_recalibration":
        gcm = GroupCalibratedModel(model, train_df, group_col)
        te["probability"] = gcm.predict_proba_df(te)
        te["decision"] = decide_many(te["probability"], approve, refer)
        bound = {g: gcm.for_group(g) for g in gcm.calibrators}
        adapter = lambda row: (bound[row[group_col]], approve)
        details = {}
    elif name == "M2_equal_opportunity_thresholds":
        thr, target_tpr = equal_opportunity_thresholds(model, train_df, group_col, approve, refer)
        te["probability"] = model.predict_proba(te)
        te["decision"] = _decide_by_group(te["probability"].to_numpy(), groups, thr)
        adapter = lambda row: (model, thr[row[group_col]]["approve"])
        details = {"thresholds": thr, "target_tpr": target_tpr}
    else:
        raise ValueError(name)
    te["approved"] = (te["decision"] == APPROVE).astype(int)
    return te, adapter, details


def evaluate(te, model, group_col, protected, seed=0):
    """Fairness audit + accuracy + who-gets-approved-at-what-risk, for one scored frame."""
    y, p = te["Y"].to_numpy(), te["probability"].to_numpy()
    a = audit(te, group_col=group_col, protected=protected, seed=seed, n_boot=200)
    by_group = {}
    for g, d in te.groupby(group_col):
        appr = d[d["approved"] == 1]
        by_group[g] = {"approval_rate": float(d["approved"].mean()),
                       "default_rate_among_approved": float(1 - appr["Y"].mean()) if len(appr) else None}
    return {
        "auc": auc(y, p), "brier_skill": brier_skill(y, p, model.train_base_rate_),
        "approval_rate": float(te["approved"].mean()),
        "default_rate_among_approved": float(1 - te.loc[te["approved"] == 1, "Y"].mean()),
        "dp": a["demographic_parity_diff"], "eod": a["equal_opportunity_diff"],
        "cal_gap": a["group_calibration_gap"], "verdict": a["verdict"],
        "by_group": by_group,
    }


def summarise_runs(runs):
    """runs: list of {mitigation: eval dict}, one per seed. Mean +/- sd per metric, plus the
    paired difference vs M0 with a t-interval over seeds."""
    from src.metrics import mean_sd, paired_diff
    keys = ["auc", "brier_skill", "approval_rate", "default_rate_among_approved", "dp", "eod", "cal_gap"]
    out = {}
    for m in MITIGATIONS:
        out[m] = {k: mean_sd([r[m][k] for r in runs]) for k in keys}
        out[m]["verdicts"] = [r[m]["verdict"] for r in runs]
        if m != "M0_none":
            out[m]["vs_M0"] = {k: paired_diff([r[m][k] for r in runs], [r["M0_none"][k] for r in runs])
                               for k in keys}
            # absolute gaps: did the mitigation move the gap TOWARDS zero?
            for k in ("dp", "eod", "cal_gap"):
                out[m]["vs_M0"][f"abs_{k}"] = paired_diff([abs(r[m][k]) for r in runs],
                                                          [abs(r["M0_none"][k]) for r in runs])
        groups = runs[0][m]["by_group"].keys()
        out[m]["by_group"] = {g: {k: mean_sd([r[m]["by_group"][g][k] for r in runs
                                               if r[m]["by_group"][g][k] is not None])
                                  for k in ("approval_rate", "default_rate_among_approved")}
                              for g in groups}
        if m != "M0_none":
            for g in groups:
                pairs = [(r[m]["by_group"][g]["default_rate_among_approved"],
                          r["M0_none"]["by_group"][g]["default_rate_among_approved"]) for r in runs]
                pairs = [(a, b) for a, b in pairs if a is not None and b is not None]
                out[m]["by_group"][g]["default_rate_vs_M0"] = paired_diff([a for a, _ in pairs],
                                                                          [b for _, b in pairs])
    return out
