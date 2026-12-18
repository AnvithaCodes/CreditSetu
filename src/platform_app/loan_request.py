"""Score a business owner's loan request from what they entered and from their own books.

An applicant who submits a loan application with consent gets it scored here, once, with the
same served model and the same audit ledger as every other decision. The result lands in the
officer queue (an Applicant row plus its ScoreLog, published to the live stream), on the
applicant's own Home and My result pages, and against the enterprise as a saved assessment
linked to the application, so the review team sees what the request was based on.

Where each of the seven model inputs comes from is recorded with it:

* loan_amount_requested: the amount the applicant typed (applicant_entry).
* business_vintage_months: the enterprise's established date (enterprise_profile).
* transaction_frequency and transaction_amount_stability: the enterprise's own books, from
  income and expense on its business bank and wallet accounts (enterprise_books). Transfers
  between the owner's own accounts are not activity and are left out.
* recharge_interval_cv, inventory_turnover_sim, digital_engagement_score: the books cannot
  show these, so they come from the applicant's connected data sources (connected_source),
  which are synthetic in this prototype (src/api/routes/identity.py: connected_profile).

When the books are too thin to measure the two activity inputs, those also come from the
connected sources, and the reason is stated. Nothing here changes the model, its calibration
or its thresholds: this only decides where the inputs come from.
"""
from __future__ import annotations

import statistics
from datetime import date
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import select

from src.synthetic_generator import FEATURE_META

from .core import Enterprise, IdentityLink, User

LIMITS = {name: (spec["min"], spec["max"]) for name, spec in FEATURE_META.items()}
MIN_AMOUNT, MAX_AMOUNT = LIMITS["loan_amount_requested"]
DIGITAL = {"bank", "wallet"}
MIN_DIGITAL_ROWS = 10          # fewer than this and a frequency or variability is noise
MIN_SPAN_DAYS = 28             # at least about a month of activity

SOURCE_LABELS = {
    "applicant_entry": "your application",
    "enterprise_profile": "the enterprise's established date",
    "enterprise_books": "the enterprise's books (bank and wallet income and expense)",
    "connected_source": "connected data sources (synthetic in this prototype)",
}


def check_amount(amount: Decimal) -> None:
    """Refuse an amount the model cannot honestly score, before anything is written."""
    if not MIN_AMOUNT <= float(amount) <= MAX_AMOUNT:
        raise HTTPException(422, f"The credit model covers loans from ₹{MIN_AMOUNT:,.0f} to "
                                 f"₹{MAX_AMOUNT:,.0f}. Enter an amount in that range to have this "
                                 "request scored.")


def desktop_account(db, desktop_db, user: User):
    """The scoring-side account linked to this workspace profile (it owns the applications)."""
    from src.db.models import User as DesktopUser
    link = db.scalar(select(IdentityLink).where(IdentityLink.platform_user_id == user.id))
    account = desktop_db.get(DesktopUser, link.desktop_user_id) if link else None
    if account is None:
        raise HTTPException(409, "This workspace profile has no linked applicant account to score for")
    return account


def _clamp(name: str, value: float) -> tuple[float, bool]:
    low, high = LIMITS[name]
    clamped = min(max(value, low), high)
    return clamped, clamped != value


def months_trading(established: date, today: date | None = None) -> int:
    today = today or date.today()
    months = (today.year - established.year) * 12 + today.month - established.month
    if today.day < established.day:
        months -= 1
    return max(months, 0)


def book_activity(db, enterprise_id: int) -> dict:
    """Bank and wallet activity per month, and how much the amounts vary (coefficient of
    variation), from the enterprise's business accounts. None when the books are too thin."""
    from .registry import Account, Transaction
    rows = db.execute(
        select(Transaction.posted_on, Transaction.amount, Account.category)
        .join(Account, (Account.id == Transaction.account_id)
              & (Account.enterprise_id == Transaction.enterprise_id))
        .where(Transaction.enterprise_id == enterprise_id, Account.purpose == "business",
               Transaction.kind != "transfer")
    ).all()
    digital = [(posted, float(amount)) for posted, amount, category in rows if category in DIGITAL]
    if len(digital) < MIN_DIGITAL_ROWS:
        return {"usable": False, "reason": f"only {len(digital)} bank or wallet transactions in the books "
                                           f"(at least {MIN_DIGITAL_ROWS} are needed)"}
    days = [posted for posted, _ in digital]
    span_days = (max(days) - min(days)).days + 1
    if span_days < MIN_SPAN_DAYS:
        return {"usable": False, "reason": f"the books cover only {span_days} days (at least {MIN_SPAN_DAYS} are needed)"}
    months = span_days / 30.4375
    amounts = [amount for _, amount in digital]
    return {
        "usable": True, "rows": len(digital), "months": round(months, 1),
        "transaction_frequency": len(digital) / months,
        "transaction_amount_stability": statistics.pstdev(amounts) / statistics.mean(amounts),
    }


def owner_account(db, desktop_db, enterprise: Enterprise):
    """The scoring-side account of the enterprise's owner, or None when it has none."""
    from src.db.models import User as DesktopUser
    link = db.scalar(select(IdentityLink).where(IdentityLink.platform_user_id == enterprise.owner_id))
    return desktop_db.get(DesktopUser, link.desktop_user_id) if link else None


def model_inputs(db, desktop_db, enterprise: Enterprise) -> dict:
    """What the model would read from this enterprise's records today, read-only: the same
    derivation a loan request uses, without the amount (the owner enters that per request)."""
    owner = owner_account(db, desktop_db, enterprise)
    activity = book_activity(db, enterprise.id)
    if owner is None:
        return {"available": False, "reason": "The owner has no linked applicant account.",
                "activity": activity, "inputs": []}
    features, sources, notes = request_features(db, owner, enterprise, Decimal(MIN_AMOUNT))
    from src.synthetic_generator import MODEL_FEATURES
    rows = [{"feature": name, "label": name.replace("_", " ").capitalize(), "value": features[name],
             "min": LIMITS[name][0], "max": LIMITS[name][1], "source": sources[name],
             "source_label": SOURCE_LABELS[sources[name]]}
            for name in MODEL_FEATURES if name != "loan_amount_requested"]
    return {"available": True, "inputs": rows, "notes": notes, "activity": activity,
            "amount": {"min": MIN_AMOUNT, "max": MAX_AMOUNT,
                       "note": "Entered by the owner on each loan request."}}


def request_features(db, desktop, enterprise: Enterprise, amount: Decimal) -> tuple[dict, dict, list[str]]:
    """The seven model inputs (plus age, context only), where each came from, and notes."""
    from src.api.routes.identity import connected_profile
    connected = connected_profile(desktop)
    features = {name: connected[name] for name in ("recharge_interval_cv", "inventory_turnover_sim",
                                                   "digital_engagement_score", "age")}
    sources = {name: "connected_source" for name in ("recharge_interval_cv", "inventory_turnover_sim",
                                                     "digital_engagement_score")}
    notes: list[str] = []
    features["loan_amount_requested"], sources["loan_amount_requested"] = float(amount), "applicant_entry"

    months, clipped = _clamp("business_vintage_months", float(months_trading(enterprise.established)))
    features["business_vintage_months"], sources["business_vintage_months"] = months, "enterprise_profile"
    if clipped:
        notes.append("Business age was set to the nearest value the model covers (1 to 240 months).")

    activity = book_activity(db, enterprise.id)
    if activity["usable"]:
        for name in ("transaction_frequency", "transaction_amount_stability"):
            value, clipped = _clamp(name, activity[name])
            features[name], sources[name] = round(value, 4), "enterprise_books"
            if clipped:
                notes.append(f"{name.replace('_', ' ').capitalize()} from the books was outside the "
                             "model's range and was set to the nearest covered value.")
        notes.append(f"Activity measured from {activity['rows']} bank and wallet transactions "
                     f"over {activity['months']} months.")
    else:
        for name in ("transaction_frequency", "transaction_amount_stability"):
            features[name], sources[name] = connected[name], "connected_source"
        notes.append(f"Activity came from connected data sources because {activity['reason']}.")
    return features, sources, notes


def score_request(db, desktop_db, service, user: User, enterprise: Enterprise, application, consent) -> dict:
    """Score the request, record it in the decision ledger and link it to the application.

    `db` is the workspace session, `desktop_db` the scoring-side session (both are request
    dependencies, so tests can point them at a temporary database)."""
    from src.api.schemas import ScoreResponse
    from src.api.service import persist_score
    from src.db.models import Applicant, ConsentEvent
    from src.ledger import ledger_lock
    from .core import audit
    from .registry import Assessment, _commit

    desktop = desktop_account(db, desktop_db, user)
    features, sources, notes = request_features(db, desktop, enterprise, application.requested_amount)
    reference = f"{application.title} · {enterprise.name}"[:64]
    applicant = Applicant(reference=reference, source="live", user_id=desktop.id,
                          org_id=desktop.org_id, **features)
    desktop_db.add(applicant)
    desktop_db.flush()
    with ledger_lock:
        desktop_db.add(ConsentEvent(applicant=applicant, actor=f"applicant:{desktop.public_id}",
                                    decision=True, human_review=consent.human_review,
                                    research=consent.research))
        desktop_db.commit()
    model_inputs = {k: v for k, v in features.items() if k != "age"}
    result = service.score(features)
    log = persist_score(desktop_db, applicant, result, source="live")

    saved = ScoreResponse.model_validate(result).model_dump(mode="json")
    saved["input_sources"] = sources
    saved["case_id"] = applicant.public_id          # the scored case in the officer queue
    assessment = Assessment(enterprise_id=enterprise.id, provenance="model_generated",
                            features=model_inputs, result=saved,
                            sample_label=f"Applicant request: {application.title}"[:160])
    db.add(assessment)
    db.flush()
    audit(db, user, "created", Assessment.__tablename__, assessment.id, enterprise.id)
    if application.assessment_id is None:
        application.assessment_id = assessment.id
    _commit(db)
    return {
        "decision": log.decision,
        "applicant_id": applicant.public_id,
        "assessment_id": assessment.id,
        "input_sources": sources,
        "source_labels": {name: SOURCE_LABELS[src] for name, src in sources.items()},
        "notes": notes,
    }
