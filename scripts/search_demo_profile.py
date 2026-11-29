"""Search for a demo profile: P just under the approve line, >=3 raises and >=3 lowers."""
import itertools
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import joblib  # noqa: E402

from src import config  # noqa: E402
from src.explain import explain  # noqa: E402
from src.recourse_engine import find_recourse  # noqa: E402
from src.synthetic_generator import MODEL_FEATURES  # noqa: E402

bundle = joblib.load(config.MODEL_PATH)
model = bundle.model
APPROVE = bundle.approve_threshold
REFER = bundle.refer_threshold

FEATURE_RANGES = {
    "recharge_interval_cv": (0.05, 1.2),
    "transaction_frequency": (2, 60),
    "transaction_amount_stability": (0.05, 1.5),
    "inventory_turnover_sim": (1.0, 12.0),
    "digital_engagement_score": (0.0, 1.0),
    "loan_amount_requested": (5000, 150000),
    "business_vintage_months": (1, 240),
}
BAD = {
    "recharge_interval_cv": 1.15,
    "transaction_frequency": 3,
    "transaction_amount_stability": 1.4,
    "inventory_turnover_sim": 1.5,
    "digital_engagement_score": 0.02,
    "loan_amount_requested": 145000.0,
    "business_vintage_months": 3,
}
GOOD = {
    "recharge_interval_cv": 0.08,
    "transaction_frequency": 55,
    "transaction_amount_stability": 0.08,
    "inventory_turnover_sim": 11.5,
    "digital_engagement_score": 0.97,
    "loan_amount_requested": 8000.0,
    "business_vintage_months": 235,
}
MID = {
    "recharge_interval_cv": 0.6,
    "transaction_frequency": 14,
    "transaction_amount_stability": 0.7,
    "inventory_turnover_sim": 6.5,
    "digital_engagement_score": 0.45,
    "loan_amount_requested": 55000.0,
    "business_vintage_months": 120,
}

keys = list(FEATURE_RANGES)
hits = []
for n_good in (3, 4):
    for good_keys in itertools.combinations(keys, n_good):
        for levels in itertools.product((0, 1, 2), repeat=len(keys)):  # 0 bad, 1 mid, 2 good
            x = {"age": 42.0}
            for k, lv in zip(keys, levels):
                src = BAD if lv == 0 else MID if lv == 1 else GOOD
                x[k] = src[k]
            p = model.predict_one({f: float(x[f]) for f in MODEL_FEATURES})
            if not (0.715 <= p < APPROVE):
                continue
            exp = explain(model, {f: float(x[f]) for f in MODEL_FEATURES})
            raises = [c for c in exp["contributions"] if c["effect"] == "raises"]
            lowers = [c for c in exp["contributions"] if c["effect"] == "lowers"]
            if len(raises) < 3 or len(lowers) < 3:
                continue
            rec = find_recourse(model, {f: float(x[f]) for f in MODEL_FEATURES}, APPROVE)
            if rec["status"] != "found":
                continue
            if len(rec["changes"]) < 2:
                continue
            small = []
            for ch in rec["changes"]:
                lo, hi = FEATURE_RANGES[ch["feature"]]
                frac = abs(ch["suggested"] - ch["current"]) / (hi - lo)
                small.append((ch["feature"], round(frac * 100, 2)))
            if min(f for _, f in small) >= 5:
                continue
            hits.append((p, len(raises), len(lowers), len(rec["changes"]), small, x))
            if len(hits) >= 120:
                break
        if len(hits) >= 120:
            break
    if len(hits) >= 120:
        break

print(f"{len(hits)} hits")
hits.sort(key=lambda h: (abs(h[0] - 0.75), -h[1]))
for p, r, l, n, small, x in hits[:10]:
    print(f"\nP={p:.4f} raises={r} lowers={l} changes={n} small={small}")
    print("   ", {k: x[k] for k in keys}, "age", x["age"])
    exp = explain(model, {f: float(x[f]) for f in MODEL_FEATURES})
    for c in exp["contributions"]:
        print(f"     {c['effect']:7s} {c['feature']:30s} {c['shap']:+.4f} :: {c['reason']}")
