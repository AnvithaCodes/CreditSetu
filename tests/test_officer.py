"""Slice 18: officer console -- attention (ageing refers, escalations, review requests), notes
and escalations in the ledger, the ledger viewer and the JSONL export."""
import hashlib
import json
from datetime import datetime, timedelta, timezone

from src.db.models import Applicant, CaseEvent, ScoreLog

NOW = datetime.now(timezone.utc)


def _applicant(client, bundle, reference="C-1"):
    return client.post("/api/score", json={"reference": reference,
                                           "features": dict(bundle.samples[0]["features"])}).json()["applicant_id"]


def _refer(client, applicant_id, hours_ago):
    """Append a REFER decision scored `hours_ago` (the only way to age a row: it is append-only)."""
    db = client.session_factory()
    db.add(ScoreLog(applicant_id=client.pk(applicant_id), raw_score=0.75, calibrated_score=0.75, decision="REFER",
                    approve_threshold=0.76, refer_threshold=0.74, model_version="cs-test",
                    shap_values=[], shap_units="log-odds", recourse_status="found",
                    scored_at=NOW - timedelta(hours=hours_ago)))
    db.commit()
    db.close()


def test_attention_buckets_pending_refers_by_age(client, bundle):
    ids = [_applicant(client, bundle, f"C-{i}") for i in range(4)]
    for applicant_id, hours in zip(ids, [1, 10, 30, 100]):
        _refer(client, applicant_id, hours)
    body = client.get("/api/officer/attention").json()
    assert body["pending_refers"] == 4 and body["aged_refers"] == 2
    assert [b["count"] for b in body["ageing"]] == [1, 1, 1, 1]
    assert [b["label"] for b in body["ageing"]] == ["Under 4 h", "4–24 h", "1–3 days", "Over 3 days"]
    aged = [i for i in body["items"] if i["why"] == "aged_refer"]
    assert [i["applicant_id"] for i in aged] == [ids[3], ids[2]]          # oldest first
    assert aged[0]["hours"] > 99


def test_an_override_after_the_refer_resolves_it(client, bundle):
    a = _applicant(client, bundle)
    _refer(client, a, 30)
    assert client.get("/api/officer/attention").json()["aged_refers"] == 1
    client.post(f"/api/applicants/{a}/override", json={"decision": "APPROVE", "reason": "Payslips verified."})
    body = client.get("/api/officer/attention").json()
    assert body["pending_refers"] == 0 and body["items"] == []


def test_escalation_is_a_chained_note_that_stays_open_until_an_override(client, bundle):
    a = _applicant(client, bundle)
    r = client.post(f"/api/applicants/{a}/note",
                    json={"reason": "Needs senior review: conflicting signals", "action": "escalate", "actor": "rohan"})
    assert r.status_code == 201
    ev = r.json()
    assert ev["kind"] == "note" and ev["decision"] is None and ev["detail"]["action"] == "escalate"
    assert len(ev["row_hash"]) == 64
    client.post(f"/api/applicants/{a}/note", json={"reason": "Called the applicant."})     # plain note
    items = client.get("/api/officer/attention").json()["items"]
    assert [(i["why"], i["detail"]) for i in items] == [("escalated", "Needs senior review: conflicting signals")]
    client.post(f"/api/applicants/{a}/override", json={"decision": "REJECT", "reason": "Senior review: decline."})
    assert client.get("/api/officer/attention").json()["items"] == []
    assert client.get("/api/ledger/verify").json()["ok"]


def test_note_validation(client, bundle):
    a = _applicant(client, bundle)
    assert client.post(f"/api/applicants/{a}/note", json={"reason": "x"}).status_code == 422
    assert client.post(f"/api/applicants/{a}/note", json={"reason": "ok ok", "action": "approve"}).status_code == 422
    assert client.post("/api/applicants/999/note", json={"reason": "ok ok"}).status_code == 404


def test_open_review_request_needs_attention(client, bundle):
    a = _applicant(client, bundle)
    db = client.session_factory()
    db.add(CaseEvent(applicant_id=client.pk(a), actor="asha@example.in", kind="review_request",
                     detail={"message": "Please check my GST months."}))
    db.commit()
    db.close()
    items = client.get("/api/officer/attention").json()["items"]
    assert [(i["why"], i["detail"]) for i in items] == [("review_request", "Please check my GST months.")]


def test_ledger_entries_newest_first_with_chain_positions_and_filters(client, bundle):
    a = _applicant(client, bundle, "DEMO-A")
    b = _applicant(client, bundle, "DEMO-B")
    client.post(f"/api/applicants/{a}/override", json={"decision": "APPROVE", "reason": "Verified."})
    client.post(f"/api/applicants/{b}/note", json={"reason": "Escalate please", "action": "escalate"})
    body = client.get("/api/ledger/entries?table=score_logs").json()
    assert body["rows"] == 2 and body["matched"] == 2
    assert [e["index"] for e in body["entries"]] == [1, 0]
    assert body["entries"][0]["prev_hash"] == body["entries"][1]["row_hash"]
    assert body["entries"][0]["reference"] == "DEMO-B" and body["entries"][0]["kind"] == "decision"
    assert "P(repay)" in body["entries"][0]["summary"]

    events = client.get("/api/ledger/entries?table=audit_events").json()["entries"]
    assert [e["kind"] for e in events] == ["escalate", "override"]
    only = client.get("/api/ledger/entries?table=audit_events&kind=escalate").json()
    assert only["matched"] == 1 and only["entries"][0]["index"] == 1
    assert client.get("/api/ledger/entries?table=score_logs&reference=demo-a").json()["matched"] == 1
    page = client.get("/api/ledger/entries?table=score_logs&limit=1").json()
    assert page["next_before_id"] is not None
    older = client.get(f"/api/ledger/entries?table=score_logs&limit=1&before_id={page['next_before_id']}").json()
    assert older["entries"][0]["index"] == 0 and older["next_before_id"] is None
    assert client.get("/api/ledger/entries?table=users").status_code == 404
    assert client.get("/api/ledger/entries?table=score_logs&kind=consent").status_code == 422


def test_jsonl_export_lets_anyone_rederive_every_hash(client, bundle):
    a = _applicant(client, bundle)
    client.post(f"/api/applicants/{a}/note", json={"reason": "Called the applicant."})
    r = client.get("/api/ledger/export.jsonl")
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/x-ndjson")
    assert "attachment" in r.headers["content-disposition"]
    lines = [json.loads(line) for line in r.text.splitlines()]
    assert {line["table"] for line in lines} == {"score_logs", "audit_events"}
    prev = {}
    for line in lines:
        payload = {k: v for k, v in line.items() if k not in ("id", "index", "row_hash")}
        blob = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        assert hashlib.sha256(blob.encode("utf-8")).hexdigest() == line["row_hash"]
        assert line["prev_hash"] == prev.get(line["table"], "0" * 64)
        prev[line["table"]] = line["row_hash"]
    one = client.get("/api/ledger/export.jsonl?table=audit_events").text.splitlines()
    assert len(one) == 1


def test_applicants_lists_beyond_500(client, bundle):
    db = client.session_factory()
    features = dict(bundle.samples[0]["features"])
    org = client.users["officer"].org_id
    db.add_all([Applicant(reference=f"BULK-{i}", org_id=org, **features) for i in range(520)])
    db.commit()
    db.close()
    assert len(client.get("/api/applicants?limit=600").json()) == 520
