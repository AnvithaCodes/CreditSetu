"""API + append-only audit log (finding F15)."""
import json
from types import SimpleNamespace

import pytest
from sqlalchemy.exc import IntegrityError

from src.api.service import log_to_response
from src.db.models import AuditLogImmutableError, ScoreLog


def _features(bundle, index=0):
    return dict(bundle.samples[index]["features"])


def test_health(client):
    body = client.get("/api/health").json()
    assert body["model_loaded"] and body["model_version"].startswith("cs-v2-")


def test_score_returns_real_model_output(client, bundle):
    f = _features(bundle)
    r = client.post("/api/score", json={"reference": "t-1", "features": f})
    assert r.status_code == 200
    body = r.json()
    assert abs(body["probability"] - bundle.model.predict_one(f)) < 1e-9     # not hardcoded
    assert body["decision"] in ("APPROVE", "REFER", "REJECT")
    assert body["thresholds"]["approve"] == bundle.approve_threshold
    assert body["explanation"]["units"].startswith("log-odds")
    assert len(body["explanation"]["contributions"]) == len(bundle.model.features)
    assert body["recourse"]["status"] in ("found", "infeasible", "not_applicable")


def test_out_of_range_and_unknown_fields_rejected(client, bundle):
    f = _features(bundle)
    assert client.post("/api/score", json={"features": {**f, "transaction_frequency": 500}}).status_code == 422
    assert client.post("/api/score", json={"features": {**f, "region_proxy": "rural"}}).status_code == 422


def test_rescore_appends_and_history_is_kept(client, bundle):
    first = client.post("/api/score", json={"features": _features(bundle)}).json()
    second = client.post(f"/api/applicants/{first['applicant_id']}/rescore").json()
    assert second["score_id"] != first["score_id"]
    detail = client.get(f"/api/applicants/{first['applicant_id']}").json()
    assert [h["score_id"] for h in detail["history"]] == [first["score_id"], second["score_id"]]
    assert detail["history"][0]["model_version"] == first["model_version"]


def test_score_log_is_append_only(client, bundle):
    client.post("/api/score", json={"features": _features(bundle)})
    db = client.session_factory()
    log = db.query(ScoreLog).first()
    log.decision = "APPROVE" if log.decision != "APPROVE" else "REJECT"
    with pytest.raises(AuditLogImmutableError):
        db.commit()
    db.rollback()
    with pytest.raises(AuditLogImmutableError):
        db.delete(db.query(ScoreLog).first()); db.commit()
    db.close()


def test_decision_check_constraint(client, bundle):
    db = client.session_factory()
    from src.db.models import Applicant
    a = Applicant(**{k: v for k, v in _features(bundle).items()})
    db.add(a); db.flush()
    db.add(ScoreLog(applicant_id=a.id, raw_score=0.5, calibrated_score=0.5, decision="MAYBE-LOL",
                    approve_threshold=0.7, refer_threshold=0.6, model_version="x", shap_values=[],
                    shap_units="log-odds", recourse_status="found"))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback(); db.close()


def test_override_requires_reason_and_appends(client, bundle):
    app_id = client.post("/api/score", json={"features": _features(bundle)}).json()["applicant_id"]
    assert client.post(f"/api/applicants/{app_id}/override",
                       json={"decision": "APPROVE", "reason": "x"}).status_code == 422
    r = client.post(f"/api/applicants/{app_id}/override",
                    json={"decision": "APPROVE", "reason": "Branch verified income docs manually."})
    assert r.status_code == 200
    ev = r.json()
    assert ev["kind"] == "override" and ev["decision"] == "APPROVE"
    assert ev["model_version"].startswith("cs-v2-") and ev["thresholds"]["approve"] > 0
    detail = client.get(f"/api/applicants/{app_id}").json()
    assert detail["audit"][-1]["reason"] == "Branch verified income docs manually."
    # the original decision log is untouched
    assert len(detail["history"]) == 1
    feed = client.get("/api/audit").json()
    assert any(e["kind"] == "override" and e["applicant_id"] == app_id for e in feed)
    assert any(e["kind"] == "decision" for e in feed)


def test_queue_shows_the_override_beside_the_model_decision_until_a_rescore(client, bundle):
    app_id = client.post("/api/score", json={"features": _features(bundle)}).json()["applicant_id"]
    row = lambda: next(r for r in client.get("/api/applicants").json() if r["applicant_id"] == app_id)
    model = row()["latest"]["decision"]
    assert row()["override"] is None
    client.post(f"/api/applicants/{app_id}/override", json={"decision": "REFER", "reason": "Needs bank statement."})
    client.post(f"/api/applicants/{app_id}/override", json={"decision": "APPROVE", "reason": "Statement checked."})
    seen = row()
    assert seen["override"]["decision"] == "APPROVE" and seen["override"]["actor"]
    assert seen["latest"]["decision"] == model          # the model's decision is never edited
    client.post(f"/api/applicants/{app_id}/rescore")
    assert row()["override"] is None                    # a newer score supersedes the override


def test_audit_events_are_append_only(client, bundle):
    app_id = client.post("/api/score", json={"features": _features(bundle)}).json()["applicant_id"]
    client.post(f"/api/applicants/{app_id}/override",
                json={"decision": "REFER", "reason": "Needs payslip verification."})
    from src.db.models import AuditEvent
    db = client.session_factory()
    ev = db.query(AuditEvent).first()
    ev.reason = "tampered"
    with pytest.raises(AuditLogImmutableError):
        db.commit()
    db.rollback(); db.close()


def test_whatif_does_not_persist(client, bundle):
    before = len(client.get("/api/applicants").json())
    r = client.post("/api/whatif", json=_features(bundle))
    assert r.status_code == 200 and "probability" in r.json()
    assert len(client.get("/api/applicants").json()) == before


def test_portfolio_summary_empty_queue(client, bundle):
    body = client.get("/api/portfolio/summary").json()
    assert body["total_applicants"] == 0 and body["total_scores"] == 0
    assert body["pending_refers"] == 0 and body["approval_rate"] is None
    assert body["median_decision_hours"] is None and body["model_version"] is None
    assert body["drift"] is False and body["model_versions"] == 0
    assert body["thresholds"] == {"approve": bundle.approve_threshold,
                                  "refer": bundle.refer_threshold}
    assert len(body["bands"]) == 10 and sum(b["count"] for b in body["bands"]) == 0


def test_passport_matches_the_recorded_log_and_hashes_stably(client, bundle):
    scored = client.post("/api/score", json={"reference": "passport-1",
                                             "features": _features(bundle)}).json()
    detail = client.get(f"/api/applicants/{scored['applicant_id']}").json()
    first = client.get(f"/api/applicants/{scored['applicant_id']}/passport")
    assert first.status_code == 200
    body = first.json()

    latest = detail["history"][-1]
    assert body["score_id"] == scored["score_id"]
    assert body["reference"] == "passport-1"
    assert body["model_version"] == bundle.version
    assert body["decision"] == latest["decision"]
    assert abs(body["probability"] - latest["probability"]) < 1e-12
    assert body["consent_at"] == detail["created_at"]
    assert body["synthetic"] is True
    assert len(body["verification_code"]) == 64
    assert 1 <= len(body["reasons"]) <= 3
    assert all(reason["text"] and reason["label"] for reason in body["reasons"])

    # Read-only and deterministic: the same immutable row yields the same code.
    again = client.get(f"/api/applicants/{scored['applicant_id']}/passport").json()
    assert again["verification_code"] == body["verification_code"]
    assert again["score_id"] == body["score_id"]


def test_passport_404_for_unknown_and_409_without_decision(client, bundle):
    assert client.get("/api/applicants/01ARZ3NDEKTSV4RRFFQ69G5FAV/passport").status_code == 404
    assert client.get("/api/applicants/999/passport").status_code == 404      # never a sequential id

    db = client.session_factory()
    from src.db.models import Applicant
    applicant = Applicant(reference="no-score", org_id=client.users["officer"].org_id,
                          **{f: float(v) for f, v in _features(bundle).items()})
    db.add(applicant)
    db.commit()
    applicant_id = applicant.public_id
    db.close()

    response = client.get(f"/api/applicants/{applicant_id}/passport")
    assert response.status_code == 409
    assert "no recorded decision" in response.json()["detail"]


def test_portfolio_summary_aggregates_from_scorelog(client, bundle):
    for i in range(3):
        client.post("/api/score", json={"reference": f"p-{i}", "features": _features(bundle)})
    body = client.get("/api/portfolio/summary").json()

    latest = [a["latest"] for a in client.get("/api/applicants").json()]
    decides = [l["decision"] for l in latest]
    assert body["total_applicants"] == 3 and body["total_scores"] == 3
    assert body["pending_refers"] == decides.count("REFER")
    assert abs(body["approval_rate"] - decides.count("APPROVE") / 3) < 1e-9
    assert sum(b["count"] for b in body["bands"]) == 3
    assert body["model_version"] == bundle.version and body["drift"] is False
    assert body["median_decision_hours"] is not None and body["median_decision_hours"] >= 0
    # bands are the fixed 0.0-1.0 ladder the histogram draws on
    assert [b["lo"] for b in body["bands"]] == [i / 10 for i in range(10)]
    assert body["bands"][-1]["hi"] == 1.0


def test_portfolio_summary_flags_model_drift(client, bundle):
    client.post("/api/score", json={"features": _features(bundle)})
    # a second version in force (e.g. a model update + rescore by another version)
    db = client.session_factory()
    from src.db.models import Applicant, ScoreLog
    a = db.query(Applicant).first()
    db.add(ScoreLog(applicant_id=a.id, raw_score=0.5, calibrated_score=0.5, decision="REFER",
                    approve_threshold=0.7, refer_threshold=0.6, model_version="cs-v2-older",
                    shap_values=[], shap_units="log-odds", recourse_status="found"))
    db.commit(); db.close()
    body = client.get("/api/portfolio/summary").json()
    assert body["drift"] is True and body["model_versions"] == 2
    assert body["model_version"] == "cs-v2-older"   # newest log wins


def test_score_carries_reason_keys_and_params(client, bundle):
    body = client.post("/api/score", json={"features": _features(bundle)}).json()
    contributions = body["explanation"]["contributions"]
    assert contributions
    for c in contributions:
        effect = "helps" if c["effect"] == "raises" else "hurts"
        assert c["reason_key"] == f"reason.{c['feature']}.{effect}"
        assert c["params"]["value"] == pytest.approx(c["value"])
        assert c["reason"]                    # English text kept for back-compat


def test_score_recourse_carries_action_keys_and_params(client, fitted):
    # A rejected row from the held-out split exercises a FOUND recourse.
    rejected = fitted.test_df[fitted.test_df["approved"] == 0]
    features = {f: float(rejected.iloc[0][f]) for f in fitted.model.features}
    body = client.post("/api/score", json={"features": features}).json()
    rec = body["recourse"]
    assert rec["status"] == "found", rec
    assert rec["changes"]
    for c in rec["changes"]:
        assert c["action_key"] == f"action.{c['feature']}"
        assert c["params"]["from"] == pytest.approx(c["current"])
        assert c["params"]["to"] == pytest.approx(c["suggested"])
        assert c["plain_text"]                # English text kept for back-compat


def test_whatif_carries_reason_keys_and_params(client, bundle):
    body = client.post("/api/whatif", json=_features(bundle)).json()
    top = body["top_contributions"]
    assert top
    for c in top:
        effect = "helps" if c["effect"] == "raises" else "hurts"
        assert c["reason_key"] == f"reason.{c['feature']}.{effect}"
        assert c["params"]["value"] == pytest.approx(c["value"])


def test_log_to_response_backfills_keys_for_legacy_rows():
    log = SimpleNamespace(
        id=7, applicant_id=3, scored_at=None, model_version="cs-v2-old",
        calibrated_score=0.62, raw_score=0.60, decision="REFER",
        approve_threshold=0.75, refer_threshold=0.72,
        notes=json.dumps({
            "explanation": {
                "units": "log-odds",
                "contributions": [
                    {"feature": "transaction_frequency", "value": 12.0,
                     "effect": "raises", "reason": "legacy English"},
                    {"feature": "loan_amount_requested", "value": 90000.0,
                     "effect": "lowers", "reason": "legacy English"},
                ],
            },
            "recourse": {
                "status": "found",
                "changes": [
                    {"feature": "transaction_frequency", "label": "Transaction frequency",
                     "current": 3.0, "suggested": 15.0},
                ],
            },
        }),
    )
    out = log_to_response(log)
    helps, hurts = out["explanation"]["contributions"]
    assert helps["reason_key"] == "reason.transaction_frequency.helps"
    assert hurts["reason_key"] == "reason.loan_amount_requested.hurts"
    assert helps["params"] == {"value": 12.0}
    change = out["recourse"]["changes"][0]
    assert change["action_key"] == "action.transaction_frequency"
    assert change["params"] == {"from": 3.0, "to": 15.0}
    assert change["plain_text"] == "Transaction frequency (3.0 → 15.0)."

