"""B9: unsafe /api requests from a foreign origin are refused (CSRF defence in depth)."""
import pytest

NOTE = {"reason": "origin guard check", "action": "note"}


def _an_application(client, bundle):
    client.login_as("officer")
    return client.post("/api/score", json={"reference": "ORIGIN", "features": dict(bundle.samples[0]["features"])}).json()["applicant_id"]


@pytest.mark.parametrize("origin", ["https://evil.example", "http://testserver.evil.example", "null", "file://x"])
def test_cross_origin_unsafe_request_is_refused_even_with_a_session(client, bundle, origin):
    aid = _an_application(client, bundle)
    r = client.post(f"/api/applicants/{aid}/note", json=NOTE, headers={"Origin": origin})
    assert r.status_code == 403 and r.json()["detail"] == "Request origin is not allowed"
    # and nothing was written
    audit = client.get(f"/api/applicants/{aid}").json()["audit"]
    assert not any(e.get("reason") == NOTE["reason"] for e in audit)


def test_same_origin_and_allow_listed_origins_pass(client, bundle):
    aid = _an_application(client, bundle)
    assert client.post(f"/api/applicants/{aid}/note", json=NOTE, headers={"Origin": "http://testserver"}).status_code == 201
    assert client.post(f"/api/applicants/{aid}/note", json=NOTE, headers={"Origin": "http://localhost:5173"}).status_code == 201


def test_public_origin_behind_a_proxy_passes(client, bundle, monkeypatch):
    monkeypatch.setenv("CREDITSETU_PUBLIC_ORIGIN", "https://demo.creditsetu.example")
    aid = _an_application(client, bundle)
    r = client.post(f"/api/applicants/{aid}/note", json=NOTE, headers={"Origin": "https://demo.creditsetu.example"})
    assert r.status_code == 201


def test_requests_without_origin_and_safe_methods_are_unaffected(client, bundle):
    aid = _an_application(client, bundle)
    assert client.post(f"/api/applicants/{aid}/note", json=NOTE).status_code == 201          # no Origin header
    assert client.get("/api/applicants", headers={"Origin": "https://evil.example"}).status_code == 200


def test_sign_in_from_a_foreign_origin_is_refused(client):
    client.cookies.clear()
    r = client.post("/api/auth/login", json={"employee_id": "RM-1", "password": "x" * 12},
                    headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
