"""Applicant self-service: request a human review, see who looked at the case, see where the
data comes from. Plus the staff side of the access log (an officer opening the reasons).
Signed-in accounts only (src/api/deps.py)."""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from src import config
from src import demo_review_requests
from src.api.deps import NOT_FOUND, applicant_for, require
from src.api.routes.identity import ME_DOC as IDENTITY_DOC, ME_RESPONSES, my_applicant
from src.api.schemas import (AccessIn, CaseEventOut, DataSourceOut, DataSourceSyncIn, DataSourceSyncOut, ReviewRequestIn,
                             TeachbackIn, TeachbackOut, TimelineItem)
from src.db.models import CaseEvent, TeachbackEvent, User
from src.db.session import get_db
from src.ledger import ledger_lock

router = APIRouter(tags=["applicant"])


def _case_out(ev: CaseEvent) -> dict:
    return {"id": ev.id, "applicant_id": ev.applicant.public_id, "created_at": ev.created_at, "actor": ev.actor,
            "kind": ev.kind, "detail": ev.detail, "row_hash": ev.row_hash}


def _append(db: Session, ev: CaseEvent) -> CaseEvent:
    with ledger_lock:
        db.add(ev)
        db.commit()
    db.refresh(ev)
    return ev

def _aware(dt: datetime) -> datetime:
    """Normalize SQLite and timezone-aware timestamps to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)

@router.post("/me/review-request", response_model=CaseEventOut, status_code=201,
             summary="Ask for a person to review my decision (in the ledger)",
             description=IDENTITY_DOC + " Appends a `review_request` event to the hash-chained "
                         "`case_events` table (checked by GET /api/ledger/verify). 409 while "
                         "consent for human review is withdrawn: a person cannot review what "
                         "the applicant asked no person to see.",
             responses={**ME_RESPONSES, 409: {"description": "Consent for human review is withdrawn"}})
def request_review(req: ReviewRequestIn, user: User = Depends(require("applicant")), db: Session = Depends(get_db)):
    a = my_applicant(db, user)
    latest = a.consent_events[-1] if a.consent_events else None

    if latest is not None and not latest.human_review:
        raise HTTPException(409, "Allow a person to review your reasons first (Consent)")

    message = (req.message or "").strip() or None

    # Read-only demo: store temporarily without modifying the database.
    if config.demo_mode() and config.read_only():
        ev = demo_review_requests.add_review_request(
            applicant_id=a.id,
            public_id=a.public_id,
            org_id=a.org_id,
            actor=f"applicant:{user.public_id}",
            message=message,
        )
        return {
            "id": ev["id"],
            "applicant_id": ev["public_id"],
            "created_at": ev["created_at"],
            "actor": ev["actor"],
            "kind": "review_request",
            "detail": ev["detail"],
            "row_hash": None,
        }

    # Normal writable mode: retain the permanent hash-chained ledger.
    ev = _append(
        db,
        CaseEvent(
            applicant=a,
            actor=f"applicant:{user.public_id}",
            kind="review_request",
            detail={"message": message} if message else {},
        ),
    )
    return _case_out(ev)


@router.post("/applicants/{applicant_id}/access", response_model=CaseEventOut, status_code=201,
             summary="Record that staff opened an applicant's reasons",
             description="Called by the officer console when a case's reasons are opened, so the "
                         "applicant's timeline can show it. Officers only, for their organisation's "
                         "cases; the signed-in officer is recorded as the actor. Hash-chained in "
                         "`case_events`.",
             responses={403: {"description": "Not an officer"}, 404: NOT_FOUND})
def record_access(applicant_id: str, req: AccessIn, user: User = Depends(require("officer")),
                  db: Session = Depends(get_db)):
    a = applicant_for(applicant_id, user, db)
    ev = _append(db, CaseEvent(applicant=a, actor=user.employee_id or user.public_id, kind="access",
                               detail={"what": req.what}))
    return _case_out(ev)


@router.get("/me/timeline", response_model=list[TimelineItem],
            summary="Everything that happened to my application, newest first",
            description=IDENTITY_DOC + " Submission, each model decision (decision only, never "
                        "the probability), officer overrides, consent changes, review requests "
                        "and staff access to the reasons.",
            responses=ME_RESPONSES)
def my_timeline(user: User = Depends(require("applicant")), db: Session = Depends(get_db)):
    a = my_applicant(db, user)
    ranked = [
        (0, {"at": a.created_at, "kind": "submitted", "by": "you", "detail": {}}),
        *((1, {"at": c.created_at, "kind": "consent", "by": "you",
               "detail": {"decision": c.decision, "human_review": c.human_review, "research": c.research}})
          for c in a.consent_events),
        *((2, {"at": s.scored_at, "kind": "decision", "by": "model",
               "detail": {"decision": s.decision, "model_version": s.model_version}})
          for s in a.score_logs),
        *((3, {"at": e.created_at, "kind": "override", "by": "officer", "detail": {"decision": e.decision}})
          for e in a.audit_events if e.kind == "override"),
        *((4, {"at": e.created_at, "kind": e.kind, "by": "you" if e.kind == "review_request" else "officer",
               "detail": dict(e.detail or {})})
          for e in a.case_events),
        *((5, {"at": e["created_at"], "kind": "review_request", "by": "you",
        "detail": dict(e["detail"])})
        for e in demo_review_requests.get_applicant_requests(a.id)),
    ]
    return [
        item
        for _, item in sorted(
        ranked,
        key=lambda pair: (_aware(pair[1]["at"]), pair[0]),
        reverse=True,
        )
    ]


@router.get("/me/data-sources", response_model=list[DataSourceOut],
            summary="Where my data comes from",
            description=IDENTITY_DOC + " One entry per source (UPI, mobile recharge, GST): the model "
                        "inputs it feeds, the demo's retention policy in days, when this "
                        "application's data was captured, and whether it is in use (false while "
                        "consent for decisions is withdrawn).",
            responses=ME_RESPONSES)
def my_data_sources(user: User = Depends(require("applicant")), db: Session = Depends(get_db)):
    a = my_applicant(db, user)
    latest = a.consent_events[-1] if a.consent_events else None
    in_use = latest.decision if latest is not None else True
    return [{"id": s["id"], "features": list(s["features"]), "retention_days": s["retention_days"],
             "last_sync": a.created_at, "in_use": in_use} for s in config.DATA_SOURCES]


@router.post("/me/data-sources/sync", response_model=DataSourceSyncOut,
             summary="Re-check one data source (writes nothing)",
             description=IDENTITY_DOC + " Re-reads a source for this application. The demo's "
                         "sources are synthetic and were captured once, when the application "
                         "started, so a sync finds no new records (`new_records` 0) and changes "
                         "neither the inputs nor the decision; it reports when it checked. "
                         "409 while consent for decisions is withdrawn (the source is not in use).",
             responses={**ME_RESPONSES, 409: {"description": "Consent for decisions is withdrawn"}})
def sync_data_source(req: DataSourceSyncIn, user: User = Depends(require("applicant")), db: Session = Depends(get_db)):
    a = my_applicant(db, user)
    latest = a.consent_events[-1] if a.consent_events else None
    if latest is not None and not latest.decision:
        raise HTTPException(409, "Consent for decisions is withdrawn, so this source is not in use")
    return {"id": req.source, "checked_at": datetime.now(timezone.utc), "last_sync": a.created_at,
            "new_records": 0, "synthetic": True}


@router.post(
    "/me/teachback",
    response_model=TeachbackOut,
    status_code=201,
    summary="Record an anonymised teach-back comprehension check",
    description=(
        "Evaluates two plain comprehension questions against the applicant's latest decision "
        "and stores ONLY anonymised correctness counts per language (`teachback_events`) with "
        "no user or applicant identifier."
    ),
    responses={**ME_RESPONSES, 409: {"description": "No recorded decision yet"}},
)
def record_teachback(req: TeachbackIn, user: User = Depends(require("applicant")), db: Session = Depends(get_db)):
    a = my_applicant(db, user)
    if not a.score_logs:
        raise HTTPException(409, "No recorded decision yet")
    latest = a.score_logs[-1]
    expected_q1 = {"APPROVE": "approved", "REFER": "review", "REJECT": "below"}[latest.decision]
    q1_ok = req.q1_choice == expected_q1
    q2_ok = req.q2_choice == "estimate_only"
    all_ok = q1_ok and q2_ok
    db.add(TeachbackEvent(
        language=req.language,
        decision=latest.decision,
        q1_correct=q1_ok,
        q2_correct=q2_ok,
        all_correct=all_ok,
    ))
    db.commit()
    return {
        "recorded": True,
        "q1_correct": q1_ok,
        "q2_correct": q2_ok,
        "all_correct": all_ok,
        "expected_q1": expected_q1,
        "expected_q2": "estimate_only",
    }
