"""Token mode for the Android app: POST /api/auth/token issues a short-lived access JWT and a
single-use refresh token; every route accepts the access token as a cookie (web) OR as
`Authorization: Bearer` (app). Same IDOR rules either way; staff stay on the web; the app's
origin (https://localhost) passes CORS and the CSRF origin guard."""
from datetime import datetime, timedelta, timezone

import pytest

from src import config, security
from src.db.models import AuthEvent, RefreshToken

PW = "Passw0rd-test"
APP_ORIGIN = "https://localhost"


def _features(bundle):
    return dict(bundle.samples[0]["features"])


def _bearer(token):
    return {"Authorization": f"Bearer {token}"}


def _grant(client, **body):
    client.cookies.clear()
    return client.post("/api/auth/token", json=body)


def _password_grant(client, mobile="9800000001"):
    r = _grant(client, grant_type="password", mobile=mobile, password=PW)
    assert r.status_code == 200, r.text
    return r.json()


# --- the grant ----------------------------------------------------------------------------------
def test_password_grant_returns_tokens_not_cookies(client):
    r = _grant(client, grant_type="password", mobile="98000 00001", password=PW)
    assert r.status_code == 200
    body = r.json()
    assert body["token_type"] == "bearer"
    assert body["expires_in"] == config.ACCESS_TOKEN_TTL_S <= 15 * 60
    assert body["refresh_expires_in"] == config.REFRESH_TOKEN_TTL_S
    assert body["user"]["role"] == "applicant" and body["user"]["display_name"] == "Asha Test"
    assert security.decode_jwt(body["access_token"], "access")["sub"] == body["user"]["id"]
    assert not r.cookies.get(security.ACCESS_COOKIE) and not r.cookies.get(security.REFRESH_COOKIE)
    assert "no-store" in r.headers["cache-control"]
    # Only a hash of the refresh token is stored.
    db = client.session_factory()
    try:
        hashes = {t.token_hash for t in db.query(RefreshToken)}
    finally:
        db.close()
    assert security.sha256_hex(body["refresh_token"]) in hashes and body["refresh_token"] not in hashes


def test_wrong_password_is_401_and_recorded(client):
    r = _grant(client, grant_type="password", mobile="9800000001", password="Wrong-pass-1")
    assert r.status_code == 401
    db = client.session_factory()
    try:
        assert db.query(AuthEvent).filter(AuthEvent.kind == "login_failed").count() == 1
    finally:
        db.close()


@pytest.mark.parametrize("body", [
    {"grant_type": "password", "mobile": "9800000001"},                               # no password
    {"grant_type": "password", "password": PW},                                       # no identifier
    {"grant_type": "refresh_token"},                                                  # no token
    {"grant_type": "refresh_token", "refresh_token": "x", "password": PW},            # mixed
    {"grant_type": "password", "employee_id": "RM-1", "password": PW},                # staff field
    {"grant_type": "client_credentials"},
])
def test_malformed_grants_are_422(client, body):
    assert _grant(client, **body).status_code == 422


def test_staff_cannot_use_token_mode(client, monkeypatch):
    # A staff refresh token (from a web sign-in) is refused and its family revoked.
    client.cookies.clear()
    web = client.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW})
    staff_refresh = web.cookies.get(security.REFRESH_COOKIE)
    r = _grant(client, grant_type="refresh_token", refresh_token=staff_refresh)
    assert r.status_code == 403 and "web" in r.json()["detail"]
    client.cookies.set(security.REFRESH_COOKIE, staff_refresh, path="/api/auth")
    assert client.post("/api/auth/refresh").status_code == 401
    # The staff demo personas are refused too (demo mode on).
    from src.demo_seed import ensure_demo_users
    db = client.session_factory()
    ensure_demo_users(db)
    db.close()
    monkeypatch.setenv("DEMO_MODE", "1")
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "0")
    assert _grant(client, grant_type="demo", persona="rohan").status_code == 403
    assert _grant(client, grant_type="demo", persona="meera").status_code == 403
    asha = _grant(client, grant_type="demo", persona="asha")
    assert asha.status_code == 200 and asha.json()["user"]["demo"] == "asha"


def test_demo_grant_is_404_without_demo_mode(client):
    assert _grant(client, grant_type="demo", persona="asha").status_code == 404


# --- cookie OR bearer ---------------------------------------------------------------------------
def test_bearer_and_cookie_both_authenticate(client):
    tokens = _password_grant(client)
    client.cookies.clear()
    assert client.get("/api/auth/me").status_code == 401
    me = client.get("/api/auth/me", headers=_bearer(tokens["access_token"]))
    assert me.status_code == 200 and me.json()["id"] == tokens["user"]["id"]
    # Cookie session (web) still works on its own.
    client.login_as("applicant2")
    assert client.get("/api/auth/me").json()["display_name"] == "Bina Test"


def test_bearer_wins_over_a_cookie(client):
    tokens = _password_grant(client)
    client.login_as("applicant2")                    # cookie for B, bearer for A
    me = client.get("/api/auth/me", headers=_bearer(tokens["access_token"]))
    assert me.json()["display_name"] == "Asha Test"


@pytest.mark.parametrize("header", ["Bearer", "Bearer ", "Basic abc", "bearer not-a-jwt", "Token x.y.z"])
def test_bad_authorization_headers_are_401(client, header):
    client.cookies.clear()
    r = client.get("/api/auth/me", headers={"Authorization": header})
    assert r.status_code == 401
    assert "Bearer" in r.headers["www-authenticate"]


def test_a_refresh_token_is_not_an_access_token(client):
    tokens = _password_grant(client)
    client.cookies.clear()
    assert client.get("/api/auth/me", headers=_bearer(tokens["refresh_token"])).status_code == 401


def test_an_expired_bearer_token_is_401(client, monkeypatch):
    tokens = _password_grant(client)
    client.cookies.clear()
    import time
    real = time.time
    monkeypatch.setattr(time, "time", lambda: real() + config.ACCESS_TOKEN_TTL_S + 5)
    assert client.get("/api/auth/me", headers=_bearer(tokens["access_token"])).status_code == 401


# --- rotation, reuse, revoke ----------------------------------------------------------------------
def test_refresh_grant_rotates_and_reuse_revokes_the_family(client):
    first = _password_grant(client)
    second = _grant(client, grant_type="refresh_token", refresh_token=first["refresh_token"])
    assert second.status_code == 200
    second = second.json()
    assert second["refresh_token"] != first["refresh_token"]
    assert second["user"]["id"] == first["user"]["id"]
    # The first token presented again: stolen copy -> the whole family is revoked.
    assert _grant(client, grant_type="refresh_token", refresh_token=first["refresh_token"]).status_code == 401
    assert _grant(client, grant_type="refresh_token", refresh_token=second["refresh_token"]).status_code == 401
    db = client.session_factory()
    try:
        assert db.query(AuthEvent).filter(AuthEvent.kind == "refresh_reuse").count() >= 1
    finally:
        db.close()


def test_an_expired_refresh_token_grant_is_401(client):
    tokens = _password_grant(client)
    db = client.session_factory()
    for t in db.query(RefreshToken):
        t.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    db.commit()
    db.close()
    assert _grant(client, grant_type="refresh_token", refresh_token=tokens["refresh_token"]).status_code == 401


def test_unknown_refresh_token_is_401(client):
    assert _grant(client, grant_type="refresh_token", refresh_token="never-issued").status_code == 401


def test_revoke_ends_the_session_and_never_reveals_tokens(client):
    tokens = _password_grant(client)
    assert client.post("/api/auth/token/revoke", json={"refresh_token": tokens["refresh_token"]}).status_code == 204
    assert _grant(client, grant_type="refresh_token", refresh_token=tokens["refresh_token"]).status_code == 401
    # Unknown tokens get the same answer (no probing).
    assert client.post("/api/auth/token/revoke", json={"refresh_token": "never-issued"}).status_code == 204
    db = client.session_factory()
    try:
        assert db.query(AuthEvent).filter(AuthEvent.kind == "logout", AuthEvent.method == "token").count() == 1
    finally:
        db.close()


# --- IDOR over bearer -----------------------------------------------------------------------------
def test_bearer_applicant_a_cannot_reach_applicant_b(client, bundle):
    b = client.own_application(_features(bundle), key="applicant2", reference="B")["applicant_id"]
    a = client.own_application(_features(bundle), key="applicant", reference="A")["applicant_id"]
    tokens = _password_grant(client, mobile="9800000001")           # Asha = applicant A
    client.cookies.clear()
    h = _bearer(tokens["access_token"])
    assert client.get(f"/api/applicants/{a}", headers=h).status_code == 200
    assert client.get(f"/api/applicants/{a}/passport", headers=h).status_code == 200
    for method, url, body in [
        ("GET", f"/api/applicants/{b}", None),
        ("GET", f"/api/applicants/{b}/passport", None),
        ("POST", f"/api/applicants/{b}/consent", {"decision": True, "human_review": True, "research": False}),
        ("POST", f"/api/applicants/{b}/rescore", {"features": _features(bundle)}),
    ]:
        r = client.request(method, url, json=body, headers={**h, "Origin": APP_ORIGIN})
        assert r.status_code == 404, (url, r.status_code)
        assert r.json()["detail"] == "Application not found"


def test_bearer_applicant_cannot_use_staff_routes(client, bundle):
    aid = client.own_application(_features(bundle))["applicant_id"]
    tokens = _password_grant(client)
    client.cookies.clear()
    h = {**_bearer(tokens["access_token"]), "Origin": APP_ORIGIN}
    for method, url, body in [
        ("POST", f"/api/applicants/{aid}/override", {"decision": "APPROVE", "reason": "I approve myself"}),
        ("GET", "/api/applicants", None),
        ("GET", "/api/research/claims", None),
        ("GET", "/api/ledger/verify", None),
    ]:
        assert client.request(method, url, json=body, headers=h).status_code == 403, url


def test_forged_bearer_role_claim_is_not_trusted(client):
    import base64
    import json
    tokens = _password_grant(client)
    head, body, sig = tokens["access_token"].split(".")
    claims = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    claims["role"] = "officer"
    forged_body = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=").decode()
    client.cookies.clear()
    assert client.get("/api/applicants", headers=_bearer(f"{head}.{forged_body}.{sig}")).status_code == 401


# --- the app's origin ----------------------------------------------------------------------------
def test_app_origin_is_allowed_by_default():
    assert APP_ORIGIN in config.CORS_ORIGINS


def test_cors_preflight_from_the_app_allows_bearer(client):
    r = client.options("/api/auth/token", headers={
        "Origin": APP_ORIGIN, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type"})
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == APP_ORIGIN
    assert "authorization" in r.headers["access-control-allow-headers"].lower()
    r = client.options("/api/auth/token", headers={
        "Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
    assert r.headers.get("access-control-allow-origin") != "https://evil.example"


def test_app_origin_passes_the_origin_guard_for_the_grant(client):
    client.cookies.clear()
    r = client.post("/api/auth/token", headers={"Origin": APP_ORIGIN},
                    json={"grant_type": "password", "mobile": "9800000001", "password": PW})
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == APP_ORIGIN
    r = client.post("/api/auth/token", headers={"Origin": "https://evil.example"},
                    json={"grant_type": "password", "mobile": "9800000001", "password": PW})
    assert r.status_code == 403


def test_read_only_demo_still_issues_tokens(client, monkeypatch):
    monkeypatch.setenv("READ_ONLY", "1")
    tokens = _password_grant(client)
    assert client.post("/api/auth/token/revoke", json={"refresh_token": tokens["refresh_token"]}).status_code == 204
