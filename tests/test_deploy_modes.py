"""Deployment modes: APP_ENV=demo (the hosted demo or sandbox), production's hidden API docs, the
release reported by /api/health, and the Render blueprint that ties them together."""
from pathlib import Path

import pytest
import yaml

from src import config, security

ROOT = Path(__file__).resolve().parents[1]


def _env(monkeypatch, env, key="k" * 48, secure=True):
    monkeypatch.setattr(config, "APP_ENV", env)
    monkeypatch.setattr(config, "SECRET_KEY", key)
    monkeypatch.setattr(config, "COOKIE_SECURE", secure)


# --- APP_ENV=demo ------------------------------------------------------------------------------
def test_demo_env_allows_the_demo_sign_in_production_refuses(monkeypatch):
    monkeypatch.setenv("DEMO_MODE", "1")
    _env(monkeypatch, "demo")
    security.check_production_config()                     # starts
    _env(monkeypatch, "production")
    with pytest.raises(security.ConfigurationError, match="APP_ENV=demo"):
        security.check_production_config()


@pytest.mark.parametrize("key, secure, message", [
    ("", True, "SECRET_KEY"), ("short", True, "SECRET_KEY"), ("k" * 48, False, "COOKIE_SECURE=0"),
])
def test_demo_env_still_needs_a_strong_key_and_secure_cookies(monkeypatch, key, secure, message):
    monkeypatch.setenv("DEMO_MODE", "1")
    _env(monkeypatch, "demo", key, secure)
    with pytest.raises(security.ConfigurationError, match=message):
        security.check_production_config()


# --- API docs ----------------------------------------------------------------------------------
DOCS = ("/docs", "/redoc", "/openapi.json")


def test_api_docs_are_served_outside_production(client, monkeypatch):
    for env in ("development", "demo"):
        monkeypatch.setenv("APP_ENV", env)
        for path in DOCS:
            assert client.get(path).status_code == 200, (env, path)
    assert "/api/health" in client.get("/openapi.json").json()["paths"]


def test_production_hides_the_api_docs_but_keeps_headers_and_origin_checks(client, monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    for path in DOCS:
        r = client.get(path)
        assert r.status_code == 404 and r.json() == {"detail": "Not Found"}, path
        assert r.headers["x-frame-options"] == "DENY" and "default-src 'self'" in r.headers["content-security-policy"]
    r = client.post("/api/auth/logout", headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    assert client.get("/api/health").status_code == 200


def test_api_docs_override(client, monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("API_DOCS", "1")
    assert client.get("/docs").status_code == 200
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("API_DOCS", "0")
    assert client.get("/openapi.json").status_code == 404


# --- /api/health release ---------------------------------------------------------------------------
def test_health_reports_the_environment_and_the_deployed_commit(client, monkeypatch):
    monkeypatch.setenv("APP_ENV", "demo")
    monkeypatch.delenv("GIT_COMMIT", raising=False)
    monkeypatch.delenv("RENDER_GIT_COMMIT", raising=False)
    assert client.get("/api/health").json()["release"] == {"env": "demo", "commit": None}
    monkeypatch.setenv("GIT_COMMIT", "a" * 40)
    assert client.get("/api/health").json()["release"]["commit"] == "a" * 40
    monkeypatch.setenv("RENDER_GIT_COMMIT", "b" * 40)            # Render's own variable wins
    assert client.get("/api/health").json()["release"]["commit"] == "b" * 40


# --- render.yaml ---------------------------------------------------------------------------------
def test_render_blueprint_runs_the_hardened_read_only_demo():
    service = yaml.safe_load((ROOT / "render.yaml").read_text(encoding="utf-8"))["services"][0]
    env = {e["key"]: e for e in service["envVars"]}
    assert service["healthCheckPath"] == "/api/health"
    assert env["APP_ENV"]["value"] == "demo"
    assert env["SECRET_KEY"].get("generateValue") is True and "value" not in env["SECRET_KEY"]
    assert env["DEMO_MODE"]["value"] == "1" and "READ_ONLY" not in env        # read-only by default
    for key, entry in env.items():                                           # no committed secrets
        if key in {"SMTP_PASSWORD", "SMTP_USER", "SECURITY_CONTACT"}:
            assert entry.get("sync") is False and "value" not in entry, key


def test_workflows_named_in_the_blueprint_exist():
    text = (ROOT / "render.yaml").read_text(encoding="utf-8")
    assert ".github/workflows/keep-alive.yml" in text
    keep_alive = yaml.safe_load((ROOT / ".github/workflows/keep-alive.yml").read_text(encoding="utf-8"))
    assert keep_alive[True]["schedule"] == [{"cron": "*/10 * * * *"}]        # YAML 1.1 reads "on" as True
    smoke = (ROOT / ".github/workflows/deploy-smoke.yml").read_text(encoding="utf-8")
    assert "scripts/smoke_check.py" in smoke and "--expect-commit" in smoke


def test_the_container_checks_its_settings_before_seeding():
    # deploy/configcheck.py runs first in start.sh and prints one line, not a long traceback.
    import os
    import subprocess
    import sys
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    start = (root / "deploy" / "start.sh").read_text(encoding="utf-8")
    assert start.index("deploy/configcheck.py") < start.index("seed_demo.py")
    base = {k: v for k, v in os.environ.items()
            if k not in {"APP_ENV", "SECRET_KEY", "COOKIE_SECURE", "DEMO_MODE"}}

    def run(**env):
        return subprocess.run([sys.executable, "deploy/configcheck.py"], cwd=root, env={**base, **env},
                              capture_output=True, text=True, timeout=60)

    short = run(APP_ENV="demo", SECRET_KEY="short")
    assert short.returncode == 1
    assert "configcheck: FAIL: APP_ENV=demo needs SECRET_KEY of at least 32 characters" in short.stderr
    assert "Traceback" not in short.stderr
    assert run(APP_ENV="demo", SECRET_KEY="k" * 40).returncode == 0
    insecure = run(APP_ENV="demo", SECRET_KEY="k" * 40, COOKIE_SECURE="0")
    assert insecure.returncode == 1 and "COOKIE_SECURE=0" in insecure.stderr
