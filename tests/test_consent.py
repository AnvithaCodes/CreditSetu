"""Slice 12: POST /api/applicants/{id}/consent writes append-only consent events to the ledger."""
import sqlite3

import pytest

from src.db.models import Applicant, AuditLogImmutableError, ConsentEvent
from src.ledger import GENESIS

ALL_ON = {"decision": True, "human_review": True, "research": True}


def _features(bundle):
    return dict(bundle.samples[0]["features"])


def _scored(client, bundle):
    """An application the applicant account made (it is theirs); the client stays an officer."""
    return client.own_application(_features(bundle), reference="C-1")


def _consent(client, applicant_id, purposes, as_="applicant"):
    """Post consent signed in as `as_` (None: signed out), then switch back to the officer."""
    client.login_as(as_)
    try:
        return client.post(f"/api/applicants/{applicant_id}/consent", json=purposes)
    finally:
        client.login_as("officer")


def _actor(client):
    return f"applicant:{client.users['applicant'].public_id}"


def test_consent_is_recorded_chained_and_listed(client, bundle):
    scored = _scored(client, bundle)
    r = _consent(client, scored["applicant_id"], {"decision": True, "human_review": True, "research": False})
    assert r.status_code == 201
    first = r.json()
    assert first["purposes"] == {"decision": True, "human_review": True, "research": False}
    assert first["actor"] == _actor(client) and first["prev_hash"] == GENESIS and len(first["row_hash"]) == 64

    second = _consent(client, scored["applicant_id"], ALL_ON).json()
    assert second["actor"] == _actor(client) and second["prev_hash"] == first["row_hash"]

    detail = client.get(f"/api/applicants/{scored['applicant_id']}").json()
    assert [c["id"] for c in detail["consents"]] == [first["id"], second["id"]]
    assert detail["consents"][-1]["purposes"] == ALL_ON           # newest = current consent
    client.login_as("applicant")
    me = client.get("/api/me/applicant").json()
    client.login_as("officer")
    assert me["consents"] == detail["consents"]

    ledger = client.get("/api/ledger/verify").json()
    assert ledger["ok"] is True and ledger["tables"]["consent_events"]["rows"] == 2
    assert ledger["tables"]["consent_events"]["head"] == second["row_hash"]


def test_consent_events_are_append_only(client, bundle):
    scored = _scored(client, bundle)
    _consent(client, scored["applicant_id"], ALL_ON)
    db = client.session_factory()
    ev = db.query(ConsentEvent).one()
    ev.research = False
    with pytest.raises(AuditLogImmutableError):
        db.commit()
    db.rollback()
    with pytest.raises(AuditLogImmutableError):
        db.delete(db.query(ConsentEvent).one())
        db.commit()
    db.close()


def test_editing_a_consent_row_directly_fails_ledger_verification(client, bundle):
    scored = _scored(client, bundle)
    for research in (False, True, False):
        _consent(client, scored["applicant_id"], {**ALL_ON, "research": research})
    db = client.session_factory()
    path = db.get_bind().url.database
    db.close()
    con = sqlite3.connect(path)
    con.execute("UPDATE consent_events SET research = 1 WHERE id = 1")       # rewrite history
    con.commit()
    con.close()
    body = client.get("/api/ledger/verify").json()
    assert body["ok"] is False
    assert body["first_broken"]["table"] == "consent_events" and body["first_broken"]["index"] == 0


def _passport(client, aid):
    return client.get(f"/api/applicants/{aid}/passport").json()


def test_the_passport_reports_the_consent_in_force_when_the_decision_was_made(client, bundle):
    scored = _scored(client, bundle)
    aid = scored["applicant_id"]
    created = client.get(f"/api/applicants/{aid}").json()["created_at"]
    before = _passport(client, aid)
    assert before["consent_at"] == created and before["consent_withdrawn"] is False   # given at submission
    code = before["verification_code"]

    # Consent events AFTER the decision do not change what was in force when it was made.
    _consent(client, aid, ALL_ON)
    _consent(client, aid, {"decision": False, "human_review": True, "research": False})
    after = _passport(client, aid)
    assert after["consent_at"] == created and after["decided_without_consent"] is False
    assert after["consent_withdrawn"] is True                                   # but it is withdrawn now
    assert after["verification_code"] == code                                   # consent never changes the code


def test_a_research_only_toggle_does_not_move_the_consent_date(client, bundle):
    db = client.session_factory()
    a = Applicant(reference="r", source="live", user_id=client.users["applicant"].id, **_features(bundle))
    db.add(a)
    db.commit()
    aid = a.public_id
    db.close()
    granted = _consent(client, aid, {"decision": True, "human_review": True, "research": False}).json()
    _consent(client, aid, ALL_ON)                                     # research only
    scored = client.post(f"/api/applicants/{aid}/rescore").json()     # decided after both
    passport = _passport(client, aid)
    assert passport["score_id"] == scored["score_id"]
    assert passport["consent_at"] == granted["created_at"]            # start of the unbroken grant run


def test_withdrawn_consent_blocks_rescoring_and_is_flagged_on_older_decisions(client, bundle):
    scored = _scored(client, bundle)
    aid = scored["applicant_id"]
    _consent(client, aid, {"decision": False, "human_review": False, "research": False})
    r = client.post(f"/api/applicants/{aid}/rescore")
    assert r.status_code == 409 and "withdrawn consent" in r.json()["detail"]
    regrant = _consent(client, aid, ALL_ON).json()
    rescored = client.post(f"/api/applicants/{aid}/rescore")
    assert rescored.status_code == 200
    passport = _passport(client, aid)
    assert passport["consent_at"] == regrant["created_at"] and passport["consent_withdrawn"] is False


def test_a_decision_recorded_while_consent_was_withdrawn_says_so(client, bundle):
    """Decisions can still arrive through other paths (e.g. the simulator or a direct insert):
    the passport must never present them as made under consent."""
    from src.api.service import get_service, persist_score
    scored = _scored(client, bundle)
    aid = scored["applicant_id"]
    _consent(client, aid, {"decision": False, "human_review": False, "research": False})
    svc = client.app.dependency_overrides[get_service]()
    db = client.session_factory()
    persist_score(db, db.get(Applicant, client.pk(aid)), svc.score(_features(bundle), with_stability=False))
    db.close()
    passport = _passport(client, aid)
    assert passport["decided_without_consent"] is True and passport["consent_at"] is None


def test_consent_appears_in_the_audit_feed(client, bundle):
    scored = _scored(client, bundle)
    ev = _consent(client, scored["applicant_id"], {"decision": True, "human_review": False, "research": False}).json()
    feed = client.get("/api/audit").json()
    row = next(e for e in feed if e["kind"] == "consent")
    assert row["ref"] == f"consent-{ev['id']}" and row["applicant_id"] == scored["applicant_id"]
    assert row["reason"] == "decision: yes · human review: no · research: no"
    assert row["probability"] is None and row["decision"] is None


def test_consent_validation_ownership_and_unknown_applicant(client, bundle):
    scored = _scored(client, bundle)
    aid = scored["applicant_id"]
    assert _consent(client, aid, {"decision": True}).status_code == 422                 # full state required
    assert _consent(client, aid, {**ALL_ON, "extra": 1}).status_code == 422
    # Strict booleans: nothing is coerced into a consent decision.
    assert _consent(client, aid, {"decision": "yes", "human_review": 1, "research": "off"}).status_code == 422
    # No client-supplied actor: it cannot override the account that sent the request.
    assert _consent(client, aid, {**ALL_ON, "actor": "rohan@creditsetu.in"}).status_code == 422
    # Signed in, or nothing.
    assert _consent(client, aid, ALL_ON, as_=None).status_code == 401
    assert _consent(client, "01ARZ3NDEKTSV4RRFFQ69G5FAV", ALL_ON).status_code == 404
    # Another applicant gets 404 (not 403: ids cannot be probed); an officer cannot consent for them.
    assert _consent(client, aid, ALL_ON, as_="applicant2").status_code == 404
    assert _consent(client, aid, ALL_ON, as_="officer").status_code == 403
    db = client.session_factory()
    assert db.query(ConsentEvent).count() == 0                                          # nothing written
    db.close()
    assert _consent(client, aid, {"decision": False, "human_review": False, "research": False}).status_code == 201


def test_openapi_documents_consent(client):
    op = client.app.openapi()["paths"]["/api/applicants/{applicant_id}/consent"]["post"]
    assert "ledger" in op["description"] and {"201", "401", "403", "404", "422"} <= set(op["responses"])
    assert "actor" not in client.app.openapi()["components"]["schemas"]["ConsentRequest"]["properties"]
    assert "consents" in client.app.openapi()["components"]["schemas"]["ApplicantDetail"]["properties"]
