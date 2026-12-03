"""What the public landing page may show without signing in (slice 23).

Every other /api route needs a signed-in account. The landing gets one bundle of public,
non-personal facts: aggregate counts, the registered fairness-audit claims, the model card
(public model documentation), the similarity map of synthetic training applicants, and a
SAMPLE passport scored from one of the model bundle's synthetic samples -- never a real
account's application (there is no "demo applicant" behind it, and it has no verification
code because it was never issued).
"""

import time
from statistics import median

from typing import Optional

from fastapi import APIRouter, Depends, Path, Query, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from src.api.routes.research import load_results
from src.api.schemas import PublicPassportVerify
from src.api.service import ScoringService, get_service
from src.claims import evaluate_claims
from src.db.models import Applicant, ScoreLog
from src.db.session import get_db
from src.ledger import chained_tables, verify_table
from src.passport import band_and_range, passport_index

router = APIRouter(prefix="/public", tags=["public"])
FAIRNESS_SECTION = "D / RQ5"


def public_summary(db: Session) -> dict:
    """Aggregate counts only: how many decisions, how many simulated, median time to decide."""
    total = db.scalar(select(func.count()).select_from(ScoreLog)) or 0
    simulation = db.scalar(select(func.count()).select_from(ScoreLog).where(ScoreLog.source == "simulation")) or 0
    latest_ids = select(func.max(ScoreLog.id)).group_by(ScoreLog.applicant_id)
    lags = [(s - c).total_seconds() / 3600.0 for s, c in
            db.query(ScoreLog.scored_at, Applicant.created_at).join(Applicant, ScoreLog.applicant_id == Applicant.id)
            .filter(ScoreLog.id.in_(latest_ids)).all() if s and c]
    return {"total_scores": total, "simulation_scores": simulation,
            "median_decision_hours": median(lags) if lags else None}


def public_frame(event):
    """The public stream: a decision's band and source only (no ids, no probability, no
    reference) and the summary's counts; overrides and everything else are not relayed."""
    from src.live import Event
    data = event.data if isinstance(event.data, dict) else {}
    if event.event == "decision":
        return Event(event.id, "decision", {"decision": data.get("decision"), "source": data.get("source")})
    if event.event == "summary":
        return Event(event.id, "summary", {k: data.get(k) for k in ("at", "total_scores", "simulation_scores")})
    return None


def _sample_passport(svc: ScoringService) -> dict | None:
    samples = svc.bundle.samples or []
    if not samples:
        return None
    # The public card consumes only the calibrated probability and decision. Avoid
    # explainability and counterfactual search on a visitor's first landing request.
    sample = samples[0]
    result = svc.decide(sample["features"])
    if result["decision"] != "REFER":
        for candidate in samples[1:]:
            decision = svc.decide(candidate["features"])
            if decision["decision"] == "REFER":
                sample, result = candidate, decision
                break
    bins = (svc.model_card().get("reliability") or {}).get("bins") or []
    if not bins:
        return None
    from src.passport import _closest_bin, _band_label, wilson_interval     # noqa: PLC2701
    bin_, index = _closest_bin(bins, float(result["probability"]))
    mean, n = float(bin_["mean_predicted"]), int(bin_["n"])
    low, high = wilson_interval(mean, n)
    return {"label": sample.get("label", "sample"), "decision": result["decision"],
            "band": {"label": _band_label(bins, index), "mean_predicted": mean, "observed": float(bin_["observed"]), "n": n},
            "probability_range": {"low": low, "high": high, "estimate": mean, "n": n, "confidence": 0.95},
            "verification_code": None, "synthetic": True, "sample": True}


_static_cache: dict[str, dict] = {}


def _static_parts(svc: ScoringService) -> dict:
    """Claims, model card, similarity map and the sample passport depend only on the served
    model and the research results file: computed once per model version (the counts are not
    cached)."""
    key = svc.version
    if key not in _static_cache:
        _static_cache.clear()
        _static_cache[key] = _compute_static(svc)
    return _static_cache[key]


def _compute_static(svc: ScoringService) -> dict:
    try:
        data, source = load_results()
        evaluated = evaluate_claims(data)
        claims = {"source": source, "rows": [c for c in evaluated if c["section"] == FAIRNESS_SECTION]}
        for row in claims["rows"]:
            row.pop("code", None)
        # Every registered claim, re-checked against the stored results (the landing's counter).
        claims_summary = {"source": source, "total": len(evaluated),
                          "verified": sum(1 for c in evaluated if c.get("status") == "PASS")}
    except Exception:                                  # noqa: BLE001 - no results yet
        claims = None
        claims_summary = None
    from src.api.routes.constellation import constellation as constellation_route
    try:
        card = svc.model_card()
    except Exception:                                  # noqa: BLE001
        card = None
    try:
        constellation = constellation_route(svc)
    except Exception:                                  # noqa: BLE001 - bundle without a map (503)
        constellation = None
    return {"claims": claims, "claims_summary": claims_summary, "card": card, "constellation": constellation,
            "sample_passport": _sample_passport(svc)}


LEDGER_TTL_S = 30.0
_ledger_cache: dict = {}


def ledger_status(db: Session) -> dict:
    """Whether every hash chain (decisions, audit events, consent events) verifies end to end, and
    how many rows it covers. Re-verified at most every LEDGER_TTL_S seconds (a full chain walk)."""
    now = time.monotonic()
    cached = _ledger_cache.get("value")
    if cached is not None and now - _ledger_cache.get("at", 0.0) < LEDGER_TTL_S:
        return cached
    connection, rows, valid = db.connection(), 0, True
    for table in chained_tables():
        verified, _, broken, _ = verify_table(connection, table)
        rows += verified
        valid = valid and broken is None
    value = {"valid": valid, "rows": rows, "chains": len(chained_tables())}
    _ledger_cache.update(value=value, at=now)
    return value


@router.get("/landing", summary="Public facts for the landing page (no sign-in)",
            description="Aggregate counts and the ledger status (live; the hash chains are re-verified "
                        "at most every 30 s), and -- cached per served model version -- how many "
                        "registered claims pass, the fairness-audit claims, the model card, the "
                        "similarity map of synthetic training applicants and a SAMPLE passport (no "
                        "verification code).")
def landing(db: Session = Depends(get_db), svc: ScoringService = Depends(get_service)):
    return {"summary": public_summary(db), "ledger": ledger_status(db), **_static_parts(svc)}


@router.get("/summary", summary="Public aggregate counts (no sign-in)",
            description="The landing's live counter: total decisions, simulated decisions, median "
                        "submit-to-decision hours. Aggregates only.")
def summary(db: Session = Depends(get_db)):
    return public_summary(db)


@router.get("/stream", summary="Public live counter (Server-Sent Events, no sign-in)",
            description="The officer decision stream reduced to what the public landing may show: "
                        "`decision` frames carry only the decision and its source; `summary` frames "
                        "only counts. No applicant ids, references or probabilities.",
            responses={200: {"content": {"text/event-stream": {}}}})
async def stream(request: Request, limit: Optional[int] = Query(None, ge=1, le=1000)):
    from src.api.routes.live import EventStreamResponse, _event_source
    return EventStreamResponse(_event_source(request, limit, transform=public_frame), media_type="text/event-stream",
                               headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get(
    "/verify/{code}",
    response_model=PublicPassportVerify,
    summary="Public verification of a Credit Passport code and ledger chain status (no PII)",
    description=(
        "Matches a 64-hex Credit Passport SHA-256 code to its recorded ScoreLog row AND verifies "
        "the score_logs tamper-evident hash chain. Returns band, 95% range, model version, "
        "minute-rounded timestamp, and `ledger_valid` with zero PII. Reports `tampered` if the "
        "ledger chain fails."
    ),
    responses={422: {"description": "Not a 64-character hex code"}},
)
def public_verify_passport(
    code: str = Path(..., pattern="^[0-9a-fA-F]{64}$", description="64-hex SHA-256 verification code"),
    db: Session = Depends(get_db),
    svc: ScoringService = Depends(get_service),
):
    log = passport_index.find(db, code.lower())
    _, _, broken, _ = verify_table(db.connection(), ScoreLog.__table__)
    chain_ok = broken is None
    if log is None:
        return {
            "status": "tampered" if not chain_ok else "not_found",
            "valid": False,
            "ledger_valid": chain_ok,
            "tampered": not chain_ok,
            "band": None,
            "probability_range": None,
            "model_version": None,
            "scored_at": None,
            "ledger_reason": broken["reason"] if broken else None,
            "synthetic": True,
        }
    bins = (svc.model_card().get("reliability") or {}).get("bins") or []
    band, probability_range = band_and_range(log, bins)
    scored = log.scored_at.replace(second=0, microsecond=0)
    return {
        "status": "verified" if chain_ok else "tampered",
        "valid": chain_ok,
        "ledger_valid": chain_ok,
        "tampered": not chain_ok,
        "band": band,
        "probability_range": probability_range,
        "model_version": log.model_version,
        "scored_at": scored,
        "ledger_reason": broken["reason"] if broken else None,
        "synthetic": True,
    }
