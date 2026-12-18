from datetime import datetime, timezone
from statistics import median

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from src.api.deps import FORBIDDEN, NOT_FOUND, UNAUTHENTICATED, applicant_for, applicant_query, current_user, require
from src.api.schemas import (ApplicantDetail, ApplicantFeatures, ApplicantSummary, AuditEntry,
                             AuditEventOut, ConsentEventOut, ConsentRequest, CreditPassport,
                             NoteRequest, OverrideRequest, PortfolioSummary, ScoreRequest, ScoreResponse,
                             WhatIfResponse)
from src.api.service import ScoringService, get_service, log_to_response, persist_score
from src.ledger import ledger_lock
from src.db.models import Applicant, AuditEvent, ConsentEvent, ScoreLog, User
from src.live import override_payload, publish_safely
from src.passport import build_passport, consent_in_force
from src.db.session import get_db

router = APIRouter(tags=["scoring"])
NOT_YOURS = {401: UNAUTHENTICATED, 403: FORBIDDEN, 404: NOT_FOUND}


def _default_org_id(db: Session) -> str:
    from src.api.routes.auth import default_org      # lazy: auth imports this module's peers
    return default_org(db).id

FEATURE_FIELDS = list(ApplicantFeatures.model_fields)

# Fixed 10 bands of calibrated probability (0.0-0.1, 0.1-0.2, ... 0.9-1.0) for the
# overview histogram; the UI overlays the live approve/refer thresholds on top.
BAND_EDGES = [i / 10 for i in range(11)]


def _with_similarity(response: dict, result: dict) -> dict:
    """Add the live constellation position / neighbours (not persisted) to a stored response."""
    return {**response, "position": result.get("position"), "neighbours": result.get("neighbours")}


@router.post("/score", response_model=ScoreResponse, responses={403: FORBIDDEN})
def score_applicant(req: ScoreRequest, db: Session = Depends(get_db),
                    svc: ScoringService = Depends(get_service),
                    user: User = Depends(require("officer"))):
    """Staff only (officer accounts, which include the supervisor, compliance and admin
    governance roles): score an application entered for the officer's organisation and append
    the decision to the audit log.

    Applicants cannot score themselves here: their inputs must come from their connected data
    sources, so they start exactly one application with `POST /api/me/application` and explore
    changes with `POST /api/whatif`, which persists nothing.

    `position` and `neighbours` place the applicant on the constellation -- a similarity
    map, not a risk map: neighbours had similar inputs; distance is not a score. They are
    computed live and not stored in the audit log."""
    features = req.features.model_dump()
    result = svc.score(features)
    applicant = Applicant(reference=req.reference, source="live", user_id=None,
                          org_id=user.org_id or _default_org_id(db), **features)
    db.add(applicant)
    log = persist_score(db, applicant, result, source="live")
    return _with_similarity(log_to_response(log), result)


@router.post("/whatif", response_model=WhatIfResponse)
def what_if(features: ApplicantFeatures, svc: ScoringService = Depends(get_service),
            user: User = Depends(current_user)):
    """Re-score edited inputs without saving anything (powers the dashboard sliders).
    Includes the constellation position and 5 nearest neighbours (similarity map, not a
    risk map)."""
    return svc.whatif(features.model_dump())


def _utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


@router.get("/applicants", response_model=list[ApplicantSummary], responses={403: FORBIDDEN})
def list_applicants(limit: int = Query(50, ge=1, description="Newest applicants to return (capped at 10000)"),
                    db: Session = Depends(get_db), user: User = Depends(require("officer"))):
    """Newest applicants first with their latest decision (the officer queue): the officer's
    own organisation only, with the officer's latest override of that score. One query for
    the applicants, one for their score rows and one for their audit rows, so 10k rows stay a
    three-query read."""
    rows = (applicant_query(db, user)
            .options(selectinload(Applicant.score_logs), selectinload(Applicant.audit_events))
            .order_by(Applicant.id.desc()).limit(min(limit, 10000)).all())
    out = []
    for a in rows:
        latest = a.score_logs[-1] if a.score_logs else None
        overrides = [e for e in a.audit_events if e.kind == "override" and (
            latest is None or _utc(e.created_at) >= _utc(latest.scored_at))]
        last = max(overrides, key=lambda e: (_utc(e.created_at), e.id)) if overrides else None
        out.append({
            "override": None if last is None else {
                "decision": last.decision, "at": last.created_at, "actor": last.actor},
            "applicant_id": a.public_id, "reference": a.reference, "created_at": a.created_at,
            "source": a.source, "n_scores": len(a.score_logs),
            "latest": None if latest is None else {
                "score_id": latest.id, "scored_at": latest.scored_at,
                "model_version": latest.model_version, "probability": latest.calibrated_score,
                "raw_probability": latest.raw_score, "decision": latest.decision,
                "recourse_status": latest.recourse_status,
                "top_k_stability": latest.top_k_stability, "source": latest.source},
        })
    return out


@router.get("/portfolio/summary", response_model=PortfolioSummary, responses={403: FORBIDDEN})
def portfolio_summary(
        include_simulation: bool = Query(
            True, description="When false, simulated applicants and simulated score rows "
                              "(source='simulation') are excluded from every aggregate"),
        db: Session = Depends(get_db), svc: ScoringService = Depends(get_service),
        user: User = Depends(require("officer"))):
    """Overview aggregates for the officer queue, one row per applicant (its latest
    decision): pending refers, approval rate, median submit-to-decision time, the
    served model version with a drift flag, and a 10-band probability histogram.

    Operational data only (the database); research results never come from here.
    `simulation_scores` counts the simulated rows inside these aggregates."""
    aq = applicant_query(db, user)
    lq = (db.query(ScoreLog).join(Applicant, ScoreLog.applicant_id == Applicant.id)
          .filter(Applicant.org_id == user.org_id))
    if not include_simulation:
        aq = aq.filter(func.coalesce(Applicant.source, "live") != "simulation")
        lq = lq.filter(func.coalesce(Applicant.source, "live") != "simulation",
                       func.coalesce(ScoreLog.source, "live") != "simulation")
    applicants = {a.id: a for a in aq.all()}
    logs = lq.order_by(ScoreLog.id).all()
    latest = {}
    for log in logs:
        latest[log.applicant_id] = log          # relationship order is id asc, so this keeps the newest

    decided = list(latest.values())
    approves = sum(1 for l in decided if l.decision == "APPROVE")
    pending_refers = sum(1 for l in decided if l.decision == "REFER")

    # Drift = more than one model version anywhere in the log (rescores after an update).
    versions = {l.model_version for l in logs}
    newest = max(logs, key=lambda l: l.id) if logs else None

    lag_hours = []
    for a_id, log in latest.items():
        a = applicants.get(a_id)
        if a is None or a.created_at is None or log.scored_at is None:
            continue
        lag_hours.append((log.scored_at - a.created_at).total_seconds() / 3600.0)

    counts = [0] * (len(BAND_EDGES) - 1)
    for log in decided:
        idx = min(int(log.calibrated_score * 10), len(counts) - 1)
        counts[max(idx, 0)] += 1
    bands = [{"label": f"{BAND_EDGES[i]:.1f}-{BAND_EDGES[i + 1]:.1f}",
              "lo": BAND_EDGES[i], "hi": BAND_EDGES[i + 1], "count": counts[i]}
             for i in range(len(counts))]

    return {
        "generated_at": datetime.now(timezone.utc),
        "total_applicants": len(applicants),
        "total_scores": len(logs),
        "simulation_scores": sum(1 for l in logs if l.source == "simulation"),
        "pending_refers": pending_refers,
        "approval_rate": (approves / len(decided)) if decided else None,
        "median_decision_hours": (median(lag_hours) if lag_hours else None),
        "model_version": newest.model_version if newest else None,
        "model_versions": len(versions),
        "drift": len(versions) > 1,
        "thresholds": svc.thresholds,
        "bands": bands,
    }


def _features(a):
    return {f: getattr(a, f) for f in FEATURE_FIELDS}


def _event_out(e: AuditEvent) -> dict:
    return {"id": e.id, "applicant_id": e.applicant.public_id, "created_at": e.created_at,
            "actor": e.actor, "kind": e.kind, "decision": e.decision, "reason": e.reason,
            "model_version": e.model_version,
            "thresholds": {"approve": e.approve_threshold, "refer": e.refer_threshold},
            "detail": e.detail, "prev_hash": e.prev_hash, "row_hash": e.row_hash}


def consent_out(c: ConsentEvent) -> dict:
    return {"id": c.id, "applicant_id": c.applicant.public_id, "created_at": c.created_at,
            "actor": c.actor,
            "purposes": {"decision": c.decision, "human_review": c.human_review,
                         "research": c.research},
            "prev_hash": c.prev_hash, "row_hash": c.row_hash}


def consent_summary(c: ConsentEvent) -> str:
    yn = lambda v: "yes" if v else "no"
    return (f"decision: {yn(c.decision)} · human review: {yn(c.human_review)} · "
            f"research: {yn(c.research)}")


def applicant_detail(a: Applicant) -> dict:
    return {"applicant_id": a.public_id, "reference": a.reference, "created_at": a.created_at,
            "features": _features(a), "history": [log_to_response(l) for l in a.score_logs],
            "audit": [_event_out(e) for e in a.audit_events],
            "consents": [consent_out(c) for c in a.consent_events]}


@router.get("/applicants/{applicant_id}", response_model=ApplicantDetail, responses=NOT_YOURS)
def get_applicant(applicant_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """One application: the owner, or an officer of its organisation (404 for anyone else)."""
    return applicant_detail(applicant_for(applicant_id, user, db))


@router.get("/applicants/{applicant_id}/passport", response_model=CreditPassport, responses=NOT_YOURS)
def get_passport(applicant_id: str, db: Session = Depends(get_db),
                 svc: ScoringService = Depends(get_service), user: User = Depends(current_user)):
    """Applicant-facing one-page summary of the latest recorded decision.

    Read-only: the passport never re-scores. The verification code is the
    SHA-256 of a canonical rendering of the immutable ScoreLog row, so a holder
    of the row can recompute it independently.
    """
    a = applicant_for(applicant_id, user, db)
    if not a.score_logs:
        raise HTTPException(409, "This application has no recorded decision yet")
    bins = (svc.model_card().get("reliability") or {}).get("bins") or []
    return build_passport(a, a.score_logs[-1], bins)


def _actor(user: User) -> str:
    """Who an officer action is recorded under: the signed-in officer, never client input."""
    return (user.employee_id or user.public_id)[:64]


@router.post("/applicants/{applicant_id}/override", response_model=AuditEventOut, responses=NOT_YOURS)
def override_decision(applicant_id: str, req: OverrideRequest, db: Session = Depends(get_db),
                      svc: ScoringService = Depends(get_service), user: User = Depends(require("officer"))):
    """Record an officer override as a new append-only audit event (officers only, for
    their organisation's cases; the actor is the signed-in officer). The original
    ScoreLog is untouched; the event snapshots the model version and thresholds
    that were in force (from the latest decision, or the live service). After the
    commit an 'override' and a 'summary' event go out on /api/stream/decisions."""
    a = applicant_for(applicant_id, user, db)
    latest = a.score_logs[-1] if a.score_logs else None
    if latest is not None:
        model_version = latest.model_version
        approve_t, refer_t = latest.approve_threshold, latest.refer_threshold
    else:
        model_version, approve_t, refer_t = svc.version, svc.thresholds["approve"], svc.thresholds["refer"]
    ev = AuditEvent(
        applicant=a, actor=_actor(user),
        kind="override", decision=req.decision, reason=req.reason.strip(),
        model_version=model_version, approve_threshold=approve_t, refer_threshold=refer_t,
        detail={"previous_decision": latest.decision if latest else None,
                "previous_score_id": latest.id if latest else None},
    )
    with ledger_lock:
        db.add(ev)
        db.commit()
    db.refresh(ev)
    publish_safely(db, "override", lambda: override_payload(ev))
    return _event_out(ev)


@router.post("/applicants/{applicant_id}/note", response_model=AuditEventOut, status_code=201,
             summary="Record an officer note or escalation (append-only, in the ledger)", responses=NOT_YOURS)
def add_note(applicant_id: str, req: NoteRequest, db: Session = Depends(get_db),
             svc: ScoringService = Depends(get_service), user: User = Depends(require("officer"))):
    """Append a `note` audit event. With `action: escalate` the case asks for a senior
    review and sits on the overview's needs-attention list until an override follows it.
    The decision is unchanged -- only an override changes it."""
    a = applicant_for(applicant_id, user, db)
    latest = a.score_logs[-1] if a.score_logs else None
    if latest is not None:
        model_version = latest.model_version
        approve_t, refer_t = latest.approve_threshold, latest.refer_threshold
    else:
        model_version, approve_t, refer_t = svc.version, svc.thresholds["approve"], svc.thresholds["refer"]
    ev = AuditEvent(
        applicant=a, actor=_actor(user),
        kind="note", decision=None, reason=req.reason.strip(),
        model_version=model_version, approve_threshold=approve_t, refer_threshold=refer_t,
        detail={"action": req.action, "decision_at_note": latest.decision if latest else None},
    )
    with ledger_lock:
        db.add(ev)
        db.commit()
    db.refresh(ev)
    return _event_out(ev)


@router.post(
    "/applicants/{applicant_id}/consent", response_model=ConsentEventOut, status_code=201,
    summary="Record the applicant's consent (append-only, in the ledger)",
    description=(
        "Writes one consent event carrying the FULL state of every purpose -- `decision` (use "
        "my data for this credit decision), `human_review` (a person may review the model's "
        "reasons) and `research` (optional, anonymised model improvement). Events are never "
        "edited: withdrawing is a newer event with the purpose off, and the newest event is "
        "the current consent (`GET /api/applicants/{id}` lists the history). Every event is "
        "chained in the tamper-evident ledger (`consent_events`, checked by "
        "GET /api/ledger/verify) and appears in the audit feed as kind `consent`.\n\n"
        "Consent is the applicant's own act: only the signed-in applicant who owns the "
        "application may record it (404 for any other application; officers cannot consent on "
        "an applicant's behalf, 403). The actor is that account, never client input."),
    responses=NOT_YOURS,
)
def record_consent(applicant_id: str, req: ConsentRequest, db: Session = Depends(get_db),
                   user: User = Depends(require("applicant"))):
    a = applicant_for(applicant_id, user, db)
    ev = ConsentEvent(applicant=a, actor=f"applicant:{user.public_id}", decision=req.decision,
                      human_review=req.human_review, research=req.research)
    with ledger_lock:
        db.add(ev)
        db.commit()
    db.refresh(ev)
    return consent_out(ev)


@router.get("/audit", response_model=list[AuditEntry], responses={403: FORBIDDEN})
def audit_feed(limit: int = Query(200, ge=1, le=1000, description="Newest entries to return (1-1000)"),
               db: Session = Depends(get_db), user: User = Depends(require("officer"))):
    """Unified, newest-first feed of model decisions, officer audit events and applicant
    consent events (kind `consent`, purposes summarised in `reason`), for the officer's
    organisation."""
    org = Applicant.org_id == user.org_id
    logs = (db.query(ScoreLog, Applicant.reference, Applicant.public_id)
            .join(Applicant, ScoreLog.applicant_id == Applicant.id).filter(org)
            .order_by(ScoreLog.scored_at.desc(), ScoreLog.id.desc()).limit(limit).all())
    events = (db.query(AuditEvent, Applicant.reference, Applicant.public_id)
              .join(Applicant, AuditEvent.applicant_id == Applicant.id).filter(org)
              .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc()).limit(limit).all())
    entries = [
        {"kind": "decision", "ref": f"score-{l.id}", "applicant_id": pid,
         "reference": ref, "at": l.scored_at, "decision": l.decision,
         "probability": l.calibrated_score, "model_version": l.model_version,
         "thresholds": {"approve": l.approve_threshold, "refer": l.refer_threshold},
         "reason": None, "actor": None, "source": l.source}
        for l, ref, pid in logs
    ] + [
        {"kind": e.kind, "ref": f"event-{e.id}", "applicant_id": pid,
         "reference": ref, "at": e.created_at, "decision": e.decision,
         "probability": None, "model_version": e.model_version,
         "thresholds": {"approve": e.approve_threshold, "refer": e.refer_threshold},
         "reason": e.reason, "actor": e.actor, "source": None}
        for e, ref, pid in events
    ]
    consents = (db.query(ConsentEvent, Applicant.reference, Applicant.public_id)
                .join(Applicant, ConsentEvent.applicant_id == Applicant.id).filter(org)
                .order_by(ConsentEvent.created_at.desc(), ConsentEvent.id.desc()).limit(limit).all())
    entries += [
        {"kind": "consent", "ref": f"consent-{c.id}", "applicant_id": pid,
         "reference": ref, "at": c.created_at, "decision": None, "probability": None,
         "model_version": None, "thresholds": None, "reason": consent_summary(c),
         "actor": c.actor, "source": None}
        for c, ref, pid in consents
    ]
    entries.sort(key=lambda x: x["at"], reverse=True)
    return entries[:limit]


@router.post("/applicants/{applicant_id}/rescore", response_model=ScoreResponse,
             responses={**NOT_YOURS, 409: {"description": "The applicant withdrew consent for automated decisions"}})
def rescore(applicant_id: str, db: Session = Depends(get_db),
            svc: ScoringService = Depends(get_service), user: User = Depends(require("applicant", "officer"))):
    """Score the stored application again (e.g. after a model update). The earlier decision
    is kept -- the audit log is append-only. The new row inherits the applicant's
    provenance (a simulated applicant stays simulated; legacy NULL is written as 'live')."""
    a = applicant_for(applicant_id, user, db)
    if not consent_in_force(a):
        raise HTTPException(409, "The applicant has withdrawn consent to use their data for "
                                 "decisions; record a new consent before rescoring")
    result = svc.score(_features(a))
    log = persist_score(db, a, result, source=a.source or "live")
    return _with_similarity(log_to_response(log), result)


class InputsEdit(BaseModel):
    """An officer's correction of the model inputs: the full set, and why."""
    model_config = ConfigDict(extra="forbid")
    features: ApplicantFeatures
    reason: str = Field(..., min_length=3, max_length=500)


@router.post("/applicants/{applicant_id}/inputs", response_model=ScoreResponse,
             summary="Correct the model inputs and re-score (officers only)",
             responses={**NOT_YOURS, 409: {"description": "The applicant withdrew consent for automated decisions"}})
def edit_inputs(applicant_id: str, req: InputsEdit, db: Session = Depends(get_db),
                svc: ScoringService = Depends(get_service), user: User = Depends(require("officer"))):
    """The officer corrects what the model reads (e.g. a mistyped amount or a verified
    turnover) and the case is scored again at once. The earlier decision and its inputs stay
    in the score log; a ledger note records who changed what, from what, and why. Applicants
    cannot call this: their inputs come from their own records."""
    a = applicant_for(applicant_id, user, db)
    if not consent_in_force(a):
        raise HTTPException(409, "The applicant has withdrawn consent to use their data for "
                                 "decisions; record a new consent before rescoring")
    new = req.features.model_dump(exclude={"age"})
    before = _features(a)
    changed = {f: {"from": before[f], "to": new[f]} for f in new if before.get(f) != new[f]}
    for f, v in new.items():
        setattr(a, f, v)
    latest = a.score_logs[-1] if a.score_logs else None
    ev = AuditEvent(
        applicant=a, actor=_actor(user), kind="note", decision=None,
        reason=f"Inputs corrected: {req.reason.strip()}",
        model_version=latest.model_version if latest else svc.version,
        approve_threshold=latest.approve_threshold if latest else svc.thresholds["approve"],
        refer_threshold=latest.refer_threshold if latest else svc.thresholds["refer"],
        detail={"action": "edit_inputs", "changed": changed},
    )
    with ledger_lock:
        db.add(ev)
        db.commit()
    result = svc.score(_features(a))
    log = persist_score(db, a, result, source=a.source or "live")
    return _with_similarity(log_to_response(log), result)
