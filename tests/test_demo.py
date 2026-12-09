"""Slice 20: the reproducible demo seed, POST /api/demo/reset, the read-only public mode and
the rate limiter."""
import functools

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from src import config, demo_seed
from src.api.routes import demo as demo_routes
from src.api.service import ScoringService
from src.db.models import Applicant, ConsentEvent, ScoreLog
from src.db.session import init_db
from src.ledger import verify_ledger


def _fresh_db():
    engine = create_engine("sqlite://")
    init_db(engine)
    return sessionmaker(bind=engine)()


def test_seed_is_reproducible_row_for_row(bundle):
    svc = ScoringService(bundle)
    heads = []
    for _ in range(2):
        db = _fresh_db()
        out = demo_seed.seed(db, svc, check=False)
        assert out["seeded"] and out["applicants"] == 12
        ledger = verify_ledger(db.connection())
        assert ledger["ok"]
        heads.append({k: v["head"] for k, v in ledger["tables"].items()})
        assert db.query(Applicant).count() == 12 and db.query(ScoreLog).count() == 12
        assert db.query(ConsentEvent).count() == 1                      # Asha's consent
        refs = {a.reference for a in db.query(Applicant)}
        assert {"DEMO-DASH", "DEMO-APPROVE", "DEMO-DECLINE"} <= refs
        db.close()
    assert heads[0] == heads[1]                                          # same hashes, both runs


def test_seed_is_idempotent_and_reset_rebuilds(bundle):
    svc = ScoringService(bundle)
    db = _fresh_db()
    demo_seed.seed(db, svc, check=False)
    assert demo_seed.seed(db, svc, check=False)["seeded"] is False       # already there
    head = verify_ledger(db.connection())["tables"]["score_logs"]["head"]
    out = demo_seed.seed(db, svc, reset=True, check=False)
    assert out["seeded"] and db.query(Applicant).count() == 12
    assert verify_ledger(db.connection())["tables"]["score_logs"]["head"] == head


@pytest.mark.skipif(not config.MODEL_PATH.exists(), reason="needs the served model bundle")
def test_the_served_model_tells_the_demo_story():
    from src.api.service import get_service
    svc = get_service()
    db = _fresh_db()
    out = demo_seed.seed(db, svc)                                        # check=True: anchors hold
    assert out["decisions"]["DEMO-DASH"] == "REFER"
    assert out["decisions"]["DEMO-APPROVE"] == "APPROVE"
    assert out["decisions"]["DEMO-DECLINE"] == "REJECT"


def test_reset_exists_only_in_demo_mode(client, monkeypatch):
    monkeypatch.delenv("DEMO_MODE", raising=False)
    assert client.post("/api/demo/reset").status_code == 404
    monkeypatch.setenv("DEMO_MODE", "1")
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "0")
    monkeypatch.setattr(demo_routes, "seed", functools.partial(demo_seed.seed, check=False))
    monkeypatch.setitem(demo_routes._last_reset, "at", 0.0)
    r = client.post("/api/demo/reset")
    assert r.status_code == 200 and r.json()["applicants"] == 12
    assert client.post("/api/demo/reset").status_code == 429           # cooldown
    assert len(client.get("/api/applicants?limit=50").json()) == 12
    assert client.get("/api/ledger/verify").json()["ok"]


def test_read_only_blocks_writes_but_not_reads_or_what_if(client, bundle, monkeypatch):
    features = dict(bundle.samples[0]["features"])
    monkeypatch.setenv("DEMO_MODE", "1")
    monkeypatch.setenv("READ_ONLY", "1")
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "0")
    r = client.post("/api/score", json={"features": features})
    assert r.status_code == 403 and "read-only" in r.json()["detail"]
    assert client.post("/api/sim/start").status_code == 403
    assert client.post("/api/whatif", json=features).status_code == 200
    assert client.get("/api/applicants").status_code == 200
    health = client.get("/api/health").json()
    assert health["demo"] == {"mode": True, "read_only": True, "rate_limit_per_min": 0}
    monkeypatch.setenv("READ_ONLY", "0")                                  # a writable demo
    assert client.post("/api/score", json={"features": features}).status_code == 200


def test_rate_limit_answers_429_with_retry_after(client, monkeypatch):
    from fastapi.testclient import TestClient
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "3")
    one = TestClient(client.app, client=("203.0.113.9", 4000))
    codes = [one.get("/api/health").status_code for _ in range(5)]
    assert codes[:3] == [200, 200, 200] and codes[3] == 429
    r = one.get("/api/health")
    assert r.status_code == 429 and int(r.headers["Retry-After"]) >= 1
    # A client-supplied X-Forwarded-For does not buy a fresh bucket.
    assert one.get("/api/health", headers={"X-Forwarded-For": "198.51.100.7"}).status_code == 429
    # Another client (peer address) has its own bucket.
    assert TestClient(client.app, client=("198.51.100.7", 4000)).get("/api/health").status_code == 200


def test_outside_demo_mode_nothing_changes(client, monkeypatch):
    for name in ("DEMO_MODE", "READ_ONLY", "RATE_LIMIT_PER_MIN"):
        monkeypatch.delenv(name, raising=False)
    assert client.get("/api/health").json()["demo"] == {"mode": False, "read_only": False, "rate_limit_per_min": 0}
