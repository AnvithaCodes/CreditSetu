"""
CreditSetu -- Risk / Decision Policy (deep-dive Sections 9 and 10.4)

A calibrated probability is not a decision. This module turns P(repay) into
APPROVE / REFER / REJECT with thresholds that are explicitly ILLUSTRATIVE: no cost model
of lending errors exists in this project, so no threshold is claimed to be optimal.

v1 hardcoded 0.65 / 0.45, which approved 96-99% of test applicants because scores bunch
between 0.7 and 0.9 around the 78% base repayment rate (finding F3). v2 derives the
thresholds as quantiles of the training out-of-fold calibrated scores and ships a
threshold-sensitivity table so the effect of moving them is visible, not hidden.
"""

import numpy as np

APPROVE, REFER, REJECT = "APPROVE", "REFER", "REJECT"
DECISIONS = (APPROVE, REFER, REJECT)


def decide(p, approve_threshold, refer_threshold):
    if p >= approve_threshold:
        return APPROVE
    if p >= refer_threshold:
        return REFER
    return REJECT


def decide_many(p, approve_threshold, refer_threshold):
    p = np.asarray(p)
    return np.where(p >= approve_threshold, APPROVE,
                    np.where(p >= refer_threshold, REFER, REJECT))


def thresholds_from_quantiles(scores, approve_q, refer_q):
    """Approve the top (1 - approve_q) of the score distribution, reject the bottom refer_q."""
    scores = np.asarray(scores)
    approve = float(np.quantile(scores, approve_q))
    refer = float(np.quantile(scores, refer_q))
    if refer >= approve:   # isotonic plateaus can collapse adjacent quantiles
        lower = scores[scores < approve]
        refer = float(np.quantile(lower, refer_q / approve_q)) if len(lower) else approve - 1e-3
    return round(approve, 4), round(refer, 4)


def threshold_sensitivity(scores, y, grid=None):
    """For each candidate approve threshold: approval rate, default rate among approved,
    and share of eventual good payers who would be turned away."""
    scores, y = np.asarray(scores), np.asarray(y)
    grid = grid if grid is not None else np.round(np.quantile(scores, np.linspace(0.02, 0.98, 25)), 4)
    rows = []
    for t in np.unique(grid):
        approved = scores >= t
        rows.append({
            "threshold": float(t),
            "approval_rate": float(approved.mean()),
            "default_rate_approved": float(1 - y[approved].mean()) if approved.any() else None,
            "good_payers_declined": float((~approved & (y == 1)).sum() / max(1, (y == 1).sum())),
            "defaulters_approved": float((approved & (y == 0)).sum() / max(1, (y == 0).sum())),
        })
    return rows
