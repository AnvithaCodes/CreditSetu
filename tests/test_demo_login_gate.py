"""B7: passwordless "Try demo" sign-in exists only with DEMO_MODE=1."""
import re
from pathlib import Path

import pytest

from src import config, security

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture()
def seeded(client):
    from src.demo_seed import ensure_demo_users
    db = client.session_factory()
    ensure_demo_users(db)
    db.close()
    client.cookies.clear()
    return client


@pytest.mark.parametrize("env", [
    {},                                           # development default: off
    {"DEMO_LOGIN": "1"},                          # the old opt-in no longer switches it on
    {"APP_ENV": "development", "DEMO_LOGIN": "1"},
])
def test_demo_sign_in_is_404_without_demo_mode(seeded, monkeypatch, env):
    monkeypatch.delenv("DEMO_MODE", raising=False)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    assert seeded.post("/api/auth/demo-login", json={"persona": "rohan"}).status_code == 404
    assert seeded.post("/api/auth/demo-staff", json={"employee_id": "AD-100"}).status_code == 404
    assert seeded.get("/api/auth/me").status_code == 401


def test_demo_sign_in_works_in_demo_mode_and_demo_login_0_turns_it_off(seeded, monkeypatch):
    monkeypatch.setenv("DEMO_MODE", "1")
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "0")
    assert seeded.post("/api/auth/demo-login", json={"persona": "rohan"}).status_code == 200
    seeded.cookies.clear()
    monkeypatch.setenv("DEMO_LOGIN", "0")
    assert seeded.post("/api/auth/demo-login", json={"persona": "rohan"}).status_code == 404


def _production(monkeypatch):
    monkeypatch.setattr(config, "APP_ENV", "production")
    monkeypatch.setattr(config, "SECRET_KEY", "x" * 48)
    monkeypatch.setattr(config, "COOKIE_SECURE", True)


def test_production_refuses_to_start_with_demo_login(monkeypatch):
    _production(monkeypatch)
    monkeypatch.setenv("DEMO_MODE", "1")
    with pytest.raises(security.ConfigurationError, match="demo sign-in"):
        security.check_production_config()


def test_production_starts_without_demo_mode(monkeypatch):
    _production(monkeypatch)
    monkeypatch.delenv("DEMO_MODE", raising=False)
    security.check_production_config()          # no exception


def test_compose_defaults_to_production():
    text = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    m = re.search(r"^\s+APP_ENV:\s*\$\{COMPOSE_APP_ENV:-(\w+)\}", text, re.M)
    assert m and m.group(1) == "production", "docker-compose.yml must default APP_ENV to production"
