"""Scoped applicant tools for Setu Copilot.

Security invariants:
  * Every database query uses ONLY `ctx.user` from the authenticated session (`my_applicant`).
  * No tool accepts another `applicant_id` or `user_id` parameter.
  * Every string originating from user input/notes is passed through `sanitize_untrusted`.
  * Numeric fields include explicit display percentages and rounded integers so the verification
    layer checks every cited figure cleanly.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from fastapi import HTTPException
from sqlalchemy.orm import Session

from src import config
from src.api.routes.identity import my_applicant
from src.api.service import ScoringService, log_to_response
from src.assistant.glossary import SUPPORTED_LANGS, lookup_term
from src.assistant.safety import sanitize_untrusted
from src.db.models import Applicant, CaseEvent, User
from src.ledger import ledger_lock
from src.passport import band_and_range, build_passport
from src.synthetic_generator import ACTIONABLE_FEATURES, FEATURE_META

DASHBOARD_SECTIONS: dict[str, tuple[str, str | None]] = {
    "home": ("/home", None),
    "likelihood": ("/home", "tile-likelihood"),
    "gauge": ("/home", "tile-likelihood"),
    "reasons": ("/home", "tile-reasons"),
    "goals": ("/home", "tile-goals"),
    "steps": ("/home", "tile-goals"),
    "whatif": ("/improve", "improve-whatif"),
    "bridge": ("/improve", "improve-gap"),
    "result": ("/result", None),
    "fairness": ("/result", "result-fairness"),
    "teachback": ("/result", "result-teachback"),
    "improve": ("/improve", None),
    "consent": ("/consent", None),
    "passport": ("/passport", None),
    "help": ("/help", None),
}


def format_feature_value(feature: str, value: float) -> str:
    if feature == "loan_amount_requested":
        return f"₹{value:,.0f}"
    if feature == "transaction_frequency":
        return f"{value:.0f}/mo"
    if feature == "business_vintage_months":
        return f"{value:.0f} mo"
    if feature == "inventory_turnover_sim":
        return f"{value:.1f}x/yr"
    if feature == "age":
        return f"{value:.0f} yrs"
    return f"{value:.2f}"


def _verdict_for(prob_range: dict | None, thresholds: dict) -> str:
    if not prob_range:
        return "unavailable"
    lo, hi = float(prob_range["low"]), float(prob_range["high"])
    refer, approve = float(thresholds["refer"]), float(thresholds["approve"])
    if (lo <= refer <= hi) or (lo <= approve <= hi):
        return "too-close"
    if lo >= approve:
        return "above-line"
    if hi < refer:
        return "below-line"
    return "in-band"


@dataclass
class ToolContext:
    db: Session
    user: User
    svc: ScoringService
    language: str = "en"
    cards: list[dict[str, Any]] = field(default_factory=list)
    sources: dict[str, dict[str, Any]] = field(default_factory=dict)
    actions: list[dict[str, Any]] = field(default_factory=list)

    def add_card(self, card_type: str, payload: dict[str, Any]) -> None:
        if any(c["type"] == card_type for c in self.cards):
            self.cards = [c for c in self.cards if c["type"] != card_type]
        self.cards.append({"type": card_type, "payload": payload})

    def add_source(self, source_id: str, label: str, timestamp: str | None, model_version: str | None,
                   target_route: str, target_anchor: str | None = None) -> None:
        self.sources[source_id] = {
            "id": source_id,
            "label": label,
            "timestamp": timestamp,
            "model_version": model_version,
            "target_route": target_route,
            "target_anchor": target_anchor,
        }

    def get_own_applicant(self) -> Applicant | None:
        try:
            return my_applicant(self.db, self.user)
        except HTTPException:
            return None


def _latest_log(a: Applicant):
    return a.score_logs[-1] if a.score_logs else None


def _bins(svc: ScoringService) -> list[dict]:
    return (svc.model_card().get("reliability") or {}).get("bins") or []


def _enrich_pct(val: float) -> dict:
    return {
        "raw": round(float(val), 4),
        "pct": round(float(val) * 100, 1),
        "pct_int": int(round(float(val) * 100)),
    }


def application_inputs(a: Applicant) -> list[dict]:
    """The application's recorded inputs (what the connected data sources supplied when the
    application started; synthetic in this prototype), loan amount first, labelled and formatted."""
    from src.synthetic_generator import FEATURE_LABELS, MODEL_FEATURES
    order = ["loan_amount_requested"] + [f for f in MODEL_FEATURES if f != "loan_amount_requested"]
    out = []
    for f in order:
        value = getattr(a, f, None)
        if value is None:
            continue
        label, unit = FEATURE_LABELS.get(f, (f, ""))
        out.append({"feature": f, "label": label, "unit": unit, "value": float(value),
                    "display": format_feature_value(f, float(value))})
    return out


def tool_get_my_result(ctx: ToolContext, include_passport: bool = False) -> dict:
    a = ctx.get_own_applicant()
    if a is None or not a.score_logs:
        return {"has_application": a is not None, "has_result": False, "message": "No scored application yet."}
    log = _latest_log(a)
    resp = log_to_response(log)
    bins = _bins(ctx.svc)
    band, prob_range = band_and_range(log, bins)
    verdict = _verdict_for(prob_range, resp["thresholds"])
    scored_iso = resp["scored_at"].isoformat() if resp["scored_at"] else None

    if include_passport:
        passport = build_passport(a, log, bins)
        passport["generated_at"] = passport["generated_at"].isoformat()
        passport["scored_at"] = passport["scored_at"].isoformat()
        if passport["consent_at"]:
            passport["consent_at"] = passport["consent_at"].isoformat()
        ctx.add_card("passport", passport)
    elif prob_range:
        ctx.add_card("gauge", {
            "estimate": prob_range["estimate"],
            "low": prob_range["low"],
            "high": prob_range["high"],
            "n": prob_range["n"],
            "thresholds": resp["thresholds"],
            "verdict": verdict,
            "decision": resp["decision"],
        })

    ctx.add_source(
        source_id="result-gauge",
        label=f"Score result ({resp['model_version']})",
        timestamp=scored_iso,
        model_version=resp["model_version"],
        target_route="/result",
        target_anchor="result-range",
    )

    out = {
        "has_result": True,
        "reference": sanitize_untrusted(a.reference) if a.reference else None,
        "decision": resp["decision"],
        "verdict": verdict,
        "model_version": resp["model_version"],
        "scored_at": scored_iso,
        "confidence_pct": 95,
        "band": band,
        "range": (
            {
                "low_pct": round(prob_range["low"] * 100, 1),
                "low_pct_int": int(round(prob_range["low"] * 100)),
                "high_pct": round(prob_range["high"] * 100, 1),
                "high_pct_int": int(round(prob_range["high"] * 100)),
                "estimate_pct": round(prob_range["estimate"] * 100, 1),
                "estimate_pct_int": int(round(prob_range["estimate"] * 100)),
                "sample_size_n": int(prob_range["n"]),
            }
            if prob_range
            else None
        ),
        "thresholds": {
            "approve_pct": round(resp["thresholds"]["approve"] * 100, 1),
            "approve_pct_int": int(round(resp["thresholds"]["approve"] * 100)),
            "refer_pct": round(resp["thresholds"]["refer"] * 100, 1),
            "refer_pct_int": int(round(resp["thresholds"]["refer"] * 100)),
        },
        "verification_code": None if not include_passport else ctx.cards[-1]["payload"].get("verification_code"),
        # What the application asked for and was scored on: the loan amount requested and the
        # behavioural inputs from the connected data sources (synthetic in this prototype).
        "application_inputs": application_inputs(a),
        "inputs_source": "Recorded from the applicant's connected data sources when the application started "
                         "(synthetic data in this prototype). The loan amount requested is one of these inputs.",
    }
    return out


def tool_get_reasons(ctx: ToolContext) -> dict:
    a = ctx.get_own_applicant()
    if a is None or not a.score_logs:
        return {"has_result": False, "contributions": []}
    log = _latest_log(a)
    resp = log_to_response(log)
    contribs = (resp.get("explanation") or {}).get("contributions") or []
    scored_iso = resp["scored_at"].isoformat() if resp["scored_at"] else None

    top = contribs[:5]
    items = [
        {
            "feature": c["feature"],
            "label": c["label"],
            "value": c["value"],
            "formatted_value": format_feature_value(c["feature"], float(c["value"])),
            "effect": c["effect"],
            "reason": c["reason"],
            "reason_key": c.get("reason_key"),
            "params": c.get("params"),
            "share_pct": round(float(c.get("share", 0)) * 100, 1),
        }
        for c in top
    ]
    ctx.add_card("factors", {"contributions": top[:4]})
    ctx.add_source(
        source_id="reasons-section",
        label=f"Decision reasons ({resp['model_version']})",
        timestamp=scored_iso,
        model_version=resp["model_version"],
        target_route="/home",
        target_anchor="tile-reasons",
    )
    return {"has_result": True, "model_version": resp["model_version"], "scored_at": scored_iso, "reasons": items}


def tool_get_improvement_steps(ctx: ToolContext) -> dict:
    a = ctx.get_own_applicant()
    if a is None or not a.score_logs:
        return {"has_result": False, "status": "none", "steps": []}
    log = _latest_log(a)
    resp = log_to_response(log)
    recourse = resp.get("recourse") or {}
    scored_iso = resp["scored_at"].isoformat() if resp["scored_at"] else None
    changes = recourse.get("changes") or []
    card_features = ctx.svc.model_card().get("features") or []

    steps = []
    for ch in changes[:3]:
        feat = ch["feature"]
        steps.append({
            "feature": feat,
            "label": ch["label"],
            "current": ch["current"],
            "suggested": ch["suggested"],
            "current_formatted": format_feature_value(feat, float(ch["current"])),
            "suggested_formatted": format_feature_value(feat, float(ch["suggested"])),
            "action_key": ch.get("action_key"),
            "params": ch.get("params"),
            "plain_text": ch.get("plain_text"),
        })

    ctx.add_card("steps", {
        "status": recourse.get("status"),
        "changes": changes[:3],
        "features": card_features,
    })
    ctx.add_source(
        source_id="goals-section",
        label=f"Improvement path ({resp['model_version']})",
        timestamp=scored_iso,
        model_version=resp["model_version"],
        target_route="/improve",
        target_anchor="improve-ladder",
    )
    return {
        "has_result": True,
        "status": recourse.get("status", "none"),
        "note": "Suggestions would improve your estimate; they do not guarantee approval.",
        "target_pct": round(float(recourse.get("target", resp["thresholds"]["approve"])) * 100, 1),
        "target_pct_int": int(round(float(recourse.get("target", resp["thresholds"]["approve"])) * 100)),
        "steps": steps,
    }


def tool_run_whatif(ctx: ToolContext, changes: dict[str, Any] | None = None) -> dict:
    a = ctx.get_own_applicant()
    if a is None or not a.score_logs:
        return {"has_result": False, "message": "No scored application yet."}
    log = _latest_log(a)
    base_features = {f: float(getattr(a, f)) for f in FEATURE_META if getattr(a, f, None) is not None}
    updated = dict(base_features)
    applied: dict[str, float] = {}
    ignored: list[str] = []

    for feat, raw_val in (changes or {}).items():
        if feat not in ACTIONABLE_FEATURES:
            ignored.append(feat)
            continue
        try:
            num = float(raw_val)
        except (TypeError, ValueError):
            ignored.append(feat)
            continue
        meta = FEATURE_META[feat]
        clamped = min(float(meta["max"]), max(float(meta["min"]), num))
        updated[feat] = clamped
        applied[feat] = clamped

    result = ctx.svc.whatif(updated)
    bins = _bins(ctx.svc)
    from src.passport import _closest_bin, wilson_interval
    base_bin, _ = _closest_bin(bins, float(log.calibrated_score))
    new_bin, _ = _closest_bin(bins, float(result["probability"]))

    base_range = None
    if base_bin:
        lo, hi = wilson_interval(base_bin["mean_predicted"], int(base_bin["n"]))
        base_range = {"low": lo, "high": hi, "estimate": float(base_bin["mean_predicted"]), "n": int(base_bin["n"])}

    new_range = None
    if new_bin:
        lo, hi = wilson_interval(new_bin["mean_predicted"], int(new_bin["n"]))
        new_range = {"low": lo, "high": hi, "estimate": float(new_bin["mean_predicted"]), "n": int(new_bin["n"])}

    delta = float(result["probability"]) - float(log.calibrated_score)
    direction = "higher" if delta > 0.005 else "lower" if delta < -0.005 else "same"
    scored_iso = log.scored_at.isoformat() if log.scored_at else None

    ctx.add_card("whatif", {
        "features": updated,
        "baseline": base_features,
        "baseline_probability": float(log.calibrated_score),
        "probability": float(result["probability"]),
        "thresholds": result["thresholds"],
        "catalog": ctx.svc.model_card().get("features") or [],
        "range": new_range,
        "confidence_pct": 95,
    })
    ctx.add_source(
        source_id="whatif-section",
        label=f"What-if simulation ({log.model_version})",
        timestamp=scored_iso,
        model_version=log.model_version,
        target_route="/improve",
        target_anchor="improve-whatif",
    )
    return {
        "has_result": True,
        "saved": False,
        "direction": direction,
        "applied_changes": {k: {"value": v, "formatted": format_feature_value(k, v)} for k, v in applied.items()},
        "ignored_fields": ignored,
        "current_range": (
            {
                "low_pct": round(base_range["low"] * 100, 1),
                "low_pct_int": int(round(base_range["low"] * 100)),
                "high_pct": round(base_range["high"] * 100, 1),
                "high_pct_int": int(round(base_range["high"] * 100)),
            }
            if base_range
            else None
        ),
        "would_be_range": (
            {
                "low_pct": round(new_range["low"] * 100, 1),
                "low_pct_int": int(round(new_range["low"] * 100)),
                "high_pct": round(new_range["high"] * 100, 1),
                "high_pct_int": int(round(new_range["high"] * 100)),
            }
            if new_range
            else None
        ),
        "confidence_pct": 95,
        "decision_hint": result["decision"],
        "thresholds": {
            "approve_pct": round(result["thresholds"]["approve"] * 100, 1),
            "approve_pct_int": int(round(result["thresholds"]["approve"] * 100)),
            "refer_pct": round(result["thresholds"]["refer"] * 100, 1),
            "refer_pct_int": int(round(result["thresholds"]["refer"] * 100)),
        },
        "note": "This is a temporary calculation, not saved and not a loan approval.",
    }


def tool_explain_term(ctx: ToolContext, term: str) -> dict:
    return lookup_term(term, ctx.language)


def tool_get_consent_status(ctx: ToolContext) -> dict:
    a = ctx.get_own_applicant()
    if a is None:
        return {"has_application": False, "purposes": None}
    latest = a.consent_events[-1] if a.consent_events else None
    purposes = {
        "decision": bool(latest.decision) if latest else True,
        "human_review": bool(latest.human_review) if latest else True,
        "research": bool(latest.research) if latest else False,
    }
    updated_iso = (latest.created_at if latest else a.created_at).isoformat()
    in_use = purposes["decision"]
    sources = [
        {
            "id": s["id"],
            "retention_days": s["retention_days"],
            "retention_years": round(s["retention_days"] / 365, 1),
            "in_use": in_use,
        }
        for s in config.DATA_SOURCES
    ]
    ctx.add_source(
        source_id="consent-section",
        label="Consent & data sources",
        timestamp=updated_iso,
        model_version=None,
        target_route="/consent",
        target_anchor="consent-choices",
    )
    return {
        "has_application": True,
        "recorded_in_ledger": latest is not None,
        "updated_at": updated_iso,
        "purposes": purposes,
        "data_sources": sources,
    }


def tool_request_human_review(ctx: ToolContext, message: str = "") -> dict:
    if config.read_only():
        return {"ok": False, "reason": "read_only_demo", "message": "Demo is read-only."}
    a = ctx.get_own_applicant()
    if a is None:
        return {"ok": False, "reason": "no_application", "message": "No application yet."}
    latest = a.consent_events[-1] if a.consent_events else None
    if latest is not None and not latest.human_review:
        ctx.actions.append({"type": "navigate", "to": "/consent", "anchor": "consent-choices"})
        return {
            "ok": False,
            "reason": "consent_withdrawn",
            "message": "Consent for human review is off. Enable 'Allow a person to review' on Consent first.",
        }
    clean = (message or "").strip()[:500] or None
    ev = CaseEvent(
        applicant=a,
        actor=f"applicant:{ctx.user.public_id}",
        kind="review_request",
        detail={"message": clean} if clean else {},
    )
    with ledger_lock:
        ctx.db.add(ev)
        ctx.db.commit()
    ctx.db.refresh(ev)
    created_iso = ev.created_at.isoformat()
    ctx.actions.append({"type": "review_requested", "event_id": ev.id, "created_at": created_iso})
    ctx.add_source(
        source_id="review-request",
        label="Human review request (ledger)",
        timestamp=created_iso,
        model_version=None,
        target_route="/help",
        target_anchor="help-review",
    )
    return {
        "ok": True,
        "created_at": created_iso,
        "message_excerpt": sanitize_untrusted(clean) if clean else None,
        "ledger_hash": (ev.row_hash or "")[:12],
    }


def tool_set_language(ctx: ToolContext, language: str) -> dict:
    code = (language or "").strip().lower()
    if code not in SUPPORTED_LANGS:
        return {"ok": False, "supported": list(SUPPORTED_LANGS)}
    ctx.language = code
    if not config.read_only():
        ctx.user.language = code
        ctx.db.add(ctx.user)
        ctx.db.commit()
    ctx.actions.append({"type": "set_language", "language": code})
    return {"ok": True, "language": code}


def tool_navigate(ctx: ToolContext, section: str) -> dict:
    key = (section or "").strip().lower()
    if key not in DASHBOARD_SECTIONS:
        return {"ok": False, "sections": sorted(DASHBOARD_SECTIONS)}
    route, anchor = DASHBOARD_SECTIONS[key]
    ctx.actions.append({"type": "navigate", "to": route, "anchor": anchor})
    return {"ok": True, "section": key, "to": route, "anchor": anchor}


ANTHROPIC_TOOLS = [
    {
        "name": "get_my_result",
        "description": "Get the signed-in applicant's latest credit decision, 95% likelihood range, band, policy thresholds, the application's recorded inputs (including the loan amount requested, transaction frequency and business age), and optionally passport details. Use it whenever the applicant asks how much they applied for or what their application contains.",
        "input_schema": {
            "type": "object",
            "properties": {"include_passport": {"type": "boolean", "description": "Set true if the applicant asked about their Credit Passport or verification code."}},
        },
    },
    {
        "name": "get_reasons",
        "description": "Get the top SHAP reasons explaining what helped and what held back the signed-in applicant's score.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "get_improvement_steps",
        "description": "Get suggested recourse improvement steps for the signed-in applicant (suggestions that would improve their estimate, never guarantees).",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "run_whatif",
        "description": "Simulate changing one or more actionable features (transaction_frequency, recharge_interval_cv, transaction_amount_stability, inventory_turnover_sim, digital_engagement_score, loan_amount_requested) without saving anything.",
        "input_schema": {
            "type": "object",
            "properties": {
                "changes": {
                    "type": "object",
                    "description": "Mapping of actionable feature name to new numeric value.",
                    "additionalProperties": {"type": "number"},
                }
            },
            "required": ["changes"],
        },
    },
    {
        "name": "explain_term",
        "description": "Explain a CreditSetu term (range, estimate, policyLine, tooClose, reasons, steps, calibration, synthetic, shap, stability, passport, consent, fairness) in plain language.",
        "input_schema": {
            "type": "object",
            "properties": {"term": {"type": "string"}},
            "required": ["term"],
        },
    },
    {
        "name": "get_consent_status",
        "description": "Read the signed-in applicant's current consent switches and active data sources.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "request_human_review",
        "description": "Record an append-only human review request for the signed-in applicant's case (requires human_review consent).",
        "input_schema": {
            "type": "object",
            "properties": {"message": {"type": "string", "description": "Optional note for the reviewing officer."}},
        },
    },
    {
        "name": "set_language",
        "description": "Switch the applicant's UI and reply language (en, hing, hi, ta, te, kn, mr).",
        "input_schema": {
            "type": "object",
            "properties": {"language": {"type": "string", "enum": list(SUPPORTED_LANGS)}},
            "required": ["language"],
        },
    },
    {
        "name": "navigate",
        "description": "Navigate or scroll to a section of the CreditSetu applicant dashboard (home, result, improve, consent, passport, help, likelihood, reasons, goals, whatif, fairness, teachback).",
        "input_schema": {
            "type": "object",
            "properties": {"section": {"type": "string", "enum": sorted(DASHBOARD_SECTIONS)}},
            "required": ["section"],
        },
    },
]


def execute_tool(name: str, args: dict[str, Any] | None, ctx: ToolContext) -> dict[str, Any]:
    params = args or {}
    if name == "get_my_result":
        return tool_get_my_result(ctx, include_passport=bool(params.get("include_passport", False)))
    if name == "get_reasons":
        return tool_get_reasons(ctx)
    if name == "get_improvement_steps":
        return tool_get_improvement_steps(ctx)
    if name == "run_whatif":
        return tool_run_whatif(ctx, params.get("changes") if isinstance(params.get("changes"), dict) else {})
    if name == "explain_term":
        return tool_explain_term(ctx, str(params.get("term", "")))
    if name == "get_consent_status":
        return tool_get_consent_status(ctx)
    if name == "request_human_review":
        return tool_request_human_review(ctx, str(params.get("message", "")))
    if name == "set_language":
        return tool_set_language(ctx, str(params.get("language", "")))
    if name == "navigate":
        return tool_navigate(ctx, str(params.get("section", "")))
    return {"error": f"Unknown tool: {name}"}
