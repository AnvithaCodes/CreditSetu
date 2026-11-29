"""Tests for A4 Signature Features:
  1. Fairness receipt in model_card (derived from model features, context-only age, audit flag rule)
  2. Public /api/public/verify/{code} with ledger-valid status & tampered chain state (no PII)
  3. Anonymised Teach-back comprehension recording & researcher comprehension report
"""

import sqlite3

from src.db.models import TeachbackEvent


def test_model_card_exposes_fairness_receipt_with_context_only_age_and_audit_rule(client):
    card = client.get("/api/model-card").json()
    receipt = card["fairness_receipt"]
    context_features = [f["feature"] for f in receipt["context_only_features"]]
    assert "age" in context_features
    assert set(receipt["excluded_attributes"]) == {"gender", "religion", "caste", "location of residence"}
    assert "|DP|" in receipt["audit_flag_rule"] and "CAL" in receipt["audit_flag_rule"]


def test_public_verify_reports_verified_then_tampered_when_ledger_chain_breaks(client, bundle):
    app = client.own_application(dict(bundle.samples[0]["features"]), key="applicant", reference="VERIFY-TEST")
    aid = app["applicant_id"]
    client.login_as("applicant")
    passport = client.get(f"/api/applicants/{aid}/passport").json()
    code = passport["verification_code"]

    # Public call (signed out) verifies cleanly with no PII
    client.login_as(None)
    ok_res = client.get(f"/api/public/verify/{code}")
    assert ok_res.status_code == 200
    body = ok_res.json()
    assert body["status"] == "verified" and body["valid"] is True and body["ledger_valid"] is True
    assert body["tampered"] is False
    assert body["band"] == passport["band"]
    assert body["probability_range"] == passport["probability_range"]
    assert body["model_version"] == passport["model_version"]
    assert "applicant_id" not in body and "reference" not in body and "VERIFY-TEST" not in str(body)

    # Unknown code -> not_found while ledger remains valid
    miss = client.get(f"/api/public/verify/{'0' * 64}").json()
    assert miss["status"] == "not_found" and miss["ledger_valid"] is True and miss["tampered"] is False

    # Tamper with the hash chain in SQLite -> public verify MUST report tampered!
    db = client.session_factory()
    db_path = db.get_bind().url.database
    db.close()
    con = sqlite3.connect(db_path)
    con.execute("UPDATE score_logs SET row_hash = ? WHERE applicant_id IS NOT NULL", ("f" * 64,))
    con.commit()
    con.close()

    tampered = client.get(f"/api/public/verify/{code}").json()
    assert tampered["status"] == "tampered"
    assert tampered["tampered"] is True
    assert tampered["ledger_valid"] is False
    assert tampered["valid"] is False


def test_teachback_records_anonymised_correctness_and_reports_per_language(client, bundle):
    sample = dict(bundle.samples[1]["features"]) if len(bundle.samples) > 1 else dict(bundle.samples[0]["features"])
    app = client.own_application(sample, key="applicant", reference="TEACHBACK-TEST")
    decision = app["decision"]
    expected_q1 = {"APPROVE": "approved", "REFER": "review", "REJECT": "below"}[decision]
    wrong_q1 = "below" if expected_q1 != "below" else "approved"

    client.login_as("applicant")
    r1 = client.post("/api/me/teachback", json={"language": "hi", "q1_choice": expected_q1, "q2_choice": "estimate_only"})
    assert r1.status_code == 201 and r1.json()["all_correct"] is True

    r2 = client.post("/api/me/teachback", json={"language": "ta", "q1_choice": wrong_q1, "q2_choice": "guaranteed"})
    assert r2.status_code == 201 and r2.json()["all_correct"] is False

    # Table stores zero user/applicant columns (anonymised only)
    cols = {c.name for c in TeachbackEvent.__table__.columns}
    assert "user_id" not in cols and "applicant_id" not in cols

    # Applicant cannot view researcher comprehension aggregate
    assert client.get("/api/research/comprehension").status_code == 403

    # Researcher gets per-language aggregate comprehension report
    client.login_as("researcher")
    rep = client.get("/api/research/comprehension")
    assert rep.status_code == 200
    summary = rep.json()
    assert summary["anonymised"] is True
    assert summary["total_responses"] == 2
    by_lang = {row["language"]: row for row in summary["by_language"]}
    assert by_lang["hi"]["both_correct_rate"] == 1.0
    assert by_lang["ta"]["both_correct_rate"] == 0.0
