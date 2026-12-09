"""Slice 23: accounts, sessions and authorisation -- IDOR, expired and forged tokens, role
escalation, brute force, refresh rotation, staff-only-by-script, and auth events in the ledger."""
import json
import subprocess
import sys
import time
from pathlib import Path

import pytest

from src import config, security
from src.db.models import AuthEvent, StaffInvite, User

ROOT = Path(__file__).resolve().parents[1]
PW = "Passw0rd-test"
NO_SUCH = "01ARZ3NDEKTSV4RRFFQ69G5FAV"


def _features(bundle):
    return dict(bundle.samples[0]["features"])


def _events(client, kind=None):
    db = client.session_factory()
    try:
        q = db.query(AuthEvent).order_by(AuthEvent.id)
        return [e for e in q if kind is None or e.kind == kind]
    finally:
        db.close()


def _register(client, email="sunita@example.in", password="Secret-123", name="Sunita Devi", mobile=None):
    """Sign up the way a person does: ask for a code, read it from the (test) inbox, submit."""
    assert client.post("/api/auth/otp", json={"email": email, "language": "hi"}).status_code == 200
    sent = [d for d in client.outbox.sent if d.to == email.strip().lower()]
    otp = sent[-1].code if sent and sent[-1].code else "000000"     # an existing account gets no code
    return client.post("/api/auth/register", json={"name": name, "email": email, "password": password,
                                                  "otp": otp, "language": "hi", "mobile": mobile})


# --- every /api route needs a session ---------------------------------------------------------
def test_every_api_route_needs_a_session_except_the_public_few(client):
    client.login_as(None)
    public = {"/api/health", "/api/verify/{code}"}
    for path, ops in client.app.openapi()["paths"].items():
        if path in public or path.startswith(("/api/auth/", "/api/public/")):
            continue
        for method in ops:
            url = path.replace("{applicant_id}", NO_SUCH).replace("{code}", "0" * 64)
            url = url.replace("{score_id}", "1").replace("{name}", "x").replace("{lang}", "hi")
            url = url.replace("{quarter}", "2024Q1").replace("{sample_id}", "1")
            r = client.request(method.upper(), url, json={})
            assert r.status_code == 401, (method, path, r.status_code)
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/public/landing").status_code == 200


def test_public_landing_carries_no_verification_code_and_no_exact_probability(client):
    client.login_as(None)
    body = client.get("/api/public/landing").json()
    assert "verification_code\": \"" not in json.dumps(body)       # never a real, verifiable code
    sample = body["sample_passport"]
    if sample is not None:                                        # needs reliability bins in the card
        assert sample["verification_code"] is None and sample["sample"] and sample["synthetic"]
        assert "probability" not in sample and {"low", "high"} <= set(sample["probability_range"])


# --- IDOR: applicant A reading B -> 404 ---------------------------------------------------------
def test_applicant_a_cannot_reach_applicant_b(client, bundle):
    b = client.own_application(_features(bundle), key="applicant2", reference="B")["applicant_id"]
    a = client.own_application(_features(bundle), key="applicant", reference="A")["applicant_id"]
    client.login_as("applicant")
    assert client.get(f"/api/applicants/{a}").status_code == 200
    assert client.get(f"/api/applicants/{a}/passport").status_code == 200
    for method, url, body in [
        ("GET", f"/api/applicants/{b}", None),
        ("GET", f"/api/applicants/{b}/passport", None),
        ("POST", f"/api/applicants/{b}/consent", {"decision": True, "human_review": True, "research": False}),
        ("POST", f"/api/applicants/{b}/rescore", {"features": _features(bundle)}),
    ]:
        r = client.request(method, url, json=body)
        assert r.status_code == 404, (url, r.status_code)          # same as an id that does not exist
        assert r.json()["detail"] == "Application not found"
    assert client.get(f"/api/applicants/{NO_SUCH}").json()["detail"] == "Application not found"


def test_sequential_integer_ids_are_never_accepted(client, bundle):
    scored = client.own_application(_features(bundle))
    assert len(scored["applicant_id"]) == 26 and not scored["applicant_id"].isdigit()
    pk = client.pk(scored["applicant_id"])
    client.login_as("officer")
    assert client.get(f"/api/applicants/{scored['applicant_id']}").status_code == 200
    assert client.get(f"/api/applicants/{pk}").status_code == 404


def test_officers_see_only_their_organisations_applications(client, bundle):
    aid = client.own_application(_features(bundle))["applicant_id"]
    client.login_as("officer")
    assert aid in [x["applicant_id"] for x in client.get("/api/applicants").json()]
    client.login_as("other_officer")
    assert aid not in [x["applicant_id"] for x in client.get("/api/applicants").json()]
    assert client.get(f"/api/applicants/{aid}").status_code == 404
    r = client.post(f"/api/applicants/{aid}/override", json={"decision": "APPROVE", "reason": "Checked the GST filings"})
    assert r.status_code == 404


def test_researchers_see_aggregates_never_one_applicant(client, bundle):
    aid = client.own_application(_features(bundle))["applicant_id"]
    client.login_as("researcher")
    assert client.get("/api/research/claims").status_code == 200
    assert client.get(f"/api/applicants/{aid}").status_code == 404
    assert client.get("/api/applicants").status_code == 403


# --- role escalation ----------------------------------------------------------------------------
def test_an_applicant_cannot_use_staff_routes(client, bundle):
    aid = client.own_application(_features(bundle))["applicant_id"]
    client.login_as("applicant")
    for method, url, body in [
        ("POST", f"/api/applicants/{aid}/override", {"decision": "APPROVE", "reason": "I approve myself"}),
        ("POST", f"/api/applicants/{aid}/note", {"text": "a note"}),
        ("GET", "/api/applicants", None),
        ("GET", "/api/portfolio/summary", None),
        ("GET", "/api/research/claims", None),
        ("GET", "/api/research/results", None),
        ("GET", "/api/ledger/verify", None),
        ("GET", "/api/officer/attention", None),
    ]:
        r = client.request(method, url, json=body)
        assert r.status_code == 403, (url, r.status_code)


def test_overrides_need_an_officer_and_record_the_signed_in_one(client, bundle):
    aid = client.own_application(_features(bundle))["applicant_id"]
    client.login_as("researcher")
    body = {"decision": "APPROVE", "reason": "Verified GST filings by phone", "actor": "someone-else"}
    assert client.post(f"/api/applicants/{aid}/override", json=body).status_code == 403
    client.login_as("officer")
    r = client.post(f"/api/applicants/{aid}/override", json=body)
    assert r.status_code in (200, 201)
    detail = client.get(f"/api/applicants/{aid}").json()
    assert "someone-else" not in json.dumps(detail) and "RM-1" in json.dumps(detail)


def test_the_role_claim_in_a_token_is_not_trusted(client):
    """Even a correctly signed token claiming 'officer' for an applicant account acts as the
    applicant: the role is read from the database, not the token."""
    u = client.users["applicant"]
    now = int(time.time())
    forged = security.encode_jwt({"typ": "access", "sub": u.public_id, "role": "officer", "org": u.org_id,
                                  "iat": now, "exp": now + 60, "jti": "x"})
    client.cookies.clear()
    client.cookies.set(security.ACCESS_COOKIE, forged)
    assert client.get("/api/applicants").status_code == 403
    assert client.get("/api/auth/me").json()["role"] == "applicant"


@pytest.mark.parametrize("tamper", ["signature", "alg_none", "other_key", "refresh_as_access", "garbage"])
def test_forged_tokens_are_401(client, tamper, monkeypatch):
    u = client.users["officer"]
    good = security.access_token(u)
    head, body, sig = good.split(".")
    if tamper == "signature":
        token = f"{head}.{body}.{sig[:-2]}{'AA' if sig[-2:] != 'AA' else 'BB'}"
    elif tamper == "alg_none":
        none_head = security._b64(json.dumps({"alg": "none", "typ": "JWT"}).encode())
        token = f"{none_head}.{body}."
    elif tamper == "other_key":
        monkeypatch.setattr(config, "SECRET_KEY", "x" * 48)
        token = security.access_token(u)
        monkeypatch.setattr(config, "SECRET_KEY", "")
    elif tamper == "refresh_as_access":
        claims = json.loads(security._unb64(body))
        token = security.encode_jwt({**claims, "typ": "refresh"})
    else:
        token = "not-a-token"
    client.cookies.clear()
    client.cookies.set(security.ACCESS_COOKIE, token)
    r = client.get("/api/applicants")
    assert r.status_code == 401 and r.json()["detail"].startswith("Session invalid")


def test_an_expired_access_token_is_401(client):
    u = client.users["officer"]
    stale = security.access_token(u, now=time.time() - config.ACCESS_TOKEN_TTL_S - 1)
    client.cookies.clear()
    client.cookies.set(security.ACCESS_COOKIE, stale)
    r = client.get("/api/applicants")
    assert r.status_code == 401 and "expired" in r.json()["detail"]
    with pytest.raises(security.TokenError):
        security.decode_jwt(security.access_token(u), now=time.time() + config.ACCESS_TOKEN_TTL_S + 1)


def test_a_deleted_account_token_is_401(client):
    ghost = User(public_id=NO_SUCH, role="officer", display_name="Gone", org_id=None)
    client.cookies.clear()
    client.cookies.set(security.ACCESS_COOKIE, security.access_token(ghost))
    assert client.get("/api/auth/me").status_code == 401


# --- register, sign in, refresh, sign out --------------------------------------------------------
def test_register_signs_in_an_applicant_and_records_it(client):
    client.cookies.clear()
    r = _register(client, mobile="98765 43210")
    assert r.status_code == 201
    body = r.json()
    assert body["role"] == "applicant" and body["mobile"] == "••••••3210" and body["application_id"] is None
    assert body["email"] == "s•••@example.in"
    assert body["language"] == "hi" and len(body["id"]) == 26
    set_cookie = r.headers.get_list("set-cookie")
    access = next(c for c in set_cookie if c.startswith("cs_access="))
    refresh = next(c for c in set_cookie if c.startswith("cs_refresh="))
    assert "HttpOnly" in access and "SameSite=strict" in access.replace("Strict", "strict") and "Path=/api" in access
    assert "Path=/api/auth" in refresh and "Max-Age=604800" in refresh and "Max-Age=900" in access
    assert client.get("/api/auth/me").json()["id"] == body["id"]
    db = client.session_factory()
    stored = db.query(User).filter(User.public_id == body["id"]).one().password_hash
    db.close()
    assert stored.startswith("$argon2id$") and "Secret-123" not in stored
    assert [e.kind for e in _events(client)][-2:] == ["register", "login"] or _events(client, "register")


def test_register_rules(client):
    client.cookies.clear()
    assert _register(client, email="a@example.in", password="short1").status_code == 422
    assert _register(client, email="b@example.in", password="nodigitshere").status_code == 422
    assert _register(client, email="c@example.in", password="Password123").status_code == 422   # breached
    assert client.post("/api/auth/otp", json={"email": "not-an-email"}).status_code == 422
    assert client.post("/api/auth/register", json={"name": "X Y", "email": "x@", "password": "Secret-123",
                                                  "otp": "123456"}).status_code == 422
    bad = client.post("/api/auth/register", json={"name": "X Y", "email": "nobody@example.in",
                                                 "password": "Secret-123", "otp": "000000"})
    assert bad.status_code == 422 and "code" in bad.json()["detail"]
    # The mobile number is optional, but checked when it is filled in.
    assert _register(client, email="d@example.in", mobile="12345").status_code == 422
    # Staff are never self-service: no role field, and register only ever makes applicants.
    r = client.post("/api/auth/register", json={"name": "Eve", "email": "eve@example.in", "password": "Secret-123",
                                               "otp": "123456", "role": "officer"})
    assert r.status_code == 422


def test_new_applicants_create_their_own_application(client, bundle):
    client.cookies.clear()
    assert _register(client).status_code == 201
    # Applicants cannot score self-chosen inputs; they start one application from their data.
    assert client.post("/api/score", json={"reference": None, "features": _features(bundle)}).status_code == 403
    consent = {"consent": {"decision": True, "human_review": True, "research": False}}
    started = client.post("/api/me/application", json=consent)
    assert started.status_code == 201
    me = client.get("/api/auth/me").json()
    assert me["application_id"] == started.json()["applicant_id"]
    assert client.get("/api/me/applicant").json()["applicant_id"] == started.json()["applicant_id"]
    assert client.post("/api/me/application", json=consent).status_code == 409


def test_login_for_applicants_and_staff(client):
    client.cookies.clear()
    r = client.post("/api/auth/login", json={"mobile": "98000 00001", "password": PW})
    assert r.status_code == 200 and r.json()["role"] == "applicant"
    r = client.post("/api/auth/login", json={"employee_id": "rm-1", "password": PW})
    assert r.status_code == 200 and r.json()["role"] == "officer" and r.json()["employee_id"] == "RM-1"
    # An applicant's mobile does not sign in a staff account and vice versa.
    assert client.post("/api/auth/login", json={"employee_id": "+919800000001", "password": PW}).status_code == 401
    assert client.post("/api/auth/login", json={"mobile": "9800000001", "employee_id": "RM-1",
                                                "password": PW}).status_code == 422
    assert client.post("/api/auth/login", json={"password": PW}).status_code == 422


def test_wrong_identifier_and_wrong_password_answer_alike(client):
    client.cookies.clear()
    a = client.post("/api/auth/login", json={"mobile": "9800000001", "password": "Wrong-pass-1"})
    b = client.post("/api/auth/login", json={"mobile": "9111111111", "password": "Wrong-pass-1"})
    assert a.status_code == b.status_code == 401 and a.json() == b.json()


def test_refresh_rotates_and_a_reused_token_revokes_the_family(client):
    client.cookies.clear()
    first = client.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW})
    old_refresh = first.cookies.get(security.REFRESH_COOKIE)
    r = client.post("/api/auth/refresh")
    assert r.status_code == 200 and r.json()["employee_id"] == "RM-1"
    new_refresh = r.cookies.get(security.REFRESH_COOKIE)
    assert new_refresh and new_refresh != old_refresh
    # The old token, presented again (stolen copy), revokes every token in the family.
    client.cookies.clear()
    client.cookies.set(security.REFRESH_COOKIE, old_refresh, path="/api/auth")
    assert client.post("/api/auth/refresh").status_code == 401
    client.cookies.clear()
    client.cookies.set(security.REFRESH_COOKIE, new_refresh, path="/api/auth")
    assert client.post("/api/auth/refresh").status_code == 401
    assert _events(client, "refresh_reuse")


def test_an_expired_refresh_token_is_401(client):
    from datetime import datetime, timedelta, timezone
    from src.db.models import RefreshToken
    client.cookies.clear()
    client.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW})
    db = client.session_factory()
    for t in db.query(RefreshToken):
        t.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    db.commit()
    db.close()
    r = client.post("/api/auth/refresh")
    assert r.status_code == 401 and "expired" in r.json()["detail"]


def test_logout_clears_cookies_and_revokes_the_refresh_token(client):
    client.cookies.clear()
    login = client.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW})
    refresh = login.cookies.get(security.REFRESH_COOKIE)
    assert client.get("/api/applicants").status_code == 200
    out = client.post("/api/auth/logout")
    assert out.status_code == 204
    assert any(c.startswith("cs_access=") and "Max-Age=0" in c for c in out.headers.get_list("set-cookie"))
    assert client.get("/api/applicants").status_code == 401
    client.cookies.set(security.REFRESH_COOKIE, refresh, path="/api/auth")
    assert client.post("/api/auth/refresh").status_code == 401            # revoked, not just forgotten
    assert _events(client, "logout")[-1].user_public_id == client.users["officer"].public_id


# --- brute force --------------------------------------------------------------------------------
def test_repeated_wrong_passwords_throttle_that_device_only(client):
    from fastapi.testclient import TestClient
    attacker = TestClient(client.app, client=("203.0.113.66", 5000))
    for _ in range(config.LOGIN_MAX_FAILURES):
        assert attacker.post("/api/auth/login", json={"employee_id": "RM-1", "password": "Wrong-pass-1"}).status_code == 401
    # One more wrong password starts the backoff for THIS device ...
    assert attacker.post("/api/auth/login", json={"employee_id": "RM-1", "password": "Wrong-pass-1"}).status_code == 401
    throttled = attacker.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW})
    assert throttled.status_code == 429 and int(throttled.headers["Retry-After"]) >= 1
    assert "this device" in throttled.json()["detail"]
    # ... while the staff member signs in from their own device: the account is never locked.
    client.cookies.clear()
    assert client.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW}).status_code == 200
    kinds = [e.kind for e in _events(client)]
    assert kinds.count("login_failed") == config.LOGIN_MAX_FAILURES + 1 and "locked" in kinds
    # No personal data in the append-only log: failed sign-ins carry a keyed hash only.
    for e in _events(client, "login_failed"):
        assert e.user_public_id is None and len(e.subject_hash) == 64 and "RM-1" not in json.dumps(e.detail or {})
    # Another account is unaffected.
    assert client.post("/api/auth/login", json={"employee_id": "RS-1", "password": PW}).status_code == 200


def test_a_successful_sign_in_resets_the_failure_count(client):
    client.cookies.clear()
    for _ in range(config.LOGIN_MAX_FAILURES - 1):
        client.post("/api/auth/login", json={"mobile": "9800000001", "password": "Wrong-pass-1"})
    assert client.post("/api/auth/login", json={"mobile": "9800000001", "password": PW}).status_code == 200
    assert client.post("/api/auth/login", json={"mobile": "9800000001", "password": "Wrong-pass-1"}).status_code == 401
    assert client.post("/api/auth/login", json={"mobile": "9800000001", "password": PW}).status_code == 200


def test_sign_in_attempts_are_rate_limited_per_client(client):
    client.cookies.clear()
    codes = [client.post("/api/auth/login", json={"mobile": f"91111111{i:02d}", "password": "Wrong-pass-1"}).status_code
             for i in range(config.LOGIN_RATE_PER_MIN + 1)]
    assert codes[:-1] == [401] * config.LOGIN_RATE_PER_MIN and codes[-1] == 429


def test_unknown_accounts_cost_the_same_password_work(monkeypatch):
    calls = []
    real = security._ph

    def spy():
        ph = real()
        calls.append(ph)
        return ph
    monkeypatch.setattr(security, "_ph", spy)
    assert security.verify_password(None, "anything") is False
    assert calls                                    # verified against a dummy hash, not skipped


# --- demo sign-in, staff accounts ---------------------------------------------------------------
def test_demo_login_needs_seeded_users_and_can_be_switched_off(client, monkeypatch):
    from src.demo_seed import ensure_demo_users
    monkeypatch.setenv("DEMO_MODE", "1")
    monkeypatch.setenv("READ_ONLY", "0")
    client.cookies.clear()
    assert client.post("/api/auth/demo-login", json={"persona": "rohan"}).status_code == 404   # not seeded
    db = client.session_factory()
    ensure_demo_users(db)
    db.close()
    for persona, role in (("asha", "applicant"), ("rohan", "officer"), ("meera", "researcher")):
        r = client.post("/api/auth/demo-login", json={"persona": persona})
        assert r.status_code == 200 and r.json()["role"] == role
    assert client.post("/api/auth/demo-login", json={"persona": "admin"}).status_code == 422
    monkeypatch.setattr(config, "demo_login_enabled", lambda: False)
    assert client.post("/api/auth/demo-login", json={"persona": "rohan"}).status_code == 404


def test_staff_invites_are_single_use(client):
    from datetime import datetime, timedelta, timezone
    db = client.session_factory()
    db.add(StaffInvite(code_hash=security.sha256_hex("invite-code-123"), role="researcher",
                       org_id=client.users["officer"].org_id,
                       expires_at=datetime.now(timezone.utc) + timedelta(days=1)))
    db.commit()
    db.close()
    client.cookies.clear()
    body = {"code": "invite-code-123", "employee_id": "rs-77", "display_name": "New Researcher", "password": "Secret-123"}
    r = client.post("/api/auth/staff/redeem", json=body)
    assert r.status_code == 201 and r.json()["role"] == "researcher" and r.json()["employee_id"] == "RS-77"
    assert client.post("/api/auth/staff/redeem", json={**body, "employee_id": "RS-78"}).status_code == 404
    assert client.post("/api/auth/staff/redeem", json={**body, "code": "never-issued-1"}).status_code == 404
    assert _events(client, "invite_redeemed")


def test_create_staff_script_makes_an_officer(tmp_path):
    import os
    url = f"sqlite:///{tmp_path / 'staff.db'}"
    env = {**os.environ, "DATABASE_URL": url, "STAFF_PASSWORD": "Staff-pass-9", "ARGON2_TIME_COST": "1",
           "ARGON2_MEMORY_KIB": "1024", "ARGON2_PARALLELISM": "1"}
    run = lambda *a: subprocess.run([sys.executable, "scripts/create_staff.py", *a], cwd=ROOT, env=env,
                                    capture_output=True, text=True, timeout=120)
    made = run("create", "--role", "officer", "--employee-id", "rm-500", "--name", "Priya Shah")
    assert made.returncode == 0, made.stderr
    assert "created officer RM-500" in made.stdout and "Staff-pass-9" not in made.stdout
    assert run("create", "--role", "officer", "--employee-id", "RM-500", "--name", "Again").returncode == 1
    inv = run("invite", "--role", "researcher")
    assert inv.returncode == 0 and len(inv.stdout.strip().splitlines()[-1]) >= 20
    assert run("create", "--role", "applicant", "--employee-id", "X", "--name", "Y").returncode == 2


# --- configuration and the ledger ----------------------------------------------------------------
def test_production_refuses_to_start_without_a_strong_secret(monkeypatch):
    monkeypatch.setenv("DEMO_MODE", "0")
    monkeypatch.setattr(config, "APP_ENV", "production")
    monkeypatch.setattr(config, "COOKIE_SECURE", True)
    for key in ("", "too-short"):
        monkeypatch.setattr(config, "SECRET_KEY", key)
        with pytest.raises(security.ConfigurationError):
            security.check_production_config()
    monkeypatch.setattr(config, "SECRET_KEY", "k" * 48)
    security.check_production_config()
    monkeypatch.setattr(config, "COOKIE_SECURE", False)
    with pytest.raises(security.ConfigurationError):
        security.check_production_config()


def test_auth_events_are_hash_chained_in_the_ledger(client):
    client.cookies.clear()
    client.post("/api/auth/login", json={"employee_id": "RM-1", "password": "Wrong-pass-1"})
    client.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW})
    report = client.get("/api/ledger/verify").json()
    assert report["ok"] and report["tables"]["auth_events"]["rows"] == 2
    events = _events(client)
    assert events[1].prev_hash == events[0].row_hash
    db = client.session_factory()
    path = db.get_bind().url.database
    db.close()
    import sqlite3
    con = sqlite3.connect(path)
    con.execute("UPDATE auth_events SET kind = 'login' WHERE id = (SELECT MIN(id) FROM auth_events)")
    con.commit()
    con.close()
    report = client.get("/api/ledger/verify").json()
    assert not report["ok"] and report["first_broken"]["table"] == "auth_events"


def test_consent_and_override_are_ledger_events_with_the_signed_in_actor(client, bundle):
    aid = client.own_application(_features(bundle))["applicant_id"]
    client.login_as("applicant")
    assert client.post(f"/api/applicants/{aid}/consent",
                       json={"decision": True, "human_review": True, "research": False}).status_code == 201
    client.login_as("officer")
    client.post(f"/api/applicants/{aid}/override", json={"decision": "APPROVE", "reason": "Verified GST filings"})
    consent = client.get("/api/ledger/entries", params={"table": "consent_events"}).json()["entries"]
    assert consent[0]["actor"] == f"applicant:{client.users['applicant'].public_id}"
    audit = client.get("/api/ledger/entries", params={"table": "audit_events", "kind": "override"}).json()["entries"]
    assert audit[0]["actor"] == "RM-1"


def test_the_audit_viewer_lists_auth_events_without_personal_data(client):
    client.cookies.clear()
    client.post("/api/auth/login", json={"mobile": "9800000001", "password": "Wrong-pass-1"})
    client.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW})
    body = client.get("/api/ledger/entries", params={"table": "auth_events"}).json()
    assert body["rows"] == 2 and [e["kind"] for e in body["entries"]] == ["login", "login_failed"]
    assert body["entries"][0]["actor"] == client.users["officer"].public_id
    assert body["entries"][1]["actor"].startswith("subject:") and "9800000001" not in json.dumps(body)
    only = client.get("/api/ledger/entries", params={"table": "auth_events", "kind": "login_failed"}).json()
    assert only["matched"] == 1


def test_the_public_stream_and_summary_carry_aggregates_only(client, bundle):
    from src.api.routes.public import public_frame
    from src.live import Event
    client.own_application(_features(bundle))
    client.login_as(None)
    assert client.get("/api/public/summary").json()["total_scores"] == 1
    raw = client.get("/api/public/stream", params={"limit": 1}).text
    assert "event: summary" in raw and "by_decision" not in raw
    frame = public_frame(Event(5, "decision", {"applicant_id": "01ARZ3NDEKTSV4RRFFQ69G5FAV", "decision": "REFER",
                                               "probability": 0.75, "reference": "R", "source": "live"}))
    assert frame.data == {"decision": "REFER", "source": "live"}
    assert public_frame(Event(6, "override", {"decision": "APPROVE"})) is None


def test_a_new_applicant_starts_their_own_application_in_the_wizard(client):
    client.cookies.clear()
    assert _register(client).status_code == 201
    assert client.get("/api/me/applicant").status_code == 404                  # nothing yet
    consent = {"decision": True, "human_review": True, "research": False}
    assert client.post("/api/me/application", json={"consent": {**consent, "decision": False}}).status_code == 422
    r = client.post("/api/me/application", json={"consent": consent})
    assert r.status_code == 201
    body = r.json()
    assert len(body["applicant_id"]) == 26 and len(body["history"]) == 1 and len(body["consents"]) == 1
    me = client.get("/api/auth/me").json()
    assert me["application_id"] == body["applicant_id"]
    assert client.post("/api/me/application", json={"consent": consent}).status_code == 409
    assert client.get("/api/me/passport").status_code == 200
    # Officers of the lender see it in their queue; the other lender does not.
    client.login_as("officer")
    assert body["applicant_id"] in [x["applicant_id"] for x in client.get("/api/applicants").json()]
    client.login_as("other_officer")
    assert client.get(f"/api/applicants/{body['applicant_id']}").status_code == 404
    client.login_as("officer")
    assert client.post("/api/me/application", json={"consent": consent}).status_code == 403


def test_the_read_only_public_demo_still_signs_in_but_not_up(client, monkeypatch):
    from src.demo_seed import ensure_demo_users
    db = client.session_factory()
    ensure_demo_users(db)
    db.close()
    monkeypatch.setenv("DEMO_MODE", "1")
    monkeypatch.setenv("READ_ONLY", "1")
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "0")
    client.cookies.clear()
    assert client.post("/api/auth/demo-login", json={"persona": "rohan"}).status_code == 200
    assert client.post("/api/auth/refresh").status_code == 200
    assert client.post("/api/auth/logout").status_code == 204
    assert client.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW}).status_code == 200
    assert client.post("/api/auth/otp", json={"email": "new@example.in"}).status_code == 403  # no sign-ups
    assert client.post("/api/me/application", json={"consent": {"decision": True, "human_review": True,
                                                                "research": False}}).status_code == 403
