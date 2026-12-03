"""Slice 17: applicant self-service -- review requests and staff access in the ledger, the
personal timeline, and data sources."""
import sqlite3

import pytest

from src import config
from src.db.models import Applicant, AuditLogImmutableError, CaseEvent

def _scored(client, bundle, key="applicant"):
    """An application made by this applicant account; the client is then signed in as them."""
    scored = client.own_application(dict(bundle.samples[0]["features"]), key=key, reference="C-1")
    client.login_as(key)
    return scored


def _as(client, key, method, url, **kw):
    """One request signed in as `key`, then back to the applicant."""
    client.login_as(key)
    try:
        return getattr(client, method)(url, **kw)
    finally:
        client.login_as("applicant")


def _me_actor(client):
    return f"applicant:{client.users['applicant'].public_id}"


def test_review_request_is_a_chained_ledger_event(client, bundle):
    a = _scored(client, bundle)
    r = client.post("/api/me/review-request", json={"message": "  Please check my GST months.  "})
    assert r.status_code == 201
    body = r.json()
    assert body["kind"] == "review_request" and body["actor"] == _me_actor(client)
    assert body["applicant_id"] == a["applicant_id"]
    assert body["detail"] == {"message": "Please check my GST months."}
    assert len(body["row_hash"]) == 64
    ledger = _as(client, "officer", "get", "/api/ledger/verify").json()
    assert ledger["ok"] and ledger["tables"]["case_events"]["rows"] == 1
    assert ledger["tables"]["case_events"]["head"] == body["row_hash"]


def test_review_request_without_a_message_and_validation(client, bundle):
    _scored(client, bundle)
    assert client.post("/api/me/review-request", json={}).json()["detail"] == {}
    assert client.post("/api/me/review-request", json={"message": "x" * 501}).status_code == 422
    assert client.post("/api/me/review-request", json={"actor": "someone"}).status_code == 422
    assert _as(client, None, "post", "/api/me/review-request", json={}).status_code == 401
    assert _as(client, "officer", "post", "/api/me/review-request", json={}).status_code == 403
    assert _as(client, "applicant2", "post", "/api/me/review-request", json={}).status_code == 404   # no application


def test_review_request_needs_consent_for_human_review(client, bundle):
    a = _scored(client, bundle)
    client.post(f"/api/applicants/{a['applicant_id']}/consent",
                json={"decision": True, "human_review": False, "research": False})
    assert client.post("/api/me/review-request", json={}).status_code == 409
    client.post(f"/api/applicants/{a['applicant_id']}/consent",
                json={"decision": True, "human_review": True, "research": False})
    assert client.post("/api/me/review-request", json={}).status_code == 201


def test_staff_access_is_recorded_but_not_the_owners_own_views(client, bundle):
    a = _scored(client, bundle)
    url = f"/api/applicants/{a['applicant_id']}/access"
    r = _as(client, "officer", "post", url, json={"what": "reasons"})
    assert r.status_code == 201 and r.json()["actor"] == "RM-1" and r.json()["detail"] == {"what": "reasons"}
    assert client.post(url, json={}).status_code == 403                    # the owner is not staff
    assert _as(client, None, "post", url, json={}).status_code == 401
    assert _as(client, "officer", "post", "/api/applicants/99999/access", json={}).status_code == 404
    assert _as(client, "other_officer", "post", url, json={}).status_code == 404   # another lender
    assert _as(client, "officer", "post", url, json={"what": "everything"}).status_code == 422


def test_timeline_lists_everything_newest_first_without_probabilities(client, bundle):
    a = _scored(client, bundle)
    aid = a["applicant_id"]
    client.post(f"/api/applicants/{aid}/consent", json={"decision": True, "human_review": True, "research": False})
    _as(client, "officer", "post", f"/api/applicants/{aid}/access", json={"what": "reasons"})
    client.post("/api/me/review-request", json={})
    items = client.get("/api/me/timeline").json()
    kinds = [i["kind"] for i in items]
    assert kinds[0] == "review_request" and kinds[-1] == "submitted"
    assert set(kinds) == {"submitted", "decision", "consent", "access", "review_request"}
    assert [i["at"] for i in items] == sorted((i["at"] for i in items), reverse=True)
    access = next(i for i in items if i["kind"] == "access")
    assert access["by"] == "officer" and access["detail"] == {"what": "reasons"}
    decision = next(i for i in items if i["kind"] == "decision")
    assert set(decision["detail"]) == {"decision", "model_version"}
    assert "probability" not in str(items)


def test_timeline_includes_overrides_by_an_officer(client, bundle):
    a = _scored(client, bundle)
    _as(client, "officer", "post", f"/api/applicants/{a['applicant_id']}/override",
        json={"decision": "APPROVE", "reason": "Verified GST filings by phone", "actor": "rohan"})
    items = client.get("/api/me/timeline").json()
    override = next(i for i in items if i["kind"] == "override")
    assert override == {**override, "by": "officer", "detail": {"decision": "APPROVE"}}


def test_data_sources_follow_policy_and_consent(client, bundle):
    a = _scored(client, bundle)
    sources = client.get("/api/me/data-sources").json()
    assert [s["id"] for s in sources] == ["upi", "recharge", "gst"]
    assert [s["retention_days"] for s in sources] == [s["retention_days"] for s in config.DATA_SOURCES]
    detail = client.get(f"/api/applicants/{a['applicant_id']}").json()
    assert all(s["last_sync"] == detail["created_at"] for s in sources)
    assert all(s["in_use"] for s in sources)
    # Every model input except the loan amount (asked on the form) has exactly one source.
    fed = [f for s in sources for f in s["features"]]
    assert sorted(fed) == sorted(f for f in bundle.model.features if f != "loan_amount_requested")
    client.post(f"/api/applicants/{a['applicant_id']}/consent",
                json={"decision": False, "human_review": True, "research": False})
    assert not any(s["in_use"] for s in client.get("/api/me/data-sources").json())


def test_case_events_are_append_only_and_tamper_evident(client, bundle):
    a = _scored(client, bundle)
    client.post("/api/me/review-request", json={"message": "one"})
    client.post("/api/me/review-request", json={"message": "two"})
    db = client.session_factory()
    ev = db.query(CaseEvent).first()
    ev.detail = {"message": "edited"}
    with pytest.raises(AuditLogImmutableError):
        db.commit()
    db.rollback()
    with pytest.raises(AuditLogImmutableError):
        db.delete(db.query(CaseEvent).first())
        db.commit()
    db.rollback()
    path = db.get_bind().url.database
    db.close()
    # Editing the row behind the ORM's back breaks the chain.
    con = sqlite3.connect(path)
    con.execute("UPDATE case_events SET actor = 'someone-else' WHERE id = (SELECT MIN(id) FROM case_events)")
    con.commit()
    con.close()
    report = _as(client, "officer", "get", "/api/ledger/verify").json()
    assert not report["ok"] and report["first_broken"]["table"] == "case_events"
    assert a  # keep the fixture alive


def test_openapi_documents_the_self_service_endpoints(client):
    paths = client.get("/openapi.json").json()["paths"]
    for path in ("/api/me/review-request", "/api/me/timeline", "/api/me/data-sources", "/api/applicants/{applicant_id}/access"):
        assert path in paths


def test_syncing_a_source_rechecks_it_and_changes_nothing(client, bundle):
    a = _scored(client, bundle)
    before = client.get(f"/api/applicants/{a['applicant_id']}").json()
    r = client.post("/api/me/data-sources/sync", json={"source": "upi"})
    assert r.status_code == 200
    body = r.json()
    assert body["id"] == "upi" and body["new_records"] == 0 and body["synthetic"] is True
    assert body["last_sync"] == before["created_at"] and body["checked_at"] >= before["created_at"]
    after = client.get(f"/api/applicants/{a['applicant_id']}").json()
    assert after["history"] == before["history"]              # no new score, no change of inputs
    assert client.post("/api/me/data-sources/sync", json={"source": "bank"}).status_code == 422


def test_a_withdrawn_source_cannot_be_synced(client, bundle):
    a = _scored(client, bundle)
    client.post(f"/api/applicants/{a['applicant_id']}/consent",
                json={"decision": False, "human_review": True, "research": False})
    assert client.post("/api/me/data-sources/sync", json={"source": "gst"}).status_code == 409


def test_only_the_applicant_syncs_their_sources(client, bundle):
    _scored(client, bundle)
    assert _as(client, "officer", "post", "/api/me/data-sources/sync", json={"source": "upi"}).status_code == 403


def test_sync_is_allowed_on_the_read_only_demo():
    from src import config
    assert "/api/me/data-sources/sync" in config.READ_ONLY_ALLOWED
