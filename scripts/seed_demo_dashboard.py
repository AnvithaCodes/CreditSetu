"""
Seed the demo application the applicant dashboard reads.

The dashboard is read-only: it looks for the applicant with reference
DEMO-DASH and renders that application. This script creates it once (it is a
no-op when the reference already exists) with a synthetic profile that sits
right on the policy lines, so the honest-range and officer-review states are
the ones a visitor actually sees.

Run:  .venv/Scripts/python.exe scripts/seed_demo_dashboard.py
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import joblib  # noqa: E402

from src import config  # noqa: E402
from src.db.models import Applicant, ScoreLog  # noqa: E402
from src.db.session import SessionLocal, init_db  # noqa: E402
from src.demo_seed import ensure_demo_users  # noqa: E402
from src.explain import explain  # noqa: E402
from src.recourse_engine import find_recourse  # noqa: E402
from src.synthetic_generator import MODEL_FEATURES  # noqa: E402

REFERENCE = "DEMO-DASH"
# The demo applicant account (src/demo_seed.py DEMO_USERS, "asha") this application belongs to.
OWNER = "asha@example.in"

# A small shop: regular recharges and steady amounts, but few digital payments,
# a new business and slow stock. P lands on the policy lines.
PROFILE = {
    "recharge_interval_cv": 0.08,
    "transaction_frequency": 3.0,
    "transaction_amount_stability": 0.7,
    "inventory_turnover_sim": 1.5,
    "digital_engagement_score": 0.02,
    "loan_amount_requested": 55000.0,
    "business_vintage_months": 3.0,
    "age": 42.0,
}


def main() -> int:
    # Recourse sentences contain "->" arrows (U+2192); a redirected Windows console is cp1252,
    # which crashed the script AFTER it had committed. Never let logging fail the seed.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    db = SessionLocal()
    try:
        init_db()                       # adds the account columns to an older database
        asha = ensure_demo_users(db)["asha"]
        existing = db.query(Applicant).filter(Applicant.reference == REFERENCE).first()
        if existing is not None:
            if existing.user_id != asha.id:   # applicants are not append-only; link the account
                existing.owner, existing.user_id = OWNER, asha.id
                db.commit()
                print(f"linked {REFERENCE} (applicant {existing.public_id}) to {asha.public_id}")
            else:
                print(f"already seeded: {REFERENCE} (applicant {existing.public_id}) for {asha.public_id}")
            return 0

        bundle = joblib.load(config.MODEL_PATH)
        model = bundle.model
        x = {f: float(PROFILE[f]) for f in MODEL_FEATURES}
        p = model.predict_one(x)
        exp = explain(model, x)
        rec = find_recourse(model, x, bundle.approve_threshold)
        decision = "APPROVE" if p >= bundle.approve_threshold else (
            "REFER" if p >= bundle.refer_threshold else "REJECT")

        applicant = Applicant(reference=REFERENCE, source="live", owner=OWNER, user_id=asha.id,
                              **{k: v for k, v in PROFILE.items()})
        db.add(applicant)
        db.flush()
        db.add(ScoreLog(
            applicant=applicant,
            source="live",
            raw_score=exp["raw_probability"],
            calibrated_score=p,
            decision=decision,
            approve_threshold=bundle.approve_threshold,
            refer_threshold=bundle.refer_threshold,
            model_version=bundle.version,
            shap_values=[{k: c[k] for k in ("feature", "value", "shap")}
                         for c in exp["contributions"]],
            shap_units=exp["units"][:64],
            recourse_status=rec["status"],
            recourse_suggestions=rec["changes"] or None,
            recourse_cost=rec["cost"],
            recourse_new_score=rec["new_probability"],
            recourse_violations=rec["violations"] or None,
            notes=json.dumps({"explanation": exp, "recourse": rec, "stability": None}),
        ))
        db.commit()
        print(f"seeded {REFERENCE} as applicant {applicant.public_id}")
        print(f"  P={p:.4f} decision={decision} recourse={rec['status']} changes={len(rec['changes'])}")
        for c in exp["contributions"]:
            print(f"  {c['effect']:7s} {c['feature']:30s} {c['shap']:+.4f} :: {c['reason']}")
        for ch in rec["changes"]:
            print(f"  step {ch['feature']}: {ch['current']:.4g} -> {ch['suggested']:.4g} :: {ch['plain_text']}")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    import json  # noqa: E402  (used by persist above)
    sys.exit(main())
