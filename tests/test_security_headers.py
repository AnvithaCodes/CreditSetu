"""B8: the security header set on API responses, the dashboard and error responses."""
import pytest

from src import config
from src.api import security_headers as sh

BASE_HEADERS = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
}


@pytest.mark.parametrize("path", ["/api/health", "/api/auth/me", "/api/no-such-route"])
def test_header_set_on_api_responses(client, path):
    client.cookies.clear()
    r = client.get(path)
    for name, value in BASE_HEADERS.items():
        assert r.headers.get(name) == value, (path, name)
    assert "microphone=(self)" in r.headers["permissions-policy"]
    assert "camera=()" in r.headers["permissions-policy"]
    csp = r.headers["content-security-policy"]
    for directive in ("default-src 'self'", "frame-ancestors 'none'", "object-src 'none'",
                      "base-uri 'self'", "report-uri /api/csp-report"):
        assert directive in csp
    assert "'unsafe-eval'" not in csp
    assert "strict-transport-security" not in r.headers, "HSTS must not be sent over plain http"


def test_hsts_only_over_https(client):
    from fastapi.testclient import TestClient
    from src.api.main import app
    with TestClient(app, base_url="https://testserver") as https:
        r = https.get("/api/health")
    assert r.headers["strict-transport-security"].startswith("max-age=31536000")


def test_report_only_mode_and_off(client, monkeypatch):
    monkeypatch.setenv("CSP_MODE", "report-only")
    r = client.get("/api/health")
    assert "content-security-policy" not in r.headers
    assert "default-src 'self'" in r.headers["content-security-policy-report-only"]
    monkeypatch.setenv("CSP_MODE", "off")
    r = client.get("/api/health")
    assert not any(h.startswith("content-security-policy") for h in r.headers)
    assert r.headers["x-frame-options"] == "DENY"


def test_swagger_docs_keep_working_without_csp(client):
    r = client.get("/docs")
    assert r.status_code == 200 and "content-security-policy" not in r.headers
    assert r.headers["x-content-type-options"] == "nosniff"


def test_inline_bootstrap_script_is_allowed_by_hash(tmp_path, monkeypatch):
    (tmp_path / "index.html").write_text(
        "<html><script>window.x=1</script><script type=module src=/a.js></script></html>", encoding="utf-8")
    monkeypatch.setattr(config, "FRONTEND_DIST", tmp_path)
    sh.inline_script_hashes.cache_clear()
    try:
        hashes = sh.inline_script_hashes()
        assert len(hashes) == 1 and hashes[0].startswith("'sha256-")
        assert hashes[0] in sh.content_security_policy()
    finally:
        sh.inline_script_hashes.cache_clear()


def test_csp_reports_are_accepted_without_a_session(client):
    client.cookies.clear()
    r = client.post("/api/csp-report", content=b'{"csp-report":{"violated-directive":"script-src"}}',
                    headers={"Content-Type": "application/csp-report"})
    assert r.status_code == 204
