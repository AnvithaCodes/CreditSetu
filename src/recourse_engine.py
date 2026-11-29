"""
CreditSetu -- Constrained Recourse Search (Phase 6, v2)

Finds the lowest-cost change to an applicant's ACTIONABLE features that moves the served
model's calibrated P(repay) across the approve threshold, under every constraint in
recourse_cost.py (immutables untouched, documented bounds, per-feature realism caps,
improving direction only).

v1 sampled random perturbations of ALL six actionable features at once, so every
suggestion changed everything (no sparsity), in either direction, and was only ever run
against a stub. v2 is an exhaustive grid search over sparse candidate sets:

  * subsets of at most MAX_FEATURES actionable features (sparse, explainable advice),
  * each feature moved only in its improving direction, in N_STEPS equal steps up to its
    realism cap (or its bound, whichever is nearer),
  * every candidate scored in ONE vectorised model call (~22k rows for 6 features),
  * objective = weighted normalised L1 cost (recourse_cost) + a small per-feature
    sparsity penalty, so "change one thing a bit more" beats "change three things a bit".

The feature space is described by a RecourseSpec (recourse_cost.py). The synthetic world
uses SYNTHETIC_SPEC; real datasets supply their own (real_data.py), so the same search and
validity rules run on both.

Every returned suggestion is re-checked by the independent is_valid_recourse() -- the
search never certifies its own output. Limitation, stated (deep-dive Section 10.3): this
is feature-space recourse; it does not say which real-world action produces the change.
"""

from itertools import combinations

import numpy as np
import pandas as pd

from src.recourse_cost import is_valid_recourse, recourse_cost, RecourseSpec, SYNTHETIC_SPEC

MAX_FEATURES = 3
N_STEPS = 10
SPARSITY_PENALTY = 0.02

FOUND, INFEASIBLE, NOT_APPLICABLE = "found", "infeasible", "not_applicable"

ACTION_TEXT = {
    "recharge_interval_cv": "Recharge your mobile on a more regular schedule",
    "transaction_frequency": "Route more of your sales and purchases through digital payments",
    "transaction_amount_stability": "Keep transaction sizes more consistent (e.g. regular smaller deposits)",
    "inventory_turnover_sim": "Turn stock over faster (smaller, more frequent restocking)",
    "digital_engagement_score": "Use digital financial services (UPI, statements, bill pay) more actively",
    "loan_amount_requested": "Request a smaller loan amount",
}
SYNTHETIC_SPEC.action_text = ACTION_TEXT


def _fmt(feat, v):
    if feat == "loan_amount_requested":
        return f"INR {v:,.0f}"
    if feat == "transaction_frequency":
        return f"{v:.0f}/month"
    if feat == "inventory_turnover_sim":
        return f"{v:.1f} turns/yr"
    return f"{v:,.2f}" if abs(v) < 1000 else f"{v:,.0f}"


def _step_grid(x, feat, spec=SYNTHETIC_SPEC):
    """Improving-direction target values for one feature, capped and bounded."""
    m = spec.meta[feat]
    lo, hi, rng = m["min"], m["max"], m["max"] - m["min"]
    direction = spec.direction[feat]
    max_move = m["cap_frac"] * rng
    room = (hi - x) if direction > 0 else (x - lo)
    move = min(max_move, max(room, 0.0))
    if move <= 1e-12:
        return np.array([])
    steps = np.linspace(move / N_STEPS, move, N_STEPS)
    return x + direction * steps


def candidate_matrix(x: dict, features, spec=SYNTHETIC_SPEC):
    """All sparse candidates as a matrix in model feature order, plus which features each
    candidate changes. Row 0 is the applicant unchanged."""
    base = np.array([float(x[f]) for f in features])
    grids = {f: _step_grid(float(x[f]), f, spec) for f in spec.actionable}
    usable = [f for f in spec.actionable if len(grids[f])]
    rows, changed = [base], [()]
    for size in range(1, MAX_FEATURES + 1):
        for subset in combinations(usable, size):
            mesh = np.meshgrid(*[grids[f] for f in subset], indexing="ij")
            vals = np.stack([g.ravel() for g in mesh], axis=1)
            block = np.repeat(base[None, :], len(vals), axis=0)
            for j, f in enumerate(subset):
                block[:, features.index(f)] = vals[:, j]
            rows.append(block)
            changed.extend([subset] * len(vals))
    return np.vstack([r if r.ndim == 2 else r[None, :] for r in rows]), changed


def _costs(X, base, features, changed, spec=SYNTHETIC_SPEC):
    w = np.array([(spec.meta[f]["weight"] or 0.0) if f in spec.meta else 0.0 for f in features])
    rng = np.array([(spec.meta[f]["max"] - spec.meta[f]["min"]) if f in spec.meta else 1.0
                    for f in features])
    l1 = (np.abs(X - base[None, :]) / rng[None, :] * w[None, :]).sum(axis=1)
    return l1 + SPARSITY_PENALTY * np.array([len(c) for c in changed])


def max_reachable_score(model, x: dict, spec=SYNTHETIC_SPEC):
    """Score with EVERY actionable feature at its cap in the improving direction -- the
    eligibility rule for the Feasibility Rate (reachable at all under the caps?)."""
    best = dict(x)
    for f in spec.actionable:
        g = _step_grid(float(x[f]), f, spec)
        if len(g):
            best[f] = float(g[-1])
    return model.predict_one(best)


def find_recourse(model, x: dict, approve_threshold: float, margin: float = 0.0,
                  spec: RecourseSpec = SYNTHETIC_SPEC):
    """
    model: anything with .features, .predict_proba(matrix) and .predict_one(dict).
    Returns a dict: status in {found, infeasible, not_applicable}, changes, cost,
    new_probability, violations (from the independent validity check).
    """
    features = model.features
    current = model.predict_one(x)
    target = approve_threshold + margin
    out = {"status": NOT_APPLICABLE, "current_probability": current, "target": target,
           "changes": [], "cost": None, "new_probability": None, "violations": [],
           "max_features": MAX_FEATURES}
    if current >= target:
        return out

    X, changed = candidate_matrix(x, features, spec)
    scores = model.predict_proba(X)
    ok = scores >= target
    if not ok.any():
        out["status"] = INFEASIBLE
        out["max_reachable_probability"] = max_reachable_score(model, x, spec)
        return out

    base = X[0]
    costs = _costs(X, base, features, changed, spec)
    costs[~ok] = np.inf
    best = int(np.argmin(costs))
    x_prime = dict(x)
    for f in changed[best]:
        x_prime[f] = float(X[best, features.index(f)])

    valid, violations, cost = is_valid_recourse(x, x_prime, model.predict_one, target, spec)
    out["violations"] = violations
    if not valid:                      # should not happen; surfaced rather than hidden
        out["status"] = INFEASIBLE
        return out

    _, breakdown, _ = recourse_cost(x, x_prime, spec)
    out.update(status=FOUND, cost=float(cost), new_probability=float(scores[best]))
    for f in changed[best]:
        label, unit = spec.label(f)
        action = spec.action_text.get(f, f"Change {label}")
        out["changes"].append({
            "feature": f,
            "label": label,
            "unit": unit,
            "current": float(x[f]),
            "suggested": float(x_prime[f]),
            "cost": breakdown.get(f),
            "plain_text": f"{action}: {label} ({_fmt(f, x[f])} → {_fmt(f, x_prime[f])}).",
            # Stable i18n key + from/to params; `plain_text` stays for back-compat.
            "action_key": f"action.{f}",
            "params": {"from": float(x[f]), "to": float(x_prime[f])},
        })
    return out


def recourse_metrics(model, applicants: pd.DataFrame, approve_threshold: float,
                     group_col=None, return_rows=False, spec: RecourseSpec = SYNTHETIC_SPEC,
                     adapter=None):
    """
    Section 8 definitions, with the denominators stated:
      validity_rate     = valid suggestions / suggestions generated
      coverage          = non-approved applicants with valid recourse / ALL non-approved
      feasibility_rate  = non-approved with valid recourse / ELIGIBLE non-approved, where
                          eligible = reachable when every actionable feature moves to its
                          cap (so this isolates the cost of the <= MAX_FEATURES sparsity rule)
    Also reported per group (RQ4) when group_col is given.

    adapter(row) -> (model_like, approve_threshold) lets a mitigation give each applicant a
    group-specific calibrated model or threshold (src/mitigation.py). Default: the same model
    and threshold for everyone.
    """
    rows = []
    for _, r in applicants.iterrows():
        m, thr = adapter(r) if adapter else (model, approve_threshold)
        x = {f: float(r[f]) for f in m.features}
        res = find_recourse(m, x, thr, spec=spec)
        if res["status"] == NOT_APPLICABLE:
            continue
        eligible = res["status"] == FOUND or max_reachable_score(m, x, spec) >= thr
        rows.append({
            "group": r[group_col] if group_col else "all",
            "found": res["status"] == FOUND,
            "valid": res["status"] == FOUND and not res["violations"],
            "eligible": bool(eligible),
            "cost": res["cost"],
            "n_changed": len(res["changes"]),
            "touched_immutable": any(c["feature"] in spec.immutable for c in res["changes"]),
        })
    df = pd.DataFrame(rows)

    def summarise(d):
        gen = int(d["found"].sum())
        found_cost = d.loc[d["found"], "cost"]
        return {
            "n_non_approved": int(len(d)),
            "n_generated": gen,
            "validity_rate": float(d["valid"].sum() / gen) if gen else None,
            "coverage": float(d["valid"].mean()) if len(d) else None,
            "n_eligible": int(d["eligible"].sum()),
            "feasibility_rate": float(d["valid"].sum() / d["eligible"].sum()) if d["eligible"].any() else None,
            "mean_cost": float(found_cost.mean()) if len(found_cost) else None,
            "median_cost": float(found_cost.median()) if len(found_cost) else None,
            "mean_features_changed": float(d.loc[d["found"], "n_changed"].mean()) if gen else None,
            "immutable_violations": int(d["touched_immutable"].sum()),
        }

    if df.empty:
        result = {"overall": None, "by_group": {}}
        return (result, df) if return_rows else result
    result = {"overall": summarise(df), "by_group": {}}
    if group_col:
        for g, d in df.groupby("group"):
            result["by_group"][g] = summarise(d)
    return (result, df) if return_rows else result
