"""The signed-in applicant's own application and passport, and public passport verification."""

import hashlib

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from src.api.deps import FORBIDDEN, UNAUTHENTICATED, require
from src.api.routes.score import applicant_detail
from src.api.schemas import ApplicantDetail, ConsentPurposes, CreditPassport, PassportVerification
from src.api.service import persist_score
from src.db.models import ConsentEvent
from src.ledger import ledger_lock
from src.api.service import ScoringService, get_service
from src.db.models import Applicant, User
from src.db.session import get_db
from src.passport import band_and_range, build_passport, passport_index

router = APIRouter(tags=["passport"])
# Passport verification is public by design: anyone holding a passport may check its code.
public_router = APIRouter(tags=["passport"])

ME_DOC = ("The signed-in applicant's newest application (an applicant account only; 403 for "
          "staff). 404 when the account has no application yet (new accounts create one in "
          "the welcome wizard).")
ME_RESPONSES = {401: UNAUTHENTICATED, 403: FORBIDDEN, 404: {"description": "No application yet"}}


def my_applicant(db: Session, user: User, case: str | None = None) -> Applicant:
    """The newest application, or with `case` the named one (only ever one of the user's own)."""
    q = db.query(Applicant).filter(Applicant.user_id == user.id)
    if case:
        q = q.filter(Applicant.public_id == case)
    a = q.order_by(Applicant.id.desc()).first()
    if a is None:
        raise HTTPException(404, "You have no application yet")
    return a


class StartApplication(BaseModel):
    """Leaving the welcome wizard's consent step: the consent the applicant chose."""
    model_config = ConfigDict(extra="forbid")
    consent: ConsentPurposes


def connected_profile(user: User) -> dict:
    """The inputs the applicant's connected data sources (UPI, recharge, GST) would supply.
    This is a research prototype on synthetic data: the profile is one draw from the
    synthetic generator, seeded by the account's public id (so it is the same on every
    try, and different per account). No real data is ever read."""
    from src.synthetic_generator import MODEL_FEATURES, generate_synthetic_applicants
    seed = int.from_bytes(hashlib.sha256(user.public_id.encode()).digest()[:4], "big")
    row = generate_synthetic_applicants(32, seed=seed).iloc[0]
    return {f: float(row[f]) for f in MODEL_FEATURES} | {"age": float(row["age"])}


@router.post("/me/application", response_model=ApplicantDetail, status_code=201,
             summary="Start my application (the welcome wizard)",
             description="Applicant accounts only. Records the consent chosen in the wizard (a "
                         "ledger event) and, with consent to use the data for a decision, creates "
                         "the applicant's application from their connected data sources "
                         "(synthetic in this prototype) and records the model's decision. 409 when "
                         "the account already has an application; 422 without decision consent.",
             responses={**ME_RESPONSES, 409: {"description": "This account already has an application"},
                        422: {"description": "Consent to use the data for a decision is required"}})
def start_application(req: StartApplication, user: User = Depends(require("applicant")),
                      db: Session = Depends(get_db), svc: ScoringService = Depends(get_service)):
    if db.query(Applicant.id).filter(Applicant.user_id == user.id).first():
        raise HTTPException(409, "This account already has an application")
    if not req.consent.decision:
        raise HTTPException(422, "Consent to use your data for a decision is needed to start an application")
    features = connected_profile(user)
    a = Applicant(reference=None, source="live", user_id=user.id, org_id=user.org_id, **features)
    db.add(a)
    db.flush()
    with ledger_lock:
        db.add(ConsentEvent(applicant=a, actor=f"applicant:{user.public_id}", decision=req.consent.decision,
                            human_review=req.consent.human_review, research=req.consent.research))
        db.commit()
    persist_score(db, a, svc.score(features), source="live")
    db.refresh(a)
    return applicant_detail(a)


@router.get("/me/applicant", response_model=ApplicantDetail,
            summary="My own application", description=ME_DOC, responses=ME_RESPONSES)
def get_my_applicant(case: str | None = Query(None, max_length=64, description="One of my applications (default: the newest)"),
                     user: User = Depends(require("applicant")), db: Session = Depends(get_db)):
    return applicant_detail(my_applicant(db, user, case))


@router.get("/me/applications", summary="All my loan applications, newest first",
            description="Applicant accounts only: one row per application with its latest decision, "
                        "for switching between loans on My result, Improve and Credit Passport.",
            responses={401: UNAUTHENTICATED, 403: FORBIDDEN})
def my_applications(user: User = Depends(require("applicant")), db: Session = Depends(get_db)):
    rows = (db.query(Applicant).filter(Applicant.user_id == user.id)
            .order_by(Applicant.id.desc()).all())
    out = []
    for a in rows:
        last = a.score_logs[-1] if a.score_logs else None
        out.append({"applicant_id": a.public_id, "reference": a.reference,
                    "loan_amount_requested": a.loan_amount_requested, "created_at": a.created_at,
                    "decision": last.decision if last else None,
                    "scored_at": last.scored_at if last else None})
    return out


@router.get("/me/passport", response_model=CreditPassport,
            summary="My Credit Passport",
            description=ME_DOC + " 409 while the application has no decision yet.",
            responses={**ME_RESPONSES, 409: {"description": "No recorded decision yet"}})
def my_passport(case: str | None = Query(None, max_length=64, description="One of my applications (default: the newest)"),
                user: User = Depends(require("applicant")), db: Session = Depends(get_db),
                svc: ScoringService = Depends(get_service)):
    a = my_applicant(db, user, case)
    if not a.score_logs:
        raise HTTPException(409, "Your application has no recorded decision yet")
    bins = (svc.model_card().get("reliability") or {}).get("bins") or []
    return build_passport(a, a.score_logs[-1], bins)


@public_router.get(
    "/verify/{code}", response_model=PassportVerification,
    summary="Verify a Credit Passport code",
    description=(
        "Matches a passport verification code (SHA-256 of the canonical recorded decision row, "
        "64 hex characters) to the decision it was issued for and returns what the passport "
        "itself shows: the probability **band and its 95% range**, the model version, when it was "
        "recorded (to the minute), and the synthetic-data flag. **No PII**: no applicant id, reference, name, "
        "features, decision reasons or exact probability. The code changes if the row is "
        "altered, so a tampered decision no longer verifies (404). Codes are unguessable "
        "(256-bit); a miss reveals nothing."),
    responses={404: {"description": "No recorded decision matches this code"},
               422: {"description": "Not a 64-character hex code"}},
)
def verify_code(code: str = Path(..., pattern="^[0-9a-fA-F]{64}$",
                                 description="The 64-hex verification code printed on the passport"),
                db: Session = Depends(get_db), svc: ScoringService = Depends(get_service)):
    log = passport_index.find(db, code.lower())
    if log is None:
        raise HTTPException(404, "No recorded decision matches this code")
    bins = (svc.model_card().get("reliability") or {}).get("bins") or []
    band, probability_range = band_and_range(log, bins)
    # Rounded to the minute: an exact (microsecond) timestamp is unique to one decision and
    # could be joined to other records to re-identify the applicant.
    scored = log.scored_at.replace(second=0, microsecond=0)
    return {"valid": True, "band": band, "probability_range": probability_range,
            "model_version": log.model_version, "scored_at": scored, "synthetic": True}
