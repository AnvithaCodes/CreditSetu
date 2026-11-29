"""Explore demo profiles: P near the thresholds, >=3 raises and >=3 lowers, recourse found."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import joblib  # noqa: E402

from src import config  # noqa: E402
from src.explain import explain
from src.recourse_engine import find_recourse
from src.synthetic_generator import MODEL_FEATURES

bundle = joblib.load(config.MODEL_PATH)
model = bundle.model
APPROVE = bundle.approve_threshold
REFER = bundle.refer_threshold
print(f"thresholds refer={REFER} approve={APPROVE}")

FEATURE_RANGES = {
    "recharge_interval_cv": (0.05, 1.2),
    "transaction_frequency": (2, 60),
    "transaction_amount_stability": (0.05, 1.5),
    "inventory_turnover_sim": (1.0, 12.0),
    "digital_engagement_score": (0.0, 1.0),
    "loan_amount_requested": (5000, 150000),
    "business_vintage_months": (1, 240),
}
DIRECTION = {
    "recharge_interval_cv": -1,
    "transaction_frequency": +1,
    "transaction_amount_stability": -1,
    "inventory_turnover_sim": +1,
    "digital_engagement_score": +1,
    "loan_amount_requested": -1,
    "business_vintage_months": +1,
}


def report(x, note=""):
    p = model.predict_one({f: float(x[f]) for f in MODEL_FEATURES})
    exp = explain(model, {f: float(x[f]) for f in MODEL_FEATURES})
    rec = find_recourse(model, {f: float(x[f]) for f in MODEL_FEATURES}, APPROVE)
    raises = [c for c in exp["contributions"] if c["effect"] == "raises"]
    lowers = [c for c in exp["contributions"] if c["effect"] == "lowers"]
    print(f"\n--- {note} P={p:.4f} raises={len(raises)} lowers={len(lowers)} recourse={rec['status']} changes={len(rec['changes'])}")
    for c in exp["contributions"]:
        print(f"    {c['effect']:7s} {c['feature']:32s} shap={c['shap']:+.4f} val={c['value']:.4g} :: {c['reason']}")
    for ch in rec["changes"]:
        lo, hi = FEATURE_RANGES[ch["feature"]]
        frac = abs(ch["suggested"] - ch["current"]) / (hi - lo)
        print(f"    step: {ch['feature']} {ch['current']:.4g} -> {ch['suggested']:.4g} ({frac*100:.2f}% of range) :: {ch['plain_text']}")
    return p, raises, lowers, rec


base = {
    "recharge_interval_cv": 0.65,
    "transaction_frequency": 11.8,
    "transaction_amount_stability": 0.79,
    "inventory_turnover_sim": 6.6,
    "digital_engagement_score": 0.24,
    "loan_amount_requested": 46300.0,
    "business_vintage_months": 230.0,
    "age": 50.0,
}
report(base, "applicant 4 profile")

# Sweep: several strong features, P just under the approve line (recourse found).
candidates = []
for freq in (16, 20, 24, 30, 36, 44):
    for digi in (0.4, 0.55, 0.7, 0.85):
        for inv in (7.0, 9.0, 11.0):
            for stab in (0.35, 0.5, 0.7):
                x = dict(base, transaction_frequency=freq, digital_engagement_score=digi,
                         inventory_turnover_sim=inv, transaction_amount_stability=stab)
                p = model.predict_one({f: float(x[f]) for f in MODEL_FEATURES})
                if not (0.70 <= p < APPROVE):
                    continue
                exp = explain(model, {f: float(x[f]) for f in MODEL_FEATURES})
                raises = sum(1 for c in exp["contributions"] if c["effect"] == "raises")
                lowers = sum(1 for c in exp["contributions"] if c["effect"] == "lowers")
                rec = find_recourse(model, {f: float(x[f]) for f in MODEL_FEATURES}, APPROVE)
                if rec["status"] == "found":
                    candidates.append((raises, lowers, p, len(rec["changes"]), x))

print(f"\n{len(candidates)} candidates with P<approve, recourse found")
for r, l, p, ch, x in sorted(candidates, key=lambda t: (-t[0], -t[1]))[:12]:
    print(f"  raises={r} lowers={l} P={p:.4f} changes={ch} freq={x['transaction_frequency']} digi={x['digital_engagement_score']} inv={x['inventory_turnover_sim']} stab={x['transaction_amount_stability']}")
best = max(candidates, key=lambda t: (t[0] >= 3 and t[1] >= 3, t[0] + t[1])) if candidates else None
if best:
    report(best[4], "best candidate")
