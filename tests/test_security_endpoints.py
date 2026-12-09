"""Cache-Control: no-store on signed-in API responses, the CSP report endpoint, and security.txt."""
import datetime as dt
import json
import logging

import pytest
from fastapi.testclient import TestClient
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route

from src import config
from src.api import security_endpoints as se
from src.api.security_headers import SecurityHeadersMiddleware
from src.security import ACCESS_COOKIE, REFRESH_COOKIE

PW = "Passw0rd-test"


# --- Cache-Control: no-store ---------------------------------------------------------------------
def test_signed_in_api_responses_are_never_stored(client):
    client.login_as("officer")
    for path in ("/api/auth/me", "/api/officer/queue", "/api/health", "/api/no-such-route"):
        r = client.get(path)
        assert r.headers["cache-control"] == "no-store", path


def test_sign_in_and_sign_out_responses_are_never_stored(client):
    client.cookies.clear()
    r = client.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW})
    assert r.status_code == 200 and "set-cookie" in r.headers
    assert r.headers["cache-control"] == "no-store"
    r = client.post("/api/auth/logout")
    assert r.headers["cache-control"] == "no-store"


def test_anonymous_api_responses_default_to_no_store(client):
    client.cookies.clear()
    r = client.get("/api/auth/me")
    assert r.status_code == 401 and r.headers["cache-control"] == "no-store"


def _mini_app():
    """A route that asks for public caching and one that sets a cookie, behind the real middleware."""
    def cached(request):
        return JSONResponse({"ok": True}, headers={"Cache-Control": "public, max-age=600"})

    def sets_cookie(request):
        response = JSONResponse({"ok": True})
        response.set_cookie("theme", "night")
        return response

    app = Starlette(routes=[Route("/api/cached", cached), Route("/api/cookie", sets_cookie),
                            Route("/page", cached)])
    app.add_middleware(SecurityHeadersMiddleware)
    return TestClient(app)


@pytest.mark.parametrize("credentials", [
    {"cookies": {ACCESS_COOKIE: "x"}},
    {"cookies": {REFRESH_COOKIE: "x"}},
    {"headers": {"Authorization": "Bearer x"}},
])
def test_a_route_cannot_opt_a_signed_in_response_into_a_cache(credentials):
    mini = _mini_app()
    for name, value in credentials.get("cookies", {}).items():
        mini.cookies.set(name, value)
    r = mini.get("/api/cached", headers=credentials.get("headers", {}))
    assert r.headers["cache-control"] == "no-store"


def test_anonymous_route_policy_and_non_api_paths_are_left_alone():
    mini = _mini_app()
    mini.cookies.set("theme", "day")                       # not a session cookie
    assert mini.get("/api/cached").headers["cache-control"] == "public, max-age=600"
    assert mini.get("/page").headers["cache-control"] == "public, max-age=600"
    assert mini.get("/api/cookie").headers["cache-control"] == "no-store"   # sets a cookie


# --- CSP reporting -------------------------------------------------------------------------------
def test_csp_reports_through_report_uri_only(client):
    """report-to would make Chrome ignore report-uri, and its Reporting API delivered nothing in a
    local check (src/api/security_headers.py), so the policy names report-uri alone for now."""
    r = client.get("/api/health")
    csp = r.headers["content-security-policy"]
    assert "report-uri /api/csp-report" in csp and "report-to" not in csp
    assert "reporting-endpoints" not in r.headers


def _report(client, payload, content_type="application/csp-report"):
    body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
    client.cookies.clear()
    return client.post("/api/csp-report", content=body, headers={"Content-Type": content_type})


def _logged(caplog):
    return [json.loads(r.getMessage().split(" ", 2)[2]) for r in caplog.records
            if r.name == "creditsetu.csp" and r.getMessage().startswith("CSP violation ")]


def test_report_uri_format_is_logged_without_queries_samples_or_referrer(client, caplog):
    caplog.set_level(logging.INFO, logger="creditsetu.csp")
    r = _report(client, {"csp-report": {
        "document-uri": "https://demo.example/reset?code=123456#top",
        "referrer": "https://mail.example/inbox/private",
        "violated-directive": "script-src-elem", "effective-directive": "script-src-elem",
        "original-policy": "default-src 'self'; ...", "disposition": "enforce",
        "blocked-uri": "https://evil.example/x.js?token=abc", "line-number": 12, "column-number": 4,
        "source-file": "https://demo.example/assets/index.js?v=1", "script-sample": "alert(document.cookie)"}})
    assert r.status_code == 204
    assert _logged(caplog) == [{
        "directive": "script-src-elem", "blocked": "https://evil.example/x.js",
        "document": "https://demo.example/reset", "source": "https://demo.example/assets/index.js",
        "line": 12, "column": 4, "disposition": "enforce"}]
    text = caplog.text
    assert "123456" not in text and "token" not in text and "mail.example" not in text and "alert(" not in text


def test_reporting_api_batches_are_logged_one_line_per_violation(client, caplog):
    caplog.set_level(logging.INFO, logger="creditsetu.csp")
    batch = [
        {"type": "csp-violation", "url": "https://demo.example/officer", "age": 3, "user_agent": "UA",
         "body": {"documentURL": "https://demo.example/officer?id=7", "effectiveDirective": "img-src",
                  "blockedURL": "data:image/png;base64,AAAA", "disposition": "report", "sample": "x"}},
        {"type": "csp-violation", "body": {"documentURL": "https://demo.example/", "effectiveDirective": "script-src-elem",
                                           "blockedURL": "inline", "lineNumber": 1, "disposition": "enforce"}},
        {"type": "deprecation", "body": {"id": "x"}},                    # not a CSP report: skipped
    ]
    r = _report(client, batch, "application/reports+json")
    assert r.status_code == 204
    assert _logged(caplog) == [
        {"directive": "img-src", "blocked": "data", "document": "https://demo.example/officer", "disposition": "report"},
        {"directive": "script-src-elem", "blocked": "inline", "document": "https://demo.example/", "line": 1,
         "disposition": "enforce"},
    ]


def test_a_forged_newline_cannot_start_a_new_log_line(client, caplog):
    caplog.set_level(logging.INFO, logger="creditsetu.csp")
    _report(client, {"csp-report": {"violated-directive": "script-src\nCRITICAL fake entry"}})
    (record,) = [r for r in caplog.records if r.name == "creditsetu.csp"]
    assert "\n" not in record.getMessage()


@pytest.mark.parametrize("body", [b"not json", b"\xff\xfe", b"[]", b'{"csp-report": "x"}', b"{}"])
def test_anything_else_is_answered_alike_and_logged_as_ignored(client, caplog, body):
    caplog.set_level(logging.INFO, logger="creditsetu.csp")
    assert _report(client, body).status_code == 204
    assert _logged(caplog) == [] and "CSP report ignored" in caplog.text


def test_oversized_reports_are_refused_and_batches_are_capped(client, caplog):
    big = {"csp-report": {"violated-directive": "img-src", "blocked-uri": "x" * (se.MAX_REPORT_BYTES + 10)}}
    assert _report(client, big).status_code == 413
    caplog.set_level(logging.INFO, logger="creditsetu.csp")
    many = [{"type": "csp-violation", "body": {"effectiveDirective": "img-src"}}] * (se.MAX_REPORTS + 5)
    assert _report(client, many, "application/reports+json").status_code == 204
    assert len(_logged(caplog)) == se.MAX_REPORTS


def test_reports_are_accepted_on_the_read_only_demo_from_our_own_pages(client, monkeypatch):
    monkeypatch.setenv("READ_ONLY", "1")
    client.cookies.clear()
    r = client.post("/api/csp-report", content=b'{"csp-report":{"violated-directive":"img-src"}}',
                    headers={"Content-Type": "application/csp-report", "Origin": "http://testserver"})
    assert r.status_code == 204


# --- security.txt --------------------------------------------------------------------------------
def test_security_txt_is_not_served_without_a_contact(client, monkeypatch):
    monkeypatch.delenv("SECURITY_CONTACT", raising=False)
    r = client.get("/.well-known/security.txt")
    assert r.status_code == 404 and "SECURITY_CONTACT" in r.text


def test_security_txt_fields(client, monkeypatch):
    monkeypatch.setenv("SECURITY_CONTACT", "security@example.org, https://example.org/report")
    monkeypatch.setenv("CREDITSETU_PUBLIC_ORIGIN", "https://demo.example/")
    r = client.get("/.well-known/security.txt")
    assert r.status_code == 200 and r.headers["content-type"] == "text/plain; charset=utf-8"
    assert r.text.splitlines() == [
        "Contact: mailto:security@example.org",
        "Contact: https://example.org/report",
        f"Expires: {config.SECURITY_TXT_EXPIRES}",
        "Canonical: https://demo.example/.well-known/security.txt",
        f"Policy: {se.POLICY_URL}",
        "Preferred-Languages: en",
    ]


def test_security_txt_skips_contacts_that_are_not_https_or_mailto(client, monkeypatch):
    monkeypatch.setenv("SECURITY_CONTACT", "http://insecure.example/report, ftp://x, https://ok.example/r")
    monkeypatch.setenv("CREDITSETU_PUBLIC_ORIGIN", "http://localhost:8000")   # not https: no Canonical
    lines = client.get("/.well-known/security.txt").text.splitlines()
    assert [l for l in lines if l.startswith("Contact:")] == ["Contact: https://ok.example/r"]
    assert not any(l.startswith("Canonical:") for l in lines)
    monkeypatch.setenv("SECURITY_CONTACT", "http://insecure.example/report")
    assert client.get("/.well-known/security.txt").status_code == 404


def test_legacy_path_redirects_to_well_known(client):
    r = client.get("/security.txt", follow_redirects=False)
    assert r.status_code == 301 and r.headers["location"] == "/.well-known/security.txt"


def test_security_txt_expiry_is_current_and_under_a_year_ahead():
    """RFC 9116: Expires is required and should be less than a year ahead. When this fails, review
    security.txt (contact, policy) and move config.SECURITY_TXT_EXPIRES forward."""
    expires = dt.datetime.fromisoformat(config.SECURITY_TXT_EXPIRES.replace("Z", "+00:00"))
    now = dt.datetime.now(dt.timezone.utc)
    assert expires > now, "security.txt has expired: renew config.SECURITY_TXT_EXPIRES"
    assert expires - now <= dt.timedelta(days=366)
