"""B14: sign-in backoff is keyed on (client, identifier) with a progressive delay."""
from fastapi.testclient import TestClient

from src import config
from src.security import LoginBackoff

PW = "Passw0rd-test"          # the fixture accounts' password (tests/test_auth.py)


def test_progressive_delay_with_a_cap():
    b = LoginBackoff()
    delays = [b.fail("1.2.3.4", "RM-1", free=3, base_s=2, max_s=30, now=0.0) for _ in range(9)]
    assert delays == [0, 0, 0, 2, 4, 8, 16, 30, 30]
    assert b.wait("1.2.3.4", "RM-1", now=0.0) == 30


def test_other_clients_and_identifiers_are_independent_and_success_clears():
    b = LoginBackoff()
    for _ in range(6):
        b.fail("1.2.3.4", "RM-1", free=3, base_s=2, max_s=30, now=0.0)
    assert b.wait("1.2.3.4", "RM-1", now=0.0) > 0
    assert b.wait("5.6.7.8", "RM-1", now=0.0) == 0             # the real user's device
    assert b.wait("1.2.3.4", "RS-1", now=0.0) == 0             # another account from the same device
    b.succeed("1.2.3.4", "RM-1")
    assert b.wait("1.2.3.4", "RM-1", now=0.0) == 0


def test_a_long_quiet_period_forgives_old_failures():
    b = LoginBackoff()
    for _ in range(5):
        b.fail("1.2.3.4", "RM-1", free=3, base_s=2, max_s=30, now=0.0)
    assert b.fail("1.2.3.4", "RM-1", free=3, base_s=2, max_s=30, now=100.0) == 0


def test_spoofed_forwarded_for_does_not_escape_the_backoff(client):
    attacker = TestClient(client.app, client=("203.0.113.70", 5000))
    for i in range(config.LOGIN_MAX_FAILURES + 1):
        attacker.post("/api/auth/login", json={"employee_id": "RM-1", "password": "Wrong-pass-1"},
                      headers={"X-Forwarded-For": f"10.0.0.{i}"})
    r = attacker.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW},
                      headers={"X-Forwarded-For": "10.9.9.9"})
    assert r.status_code == 429


def test_the_wait_is_enforced_even_for_the_right_password_and_then_lifts(client, monkeypatch):
    # A controlled clock: a real sleep made this test depend on machine load.
    from src import security
    clock = {"now": 1000.0}
    monkeypatch.setattr(security.time, "monotonic", lambda: clock["now"])
    attacker = TestClient(client.app, client=("203.0.113.71", 5000))
    for _ in range(config.LOGIN_MAX_FAILURES + 1):
        attacker.post("/api/auth/login", json={"employee_id": "RM-1", "password": "Wrong-pass-1"})
    assert attacker.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW}).status_code == 429
    clock["now"] += config.LOGIN_BACKOFF_BASE_S + 0.5        # the first delay has passed
    assert attacker.post("/api/auth/login", json={"employee_id": "RM-1", "password": PW}).status_code == 200
