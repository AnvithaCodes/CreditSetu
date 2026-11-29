"""Slice 11: GET /api/verify/{code} and the demo identity -> application mapping."""
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

from src import config
from src.db.models import Applicant

ROOT = Path(__file__).resolve().parents[1]
ASHA = "asha@example.in"
NO_SUCH = "01ARZ3NDEKTSV4RRFFQ69G5FAV"


def _features(bundle):
    return dict(bundle.samples[0]["features"])


def _score(client, bundle, reference="PII-REF-77"):
    return client.post("/api/score", json={"reference": reference, "features": _features(bundle)}).json()


def _code(client, applicant_id):
    return client.get(f"/api/applicants/{applicant_id}/passport").json()["verification_code"]


def _me(client, path, as_="applicant"):
    client.login_as(as_)
    try:
        return client.get(path)
    finally:
        client.login_as("officer")


# --- /api/verify/{code} -----------------------------------------------------------------
def test_verify_returns_band_range_and_model_version_without_pii(client, bundle):
    scored = _score(client, bundle)
    passport = client.get(f"/api/applicants/{scored['applicant_id']}/passport").json()
    r = client.get(f"/api/verify/{passport['verification_code']}")
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"valid", "band", "probability_range", "model_version", "scored_at", "synthetic"}
    assert body["valid"] is True and body["synthetic"] is True
    assert body["band"] == passport["band"] and body["probability_range"] == passport["probability_range"]
    assert body["model_version"] == passport["model_version"] == scored["model_version"]
    # No PII and no exact probability anywhere in the response.
    raw = r.text
    assert "PII-REF-77" not in raw and "applicant_id" not in raw and "reference" not in raw
    assert repr(scored["probability"]) not in raw and "probability\"" not in raw


def test_verify_accepts_uppercase_and_rejects_malformed_or_unknown_codes(client, bundle):
    scored = _score(client, bundle)
    code = _code(client, scored["applicant_id"])
    assert client.get(f"/api/verify/{code.upper()}").status_code == 200
    assert client.get("/api/verify/abc").status_code == 422
    assert client.get(f"/api/verify/{'g' * 64}").status_code == 422
    miss = client.get(f"/api/verify/{'0' * 64}")
    assert miss.status_code == 404 and "No recorded decision" in miss.json()["detail"]


def test_verify_finds_rows_scored_after_the_index_was_built(client, bundle):
    first = _score(client, bundle, "A")
    assert client.get(f"/api/verify/{_code(client, first['applicant_id'])}").status_code == 200
    second = _score(client, bundle, "B")
    assert client.get(f"/api/verify/{_code(client, second['applicant_id'])}").status_code == 200


def test_a_tampered_decision_no_longer_verifies(client, bundle):
    scored = _score(client, bundle)
    code = _code(client, scored["applicant_id"])
    assert client.get(f"/api/verify/{code}").status_code == 200          # now cached in the index
    db = client.session_factory()
    path = db.get_bind().url.database
    db.close()
    con = sqlite3.connect(path)
    con.execute("UPDATE score_logs SET decision = 'APPROVE', calibrated_score = 0.99 WHERE id = ?",
                (scored["score_id"],))
    con.commit()
    con.close()
    assert client.get(f"/api/verify/{code}").status_code == 404         # re-hashed, not trusted


# --- /api/me ------------------------------------------------------------------------------
def test_me_needs_an_applicant_session(client):
    for path in ("/api/me/applicant", "/api/me/passport"):
        r = _me(client, path, as_=None)
        assert r.status_code == 401 and "Sign in" in r.json()["detail"]
        assert client.get(path, headers={"X-Demo-Identity": ASHA}).status_code == 403   # header ignored
        assert _me(client, path, as_="researcher").status_code == 403


def test_me_is_404_when_no_application_is_linked(client, bundle):
    _score(client, bundle)                                   # the officer's: not the applicant's
    for path in ("/api/me/applicant", "/api/me/passport"):
        assert _me(client, path).status_code == 404


def test_me_returns_the_newest_application_of_that_account_only(client, bundle):
    mine_old = client.own_application(_features(bundle), reference="OLD")
    other = client.own_application(_features(bundle), key="applicant2", reference="SOMEONE-ELSE")
    mine_new = client.own_application(_features(bundle), reference="NEW")
    r = _me(client, "/api/me/applicant")
    assert r.status_code == 200
    body = r.json()
    assert body["applicant_id"] == mine_new["applicant_id"] and body["reference"] == "NEW"
    assert body["history"][-1]["score_id"] == mine_new["score_id"]
    assert _me(client, "/api/me/applicant", as_="applicant2").json()["applicant_id"] == other["applicant_id"]
    assert mine_old["applicant_id"] != body["applicant_id"]

    passport = _me(client, "/api/me/passport").json()
    assert passport["applicant_id"] == mine_new["applicant_id"]
    assert passport["verification_code"] == _code(client, mine_new["applicant_id"])


def test_me_passport_is_409_before_a_decision(client, bundle):
    db = client.session_factory()
    a = Applicant(reference="pending", source="live", user_id=client.users["applicant"].id, **_features(bundle))
    db.add(a)
    db.commit()
    db.close()
    assert _me(client, "/api/me/applicant").json()["history"] == []
    assert _me(client, "/api/me/passport").status_code == 409


@pytest.mark.skipif(not config.MODEL_PATH.exists(), reason="needs the served model (python -m src.train)")
def test_seed_script_links_the_demo_application_to_the_applicant_account(tmp_path):
    url = f"sqlite:///{tmp_path / 'seed.db'}"
    env = {**os.environ, "DATABASE_URL": url}
    run = lambda: subprocess.run([sys.executable, "scripts/seed_demo_dashboard.py"], cwd=ROOT,
                                 env=env, capture_output=True, text=True, timeout=300)
    first = run()
    assert first.returncode == 0, first.stderr
    engine = create_engine(url)
    owner_sql = text("SELECT u.phone FROM applicants a JOIN users u ON u.id = a.user_id "
                     "WHERE a.reference = 'DEMO-DASH'")
    with engine.begin() as conn:
        assert conn.execute(owner_sql).scalar() == "+919000000001"          # Asha's demo account
        conn.execute(text("UPDATE applicants SET user_id = NULL, owner = NULL"))   # an older seed
    engine.dispose()
    again = run()
    assert again.returncode == 0 and "linked DEMO-DASH" in again.stdout
    engine = create_engine(url)
    with engine.connect() as conn:
        assert conn.execute(owner_sql).scalar() == "+919000000001"
    engine.dispose()


def test_openapi_documents_verify_and_me(client):
    paths = client.app.openapi()["paths"]
    verify = paths["/api/verify/{code}"]["get"]
    assert "No PII" in verify["description"] and {"404", "422"} <= set(verify["responses"])
    me = paths["/api/me/applicant"]["get"]
    assert "applicant account only" in me["description"] and {"401", "403", "404"} <= set(me["responses"])
    assert "409" in paths["/api/me/passport"]["get"]["responses"]
    assert "X-Demo-Identity" not in json.dumps(paths)                     # sessions, not a header



def test_verify_rounds_the_timestamp_to_the_minute(client, bundle):
    scored = _score(client, bundle)
    body = client.get(f"/api/verify/{_code(client, scored['applicant_id'])}").json()
    assert body["scored_at"].endswith(":00Z") or body["scored_at"].endswith(":00+00:00")
    assert scored["scored_at"][:16] in body["scored_at"]                    # same minute


def test_a_new_row_is_found_by_extending_without_a_full_rebuild(client, bundle, monkeypatch):
    from src.passport import passport_index
    first = _score(client, bundle, "A")
    assert client.get(f"/api/verify/{_code(client, first['applicant_id'])}").status_code == 200
    rebuilds = []
    real = passport_index._extend
    monkeypatch.setattr(passport_index, "_extend",
                        lambda db, model, full=False: (rebuilds.append(full), real(db, model, full=full))[1])
    second = _score(client, bundle, "B")
    assert client.get(f"/api/verify/{_code(client, second['applicant_id'])}").status_code == 200
    assert True not in rebuilds                                            # extend only


def test_a_miss_does_not_rebuild_on_every_request(client, bundle, monkeypatch):
    from src.passport import passport_index
    scored = _score(client, bundle)
    assert client.get(f"/api/verify/{_code(client, scored['applicant_id'])}").status_code == 200
    full = []
    real = passport_index._extend
    monkeypatch.setattr(passport_index, "_extend",
                        lambda db, model, full_=False, **kw: (full.append(kw.get("full", full_)),
                                                              real(db, model, full=kw.get("full", full_)))[1])
    for i in range(5):
        assert client.get(f"/api/verify/{format(i, '064x')}").status_code == 404
    assert full.count(True) <= 1                                           # at most one per minute


def test_api_timestamps_carry_an_explicit_utc_offset(client, bundle):
    """SQLite returns naive values; a browser would read a naive ISO string as LOCAL time."""
    scored = _score(client, bundle)
    detail = client.get(f"/api/applicants/{scored['applicant_id']}").json()
    for value in (scored["scored_at"], detail["created_at"], detail["history"][0]["scored_at"],
                  client.get(f"/api/applicants/{scored['applicant_id']}/passport").json()["consent_at"]):
        assert value.endswith("Z") or value.endswith("+00:00"), value
