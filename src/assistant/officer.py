"""Officer Case Copilot helper: assembles org-scoped case facts and invokes verified briefing."""

from __future__ import annotations

from sqlalchemy.orm import Session

from src.api.deps import applicant_for
from src.api.service import log_to_response
from src.assistant.llm import generate_officer_brief
from src.assistant.safety import sanitize_untrusted
from src.assistant.tools import format_feature_value
from src.db.models import User


async def build_officer_case_copilot(applicant_id: str, user: User, db: Session) -> dict:
    a = applicant_for(applicant_id, user, db)
    if not a.score_logs:
        return {
            "summary_lines": ["No scored decision recorded for this application yet.", "Score the case first to generate drivers.", "No officer action logged yet."],
            "why_refer": "No recorded model score is available yet.",
            "draft_memo_rationale": "Score the application first before drafting a rationale.",
            "ai_drafted": True,
            "auto_submitted": False,
            "mode": "lite",
            "model": "lite-template",
            "sources": [],
        }

    log = a.score_logs[-1]
    resp = log_to_response(log)
    contribs = (resp.get("explanation") or {}).get("contributions") or []
    helps = [
        {"feature": c["feature"], "label": c["label"], "formatted_value": format_feature_value(c["feature"], float(c["value"])), "shap": round(float(c["shap"]), 3)}
        for c in contribs if c.get("effect") == "raises"
    ][:3]
    hurts = [
        {"feature": c["feature"], "label": c["label"], "formatted_value": format_feature_value(c["feature"], float(c["value"])), "shap": round(float(c["shap"]), 3)}
        for c in contribs if c.get("effect") == "lowers"
    ][:3]

    scored_iso = resp["scored_at"].isoformat() if resp["scored_at"] else None
    has_req = any(ev.kind == "review_request" for ev in (a.case_events or []))
    facts = {
        "applicant_id": a.public_id,
        "reference": sanitize_untrusted(a.reference) if a.reference else a.public_id,
        "decision": resp["decision"],
        "model_version": resp["model_version"],
        "scored_at": scored_iso,
        "probability_pct": round(float(resp["probability"]) * 100, 1),
        "raw_probability_pct": round(float(resp["raw_probability"]) * 100, 1),
        "approve_threshold_pct": round(float(resp["thresholds"]["approve"]) * 100, 1),
        "refer_threshold_pct": round(float(resp["thresholds"]["refer"]) * 100, 1),
        "stability": round(float(resp["stability"]["value"]), 2) if resp.get("stability") else None,
        "recourse_status": (resp.get("recourse") or {}).get("status"),
        "top_helping": helps,
        "top_holding_back": hurts,
        "has_review_request": has_req,
        "sources": [
            {
                "id": "case-decision",
                "label": f"Score #{resp['score_id']} ({resp['model_version']})",
                "timestamp": scored_iso,
                "model_version": resp["model_version"],
                "target_route": f"/officer/queue?case={a.public_id}",
                "target_anchor": None,
            }
        ],
    }
    return await generate_officer_brief(facts)
