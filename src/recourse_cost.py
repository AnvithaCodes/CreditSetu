"""
CreditSetu -- Recourse Cost Function (Phase 6 parameters, pinned down now)

Implements the constrained-optimization objective the research document only described
in prose: a weighted, per-feature-normalized L1 cost over ONLY the features the Feature
Action-Mapping Table (Section 10.3) marks as actionable, with:

  - immutable/protected features excluded from the search space entirely as a HARD
    constraint (age, business_vintage_months) -- not a large weight, an outright ban.
    region_proxy never appears here at all; it is not a model feature.
  - each feature's raw change normalized by ITS OWN documented plausible range (imported
    directly from synthetic_generator.FEATURE_META), so weights are comparable across
    features on very different natural scales (a change of "+3" in transaction_frequency
    and "-0.08" in recharge_interval_cv are not directly comparable without this).
  - a per-feature cap (cap_frac) limiting how large a single recommended change can be, so
    recourse stays "realistic" instead of mathematically valid but absurd (e.g. "increase
    loan_amount_requested by 400%").

WEIGHT RATIONALE (documented, not arbitrary -- ties directly to Section 10.3's
"directly controllable?" column):
    weight 1.0  -- directly/partly controllable in the near term
                   (transaction_frequency, loan_amount_requested)
    weight 2.0  -- actionable only indirectly, via a behaviour change that plausibly (not
                   guaranteedly -- see the causal-recourse limitation in Section 10.3)
                   shifts the statistic (recharge_interval_cv, transaction_amount_stability,
                   digital_engagement_score)
    weight 2.5  -- actionable but the least direct of the set (inventory_turnover_sim
                   depends on business/market conditions more than individual choice)
    excluded    -- age, business_vintage_months (immutable); region_proxy (never a feature)

These weights are a documented STARTING POINT, explicitly flagged for revisiting once
real synthetic applicant data exists and the team can sanity-check whether, e.g., a
"cost 1.0" change and a "cost 2.5" change actually feel comparably hard in practice.
Change them with a written reason, not silently.
"""

from dataclasses import dataclass, field

import numpy as np
from src.synthetic_generator import FEATURE_META, MONOTONE_DIRECTION, FEATURE_LABELS

ACTIONABLE_FEATURES = [f for f, m in FEATURE_META.items() if m["weight"] is not None
                        and "noise" not in f]
IMMUTABLE_FEATURES = [f for f, m in FEATURE_META.items() if m["weight"] is None
                       and "noise" not in f]


@dataclass
class RecourseSpec:
    """
    Everything the cost function and search need to know about a feature space: documented
    range, recourse weight, realism cap, improving direction, which features are actionable
    or immutable, and display labels. The synthetic world is SYNTHETIC_SPEC (the Section 10.3
    action-mapping table); a real dataset supplies its own spec (src/real_data.py), so the
    SAME cost function, validity rules and search run on both.
    """
    meta: dict                       # feature -> dict(min, max, weight, cap_frac)
    direction: dict                  # feature -> +1 / -1 (improving direction)
    actionable: list
    immutable: list
    labels: dict = field(default_factory=dict)        # feature -> (label, unit)
    action_text: dict = field(default_factory=dict)   # feature -> imperative sentence

    def label(self, f):
        return self.labels.get(f, (f, ""))


SYNTHETIC_SPEC = RecourseSpec(meta=FEATURE_META, direction=MONOTONE_DIRECTION,
                              actionable=ACTIONABLE_FEATURES, immutable=IMMUTABLE_FEATURES,
                              labels=FEATURE_LABELS)


def normalized_delta(feature, x_val, x_prime_val, spec=SYNTHETIC_SPEC):
    lo, hi = spec.meta[feature]["min"], spec.meta[feature]["max"]
    return (x_prime_val - x_val) / (hi - lo)


def recourse_cost(x: dict, x_prime: dict, spec: RecourseSpec = SYNTHETIC_SPEC):
    """
    x, x_prime: dicts mapping feature name -> value (before / after a proposed change).

    Returns (total_cost, per_feature_breakdown, violations).
    A non-empty `violations` list means this candidate counterfactual is INVALID under
    Section 8's Recourse Validity Rate definition -- it should be discarded, not scored.
    """
    total = 0.0
    breakdown = {}
    violations = []

    changed_features = [f for f in x_prime if f in x and abs(float(x_prime[f]) - float(x[f])) > 1e-9]

    for feat in changed_features:
        if feat not in spec.meta:
            continue
        if feat in spec.immutable:
            violations.append(f"'{feat}' is immutable but the candidate changed it "
                               f"({x[feat]} -> {x_prime[feat]})")
            continue
        if feat not in spec.actionable:
            # e.g. a negative-control column was somehow touched -- never valid.
            violations.append(f"'{feat}' is not in the recourse search space but was changed")
            continue

        w = spec.meta[feat]["weight"]
        cap = spec.meta[feat]["cap_frac"]
        lo, hi = spec.meta[feat]["min"], spec.meta[feat]["max"]
        d = normalized_delta(feat, x[feat], x_prime[feat], spec)
        if not (lo - 1e-9 <= x_prime[feat] <= hi + 1e-9):
            violations.append(f"'{feat}' = {x_prime[feat]:.4g} is outside its documented "
                              f"range [{lo}, {hi}]")
        direction = spec.direction.get(feat, 0)
        if direction and np.sign(d) != direction:
            # v1 gap (F16): without a direction check, a search could 'find' recourse by
            # making a feature worse. Recourse must only ever ask for improvements.
            violations.append(f"'{feat}' moves in the direction that lowers repayment "
                              f"likelihood ({d:+.1%} of range)")
        if abs(d) > cap + 1e-9:
            violations.append(
                f"'{feat}' change ({d:+.1%} of its documented range) exceeds the "
                f"realism cap of {cap:.0%}")
        cost = w * abs(d)
        breakdown[feat] = round(cost, 4)
        total += cost

    return round(total, 4), breakdown, violations


def is_valid_recourse(x: dict, x_prime: dict, model_predict_fn, threshold: float,
                      spec: RecourseSpec = SYNTHETIC_SPEC):
    """
    Implements Section 8/11's Recourse Validity Rate definition end-to-end: valid iff
    (1) no immutable feature was touched, (2) every actionable change is within its
    realism cap, (3) stays inside the feature's documented bounds, (4) moves in the
    improving (monotone-feasible) direction, and (5) the model's predicted probability
    actually crosses `threshold` at x_prime (flipping a Reject/Refer into an Approve).

    model_predict_fn: callable taking a single feature dict and returning P(Y=1|x).
    """
    total_cost, breakdown, violations = recourse_cost(x, x_prime, spec)
    if violations:
        return False, violations, total_cost

    new_score = model_predict_fn(x_prime)
    if new_score < threshold:
        violations.append(
            f"proposed change does not cross the decision threshold "
            f"({new_score:.3f} < {threshold})")
        return False, violations, total_cost

    return True, [], total_cost


if __name__ == "__main__":
    # Worked example against a hypothetical applicant -- demonstrates every branch:
    # a valid change, an over-cap change, and an illegal immutable-feature change.
    x = dict(
        recharge_interval_cv=0.70, transaction_frequency=15, transaction_amount_stability=0.60,
        inventory_turnover_sim=4.0, digital_engagement_score=0.30, loan_amount_requested=80000,
        business_vintage_months=24, age=35,
    )

    print("Case 1: modest, realistic recourse")
    x_prime_1 = dict(x, recharge_interval_cv=0.55, transaction_frequency=20)
    cost, breakdown, violations = recourse_cost(x, x_prime_1)
    print(f"  cost={cost}  breakdown={breakdown}  violations={violations}")

    print("\nCase 2: an over-cap, unrealistic change")
    x_prime_2 = dict(x, transaction_frequency=55)  # +40 out of a 2-60 range = 69% of range, cap is 30%
    cost, breakdown, violations = recourse_cost(x, x_prime_2)
    print(f"  cost={cost}  breakdown={breakdown}  violations={violations}")

    print("\nCase 3: illegally touches an immutable feature")
    x_prime_3 = dict(x, age=36, transaction_frequency=18)
    cost, breakdown, violations = recourse_cost(x, x_prime_3)
    print(f"  cost={cost}  breakdown={breakdown}  violations={violations}")

    print("\nCase 4: end-to-end validity check against a stub model")
    def stub_model(features):
        # toy: higher transaction_frequency and lower recharge_interval_cv -> higher score
        return 0.3 + 0.005 * features["transaction_frequency"] - 0.2 * features["recharge_interval_cv"]
    valid, violations, cost = is_valid_recourse(x, x_prime_1, stub_model, threshold=0.5)
    print(f"  valid={valid}  cost={cost}  violations={violations}  "
          f"(stub score at x_prime_1 = {stub_model(x_prime_1):.3f})")
