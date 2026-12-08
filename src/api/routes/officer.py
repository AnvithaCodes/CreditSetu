"""Officer console: what needs attention now (ageing refers, escalations, review requests)."""
from src import config
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from src.api.deps import require
from src import demo_review_requests
from src.api.schemas import AttentionResponse
from src.db.models import Applicant, AuditEvent, CaseEvent, ScoreLog, User
from src.db.session import get_db

router = APIRouter(tags=["officer"])

# Fixed ageing buckets (hours) for pending refers; the last one is open-ended.
BUCKETS = [("Under 4 h", 0.0, 4.0), ("4–24 h", 4.0, 24.0), ("1–3 days", 24.0, 72.0),
           ("Over 3 days", 72.0, None)]
WHY_RANK = {"escalated": 0, "review_request": 1, "aged_refer": 2}


def _aware(dt: datetime) -> datetime:
    """SQLite hands timezone-aware columns back naive (the stored UTC instant)."""
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


@router.get(
    "/officer/attention", response_model=AttentionResponse,
    summary="Ageing refers and cases that need an officer",
    description=(
        "Operational view for the officer overview, from the database only.\n\n"
        "* A **pending refer** is an applicant whose latest decision is REFER with no override "
        "recorded after it; `ageing` buckets them by hours since that decision and "
        "`aged_refers` counts those older than `older_than_hours` (default 24).\n"
        "* An **escalation** (`POST /api/applicants/{id}/note` with `action: escalate`) and an "
        "applicant's **review request** stay open until an override follows them.\n\n"
        "`items`: escalations, then review requests, then aged refers, each oldest first."),
)
def attention(
        older_than_hours: float = Query(24.0, gt=0, le=24 * 90, description="Age that counts as overdue"),
        limit: int = Query(20, ge=1, le=200, description="Most items to return"),
        include_simulation: bool = Query(True, description="When false, simulated applicants are left out"),
        db: Session = Depends(get_db), user: User = Depends(require("officer"))):
    now = datetime.now(timezone.utc)
    live_only = func.coalesce(Applicant.source, "live") != "simulation"

    org = Applicant.org_id == user.org_id                 # the officer's organisation only
    latest_ids = select(func.max(ScoreLog.id)).group_by(ScoreLog.applicant_id)
    q = (db.query(ScoreLog.applicant_id, ScoreLog.decision, ScoreLog.scored_at, Applicant.reference,
                  Applicant.public_id)
         .join(Applicant, ScoreLog.applicant_id == Applicant.id)
         .filter(ScoreLog.id.in_(latest_ids), org))
    if not include_simulation:
        q = q.filter(live_only)
    latest = q.all()

    last_override = {aid: _aware(at) for aid, at in
                     db.query(AuditEvent.applicant_id, func.max(AuditEvent.created_at))
                     .filter(AuditEvent.kind == "override").group_by(AuditEvent.applicant_id).all()}

    def resolved(applicant_id: int, since: datetime) -> bool:
        done = last_override.get(applicant_id)
        return done is not None and done >= since

    items, pending = [], []
    for applicant_id, decision, scored_at, reference, public_id in latest:
        since = _aware(scored_at)
        if decision != "REFER" or resolved(applicant_id, since):
            continue
        hours = (now - since).total_seconds() / 3600.0
        pending.append(hours)
        if hours >= older_than_hours:
            items.append({"applicant_id": public_id, "reference": reference, "why": "aged_refer",
                          "since": since, "hours": hours, "detail": None})

    def open_events(query, why, detail_of, keep=lambda ev: True):
        seen = set()
        for ev, reference in query.all():           # newest first: one item per applicant
            if ev.applicant_id in seen or not keep(ev):
                continue
            seen.add(ev.applicant_id)
            since = _aware(ev.created_at)
            if resolved(ev.applicant_id, since):
                continue
            items.append({"applicant_id": ev.applicant.public_id, "reference": reference, "why": why,
                          "since": since, "hours": (now - since).total_seconds() / 3600.0,
                          "detail": detail_of(ev)})

    notes = (db.query(AuditEvent, Applicant.reference).join(Applicant, AuditEvent.applicant_id == Applicant.id)
             .filter(AuditEvent.kind == "note", org).order_by(AuditEvent.id.desc()))
    requests = (db.query(CaseEvent, Applicant.reference).join(Applicant, CaseEvent.applicant_id == Applicant.id)
                .filter(CaseEvent.kind == "review_request", org).order_by(CaseEvent.id.desc()))
    if not include_simulation:
        notes, requests = notes.filter(live_only), requests.filter(live_only)
    open_events(notes, "escalated", lambda ev: ev.reason,
                keep=lambda ev: (ev.detail or {}).get("action") == "escalate")
    open_events(requests, "review_request", lambda ev: (ev.detail or {}).get("message"))
        # Include temporary review requests from the read-only demo.
    # These are never written to the database or permanent ledger.
    if config.demo_mode() and config.read_only():
        seen_applicants = {
            item["applicant_id"]
            for item in items
            if item["why"] == "review_request"
        }

        for ev in demo_review_requests.get_organisation_requests(user.org_id):
            if ev["public_id"] in seen_applicants:
                continue

            applicant = db.query(Applicant).filter(
                Applicant.id == ev["applicant_id"],
                Applicant.org_id == user.org_id,
            ).first()

            if applicant is None:
                continue

            since = _aware(ev["created_at"])

            if resolved(applicant.id, since):
                continue

            if not include_simulation and applicant.source == "simulation":
                continue

            seen_applicants.add(ev["public_id"])

            items.append({
                "applicant_id": ev["public_id"],
                "reference": applicant.reference,
                "why": "review_request",
                "since": since,
                "hours": (now - since).total_seconds() / 3600.0,
                "detail": (ev["detail"] or {}).get("message"),
            })

    items.sort(key=lambda i: (WHY_RANK[i["why"]], -i["hours"]))

    ageing = [{"label": label, "lo_hours": lo, "hi_hours": hi,
               "count": sum(1 for h in pending if h >= lo and (hi is None or h < hi))}
              for label, lo, hi in BUCKETS]
    return {
        "generated_at": now,
        "older_than_hours": older_than_hours,
        "pending_refers": len(pending),
        "aged_refers": sum(1 for h in pending if h >= older_than_hours),
        "ageing": ageing,
        "items": items[:limit],
    }
