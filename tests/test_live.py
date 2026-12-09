"""Slice 9: live decision stream (SSE), event bus, seeded simulator, provenance, schema evolution.

No pytest-asyncio: async code runs through asyncio.run inside sync tests, and every wait has
a timeout. SSE tests use the real TestClient: Starlette 1.x streams the body incrementally
and cancels the app when the response is closed, so a reader thread consumes frames while
the main thread acts, and joins with a timeout. If an expected event never comes, filler
events are published so the reader (and the app task) always end -- a failure cannot hang
the suite.
"""
import asyncio
import json
import re
import shutil
import threading
import time
from types import SimpleNamespace

import pytest
from sqlalchemy import Column, Integer, MetaData, String, Table, create_engine, inspect, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError

from src import config
from src.api.routes import live as live_routes
from src.db.migrate import SchemaMigrationError, add_column_ddl, ensure_schema
from src.db.models import Applicant, ScoreLog
from src.db.session import init_db, make_engine
from src.live import EventBus, bus
from src.passport import HASHED_COLUMNS, verification_code
from src.simulator import SIM_FEATURES, simulated_features, simulator

FRAME_RE = re.compile(r"\Aid: (\d+)\nevent: (decision|override|summary)\ndata: (.+)\Z")
WAIT_S = 60          # generous upper bound for any single wait; normal runs take < 2 s


def _features(bundle, index=0):
    return dict(bundle.samples[index]["features"])


@pytest.fixture(autouse=True)
def _no_sim_leaks(monkeypatch):
    monkeypatch.delenv("LIVE_SIM", raising=False)
    yield
    # `client` (torn down first) stops the simulator in the app lifespan.
    assert not simulator.running, "a test left the simulator running"
    assert bus.subscriber_count == 0, "a test left an SSE subscriber attached"


# --- event bus --------------------------------------------------------------------------
def test_bus_delivers_to_two_subscribers_with_increasing_ids():
    async def main():
        b = EventBus()
        s1, s2 = b.subscribe(), b.subscribe()
        b.publish("decision", {"score_id": 1})
        b.publish("summary", {"total_scores": 1})
        got1 = [await s1.get(timeout=2), await s1.get(timeout=2)]
        got2 = [await s2.get(timeout=2), await s2.get(timeout=2)]
        assert got1 == got2
        assert [e.event for e in got1] == ["decision", "summary"]
        assert got1[0].data == {"score_id": 1}
        assert got1[0].id < got1[1].id
    asyncio.run(main())


def test_bus_publish_from_worker_thread_reaches_asyncio_subscriber():
    async def main():
        b = EventBus()
        sub = b.subscribe()
        worker = threading.Thread(target=b.publish, args=("decision", {"from": "thread"}))
        worker.start()
        event = await sub.get(timeout=5)
        await asyncio.to_thread(worker.join, 5)
        assert event.event == "decision" and event.data == {"from": "thread"}
        assert not worker.is_alive()
    asyncio.run(main())


def test_bus_overflow_drops_the_oldest():
    async def main():
        b = EventBus()
        assert b.maxsize == 100
        sub = b.subscribe()
        ids = [b.publish("summary", {"n": i}).id for i in range(105)]
        await asyncio.sleep(0.05)                    # let the scheduled deliveries run
        assert sub.queue.qsize() == 100 and sub.dropped == 5
        first = await sub.get(timeout=1)
        assert first.id == ids[5] and first.data == {"n": 5}
    asyncio.run(main())


def test_bus_unsubscribe_stops_delivery():
    async def main():
        b = EventBus()
        sub = b.subscribe()
        b.unsubscribe(sub)
        assert b.subscriber_count == 0
        b.publish("decision", {})
        with pytest.raises(TimeoutError):
            await sub.get(timeout=0.1)
    asyncio.run(main())


def test_bus_ignores_subscribers_whose_loop_closed():
    b = EventBus()

    async def subscribe_and_leave():
        b.subscribe()
    asyncio.run(subscribe_and_leave())               # loop is closed afterwards
    assert b.subscriber_count == 1
    b.publish("decision", {})                        # must not raise
    assert b.subscriber_count == 0


# --- SSE --------------------------------------------------------------------------------
def _parse(raw: str):
    frames = []
    for block in raw.split("\n\n"):
        if not block:
            continue
        if block.startswith(":"):
            frames.append(("comment", block))
            continue
        if block.startswith("retry:"):                 # reconnect hint, first line only
            assert re.fullmatch(r"retry: \d+", block.strip()), block
            continue
        m = FRAME_RE.match(block)
        assert m, f"malformed frame: {block!r}"
        data = m.group(3)
        assert data == json.dumps(json.loads(data), separators=(",", ":"), ensure_ascii=False)
        frames.append((m.group(2), int(m.group(1)), json.loads(data)))
    return frames


class StreamReader(threading.Thread):
    """Reads an SSE response in the background until `n` frames (comments included)."""

    def __init__(self, client, url, n):
        super().__init__(daemon=True)
        self.client, self.url, self.n = client, url, n
        self.first = threading.Event()
        self.frames, self.headers, self.status, self.error = [], None, None, None

    def run(self):
        try:
            buf = ""
            with self.client.stream("GET", self.url) as r:
                self.status, self.headers = r.status_code, r.headers
                for chunk in r.iter_text():
                    buf += chunk
                    while "\n\n" in buf:
                        block, buf = buf.split("\n\n", 1)
                        self.frames.extend(_parse(block + "\n\n"))
                        self.first.set()
                    if len(self.frames) >= self.n:
                        break
        except Exception as exc:                     # surfaced by finish()
            self.error = exc
        finally:
            self.first.set()

    def finish(self):
        self.join(WAIT_S)
        if self.is_alive():                          # unblock: limit= makes the stream end
            for _ in range(self.n + 1):
                bus.publish("summary", {"filler": True})
            self.join(10)
            pytest.fail(f"stream reader timed out; got {self.frames}")
        if self.error:
            raise self.error
        return self.frames


def test_stream_sends_one_well_formed_summary_on_connect(client):
    with client.stream("GET", "/api/stream/decisions?limit=1") as r:
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("text/event-stream")
        # Signed in, so no-store (src/api/security_headers.py) overrides the route's no-cache;
        # proxies are kept from buffering the stream by X-Accel-Buffering.
        assert r.headers["cache-control"] == "no-store"
        assert r.headers["x-accel-buffering"] == "no"
        raw = r.read().decode()
    assert raw.endswith("\n\n")
    frames = _parse(raw)
    assert len(frames) == 1
    name, _id, data = frames[0]
    assert name == "summary"
    assert set(data) == {"at", "total_scores", "live_scores", "simulation_scores",
                         "by_decision", "simulation_running"}
    assert data["total_scores"] == 0 and data["simulation_running"] is False
    assert data["by_decision"] == {"APPROVE": 0, "REFER": 0, "REJECT": 0}


def test_stream_opens_with_a_retry_hint_and_ends_after_its_max_lifetime(client, monkeypatch):
    monkeypatch.setattr(live_routes, "MAX_STREAM_S", 0.3)
    t0 = time.monotonic()
    with client.stream("GET", "/api/stream/decisions") as r:    # no limit
        raw = r.read().decode()
    assert time.monotonic() - t0 < WAIT_S
    assert raw.startswith(f"retry: {live_routes.RETRY_MS}\n\n")
    assert [f[0] for f in _parse(raw)] == ["summary"]


def test_summary_reserved_before_the_query_keeps_ids_increasing(client, monkeypatch):
    """A decision published while the on-connect summary is being computed must still get a
    LARGER id than the summary that precedes it on the wire."""
    real = live_routes._summary_from_db

    def slow_summary(app):
        bus.publish("decision", {"published": "during the summary query"})
        return real(app)
    monkeypatch.setattr(live_routes, "_summary_from_db", slow_summary)
    with client.stream("GET", "/api/stream/decisions?limit=2") as r:
        frames = _parse(r.read().decode())
    assert [f[0] for f in frames] == ["summary", "decision"]
    assert frames[0][1] < frames[1][1]


def test_bus_concurrent_publishers_deliver_in_id_order():
    async def main():
        b = EventBus(maxsize=1000)
        sub = b.subscribe()
        threads = [threading.Thread(target=lambda: [b.publish("decision", {}) for _ in range(50)])
                   for _ in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            await asyncio.to_thread(t.join, 10)
        ids = [(await sub.get(timeout=5)).id for _ in range(300)]
        b.unsubscribe(sub)
        return ids
    ids = asyncio.run(main())
    assert ids == sorted(ids) and len(set(ids)) == 300


def test_stream_limit_is_validated(client):
    assert client.get("/api/stream/decisions?limit=0").status_code == 422
    assert client.get("/api/stream/decisions?limit=1001").status_code == 422


def test_posted_decision_reaches_an_open_stream(client, bundle):
    reader = StreamReader(client, "/api/stream/decisions?limit=3", 3)
    reader.start()
    assert reader.first.wait(WAIT_S), "no initial summary"      # subscribed before it is sent
    scored = client.post("/api/score", json={"reference": "live-1",
                                             "features": _features(bundle)}).json()
    frames = reader.finish()

    assert [f[0] for f in frames] == ["summary", "decision", "summary"]
    assert frames[0][1] < frames[1][1] < frames[2][1]
    decision = frames[1][2]
    assert decision == {
        "score_id": scored["score_id"], "applicant_id": scored["applicant_id"],
        "reference": "live-1", "decision": scored["decision"],
        "probability": pytest.approx(scored["probability"]),
        "model_version": scored["model_version"], "scored_at": decision["scored_at"],
        "source": "live"}
    assert decision["scored_at"].endswith("+00:00")
    after = frames[2][2]
    assert after["total_scores"] == 1 and after["live_scores"] == 1
    assert after["simulation_scores"] == 0
    assert after["by_decision"][scored["decision"]] == 1 and sum(after["by_decision"].values()) == 1


def test_override_publishes_an_override_event(client, bundle):
    scored = client.post("/api/score", json={"features": _features(bundle)}).json()
    reader = StreamReader(client, "/api/stream/decisions?limit=3", 3)
    reader.start()
    assert reader.first.wait(WAIT_S)
    ev = client.post(f"/api/applicants/{scored['applicant_id']}/override",
                     json={"decision": "REFER", "reason": "Needs payslip verification.",
                           "actor": "officer-7"}).json()
    frames = reader.finish()

    assert [f[0] for f in frames] == ["summary", "override", "summary"]
    assert frames[1][2] == {"event_id": ev["id"], "applicant_id": scored["applicant_id"],
                            "decision": "REFER", "previous_decision": scored["decision"],
                            "actor": "RM-1", "created_at": frames[1][2]["created_at"]}  # signed-in officer, not "actor"
    # an override does not change the model's latest-score counts
    assert frames[2][2]["by_decision"][scored["decision"]] == 1


def test_stream_sends_keepalive_comments(client, monkeypatch):
    monkeypatch.setattr(live_routes, "PING_INTERVAL_S", 0.05)
    reader = StreamReader(client, "/api/stream/decisions", 2)   # no limit: closed by the reader
    reader.start()
    frames = reader.finish()
    assert frames[0][0] == "summary"
    assert frames[1] == ("comment", ": ping")


def test_publishing_failure_never_breaks_a_request(client, bundle, monkeypatch):
    import src.live as live_mod

    def boom(*_a, **_k):
        raise RuntimeError("bus down")

    async def subscribe_and_hold():
        return live_mod.bus.subscribe()             # make publish_safely actually publish
    sub = asyncio.run(subscribe_and_hold())
    try:
        monkeypatch.setattr(live_mod.bus, "publish", boom)
        r = client.post("/api/score", json={"features": _features(bundle)})
        assert r.status_code == 200
    finally:
        live_mod.bus.unsubscribe(sub)


# --- provenance -------------------------------------------------------------------------
def test_live_rows_carry_source_live_everywhere(client, bundle):
    scored = client.post("/api/score", json={"features": _features(bundle)}).json()
    assert scored["source"] == "live"
    row = client.get("/api/applicants").json()[0]
    assert row["source"] == "live" and row["latest"]["source"] == "live"
    detail = client.get(f"/api/applicants/{scored['applicant_id']}").json()
    assert detail["history"][0]["source"] == "live"
    client.post(f"/api/applicants/{scored['applicant_id']}/override",
                json={"decision": "APPROVE", "reason": "Verified manually."})
    feed = client.get("/api/audit").json()
    assert {e["source"] for e in feed if e["kind"] == "decision"} == {"live"}
    assert {e["source"] for e in feed if e["kind"] == "override"} == {None}
    db = client.session_factory()
    assert db.query(Applicant).one().source == "live"
    assert db.query(ScoreLog).one().source == "live"
    db.close()


def test_persist_score_rejects_unknown_source_and_db_rejects_bad_values(client, bundle):
    from src.api.service import persist_score
    with pytest.raises(ValueError):
        persist_score(None, None, {}, source="replay")
    db = client.session_factory()
    db.add(Applicant(source="replay", **_features(bundle)))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback(); db.close()


def test_passport_code_ignores_source(client, bundle):
    assert "source" not in HASHED_COLUMNS
    scored = client.post("/api/score", json={"features": _features(bundle)}).json()
    code = client.get(f"/api/applicants/{scored['applicant_id']}/passport").json()["verification_code"]
    db = client.session_factory()
    row = db.get(ScoreLog, scored["score_id"])
    assert row.source == "live"
    # the same row as it would have been before provenance existed (no source attribute)
    legacy = SimpleNamespace(**{c: getattr(row, c) for c in HASHED_COLUMNS})
    db.close()
    assert verification_code(legacy) == code


# --- simulator --------------------------------------------------------------------------
def _wait_until_stopped(client):
    deadline = time.monotonic() + WAIT_S
    while time.monotonic() < deadline:
        status = client.get("/api/sim/status").json()
        if not status["running"]:
            return status
        time.sleep(0.05)
    client.post("/api/sim/stop")
    pytest.fail("simulator did not finish in time")


def test_simulator_disabled_without_live_sim(client):
    for path in ("/api/sim/start", "/api/sim/stop"):
        r = client.post(path, json={} if path.endswith("start") else None)
        assert r.status_code == 403
        assert r.json()["detail"] == "Simulator disabled; set LIVE_SIM=1"
    status = client.get("/api/sim/status")
    assert status.status_code == 200
    assert status.json()["enabled"] is False and status.json()["running"] is False


def _default_db_sim_rows():
    """SIM-* applicants in the DEFAULT database (creditsetu.db / DATABASE_URL).

    CI has no default database yet (tests point get_db at a temp engine), so a missing table
    means the simulator certainly did not write there: treat it as zero rows."""
    from sqlalchemy.exc import OperationalError

    from src.db.session import engine
    try:
        with engine.connect() as conn:
            return conn.execute(text("SELECT COUNT(*) FROM applicants "
                                     "WHERE reference LIKE 'SIM-%'")).scalar()
    except OperationalError:
        return 0


def test_simulator_start_status_stop_writes_exactly_max_events(client, monkeypatch):
    monkeypatch.setenv("LIVE_SIM", "1")
    default_before = _default_db_sim_rows()
    r = client.post("/api/sim/start", json={"interval_s": 0.05, "seed": 7, "max_events": 3})
    assert r.status_code == 200, r.text
    started = r.json()
    assert started["enabled"] is True and started["seed"] == 7 and started["max_events"] == 3
    assert started["interval_s"] == 0.05 and started["started_at"]
    status = _wait_until_stopped(client)
    assert status["emitted"] == 3 and status["running"] is False

    db = client.session_factory()
    applicants = db.query(Applicant).order_by(Applicant.id).all()
    logs = db.query(ScoreLog).order_by(ScoreLog.id).all()
    assert [a.reference for a in applicants] == ["SIM-7-1", "SIM-7-2", "SIM-7-3"]
    assert {a.source for a in applicants} == {"simulation"}
    assert len(logs) == 3 and {l.source for l in logs} == {"simulation"}
    assert [l.applicant_id for l in logs] == [a.id for a in applicants]
    # determinism: the rows are exactly the first 3 of the seeded sequence
    expected = simulated_features(7, 3)
    assert [{f: getattr(a, f) for f in SIM_FEATURES} for a in applicants] == expected
    db.close()

    stopped = client.post("/api/sim/stop")
    assert stopped.status_code == 200 and stopped.json()["running"] is False
    assert _default_db_sim_rows() == default_before        # the temp DB override was used
    body = client.get("/api/applicants").json()
    assert {a["source"] for a in body} == {"simulation"}


def test_simulated_sequence_is_determined_by_the_seed():
    from src.pipeline import generate
    a = simulated_features(7, 201)
    assert a == simulated_features(7, 201)
    assert a[:3] != simulated_features(8, 3)
    assert set(a[0]) == set(SIM_FEATURES) and "age" in a[0] and len(SIM_FEATURES) == 8
    # row 201 is the first row of batch 1, i.e. generate(seed=seed + 1)
    nxt = generate(seed=8, n=200).iloc[0]
    assert a[200] == {f: float(nxt[f]) for f in SIM_FEATURES}


def test_simulator_double_start_is_409_and_stop_is_prompt(client, monkeypatch):
    monkeypatch.setenv("LIVE_SIM", "1")
    assert client.post("/api/sim/start", json={"interval_s": 60, "seed": 11}).status_code == 200
    assert client.post("/api/sim/start", json={"interval_s": 1}).status_code == 409
    assert client.get("/api/sim/status").json()["running"] is True
    t0 = time.monotonic()
    r = client.post("/api/sim/stop")
    assert r.status_code == 200 and r.json()["running"] is False
    assert time.monotonic() - t0 < 30                # the 60 s sleep was cancelled
    db = client.session_factory()
    n = db.query(ScoreLog).count()
    refs = [a.reference for a in db.query(Applicant).order_by(Applicant.id)]
    db.close()
    assert n == len(refs) <= 1 and all(r.startswith("SIM-11-") for r in refs)
    assert client.post("/api/sim/stop").status_code == 200       # idempotent


def test_simulator_body_is_validated(client, monkeypatch):
    monkeypatch.setenv("LIVE_SIM", "1")
    assert client.post("/api/sim/start", json={"interval_s": 0.01}).status_code == 422
    assert client.post("/api/sim/start", json={"max_events": 0}).status_code == 422
    # numpy cannot seed with a negative number; it must be rejected up front, not spin forever
    assert client.post("/api/sim/start", json={"seed": -1}).status_code == 422
    assert client.post("/api/sim/start", json={"seed": 2**32}).status_code == 422
    assert client.get("/api/sim/status").json()["running"] is False


def test_simulated_decisions_reach_the_stream(client, monkeypatch):
    monkeypatch.setenv("LIVE_SIM", "1")
    reader = StreamReader(client, "/api/stream/decisions?limit=3", 3)
    reader.start()
    assert reader.first.wait(WAIT_S)
    client.post("/api/sim/start", json={"interval_s": 0.05, "seed": 7, "max_events": 1})
    frames = reader.finish()
    _wait_until_stopped(client)
    assert [f[0] for f in frames] == ["summary", "decision", "summary"]
    assert frames[1][2]["source"] == "simulation" and frames[1][2]["reference"] == "SIM-7-1"
    assert frames[2][2]["simulation_scores"] == 1 and frames[2][2]["simulation_running"] is True


def test_rescore_of_a_simulated_applicant_stays_simulated(client, monkeypatch):
    monkeypatch.setenv("LIVE_SIM", "1")
    client.post("/api/sim/start", json={"interval_s": 0.05, "max_events": 1})
    _wait_until_stopped(client)
    app_id = client.get("/api/applicants").json()[0]["applicant_id"]
    assert client.post(f"/api/applicants/{app_id}/rescore").json()["source"] == "simulation"


# --- research exclusion -----------------------------------------------------------------
def test_simulation_never_changes_research_results_or_claims(client, monkeypatch, tmp_path):
    outputs = tmp_path / "outputs"
    outputs.mkdir()
    real = config.OUTPUTS_DIR / "results.json"
    if real.exists():
        shutil.copy(real, outputs / "results.json")
    else:
        (outputs / "results.json").write_text(json.dumps({"primary": {}, "C": {}, "D": {}}))
    monkeypatch.setattr(config, "OUTPUTS_DIR", outputs)

    def bodies():
        out = []
        for path in ("/api/research/results", "/api/research/claims"):
            r = client.get(path)
            assert r.status_code == 200
            out.append(r.content)
        return out

    before = bodies()
    monkeypatch.setenv("LIVE_SIM", "1")
    assert client.post("/api/sim/start",
                       json={"interval_s": 0.05, "max_events": 3}).status_code == 200
    assert _wait_until_stopped(client)["emitted"] == 3
    assert bodies() == before


def test_portfolio_can_exclude_simulated_rows(client, bundle, monkeypatch):
    for i in range(2):
        client.post("/api/score", json={"reference": f"live-{i}", "features": _features(bundle)})
    # a legacy row (source NULL, written before provenance existed) counts as live
    db = client.session_factory()
    legacy = Applicant(reference="legacy", **_features(bundle))
    db.add(legacy); db.flush()
    db.add(ScoreLog(applicant_id=legacy.id, raw_score=0.5, calibrated_score=0.55, decision="REJECT",
                    approve_threshold=0.7, refer_threshold=0.6, model_version=bundle.version,
                    shap_values=[], shap_units="log-odds", recourse_status="found"))
    db.commit(); db.close()

    monkeypatch.setenv("LIVE_SIM", "1")
    client.post("/api/sim/start", json={"interval_s": 0.05, "max_events": 3})
    _wait_until_stopped(client)

    everything = client.get("/api/portfolio/summary").json()
    assert everything["total_applicants"] == 6 and everything["total_scores"] == 6
    assert everything["simulation_scores"] == 3
    assert sum(b["count"] for b in everything["bands"]) == 6

    live_only = client.get("/api/portfolio/summary?include_simulation=false").json()
    assert live_only["total_applicants"] == 3 and live_only["total_scores"] == 3
    assert live_only["simulation_scores"] == 0
    assert sum(b["count"] for b in live_only["bands"]) == 3
    assert live_only["approval_rate"] is not None
    listed = [a for a in client.get("/api/applicants").json() if a["source"] != "simulation"]
    decisions = [a["latest"]["decision"] for a in listed]
    assert live_only["pending_refers"] == decisions.count("REFER")
    assert live_only["approval_rate"] == pytest.approx(decisions.count("APPROVE") / 3)


# --- schema evolution -------------------------------------------------------------------
LEGACY_DDL = [
    """CREATE TABLE applicants (
        id INTEGER NOT NULL, created_at DATETIME NOT NULL, reference VARCHAR(64),
        recharge_interval_cv FLOAT NOT NULL, transaction_frequency FLOAT NOT NULL,
        transaction_amount_stability FLOAT NOT NULL, inventory_turnover_sim FLOAT NOT NULL,
        digital_engagement_score FLOAT NOT NULL, loan_amount_requested FLOAT NOT NULL,
        business_vintage_months FLOAT NOT NULL, age FLOAT, PRIMARY KEY (id))""",
    """CREATE TABLE score_logs (
        id INTEGER NOT NULL, applicant_id INTEGER NOT NULL, scored_at DATETIME NOT NULL,
        raw_score FLOAT NOT NULL, calibrated_score FLOAT NOT NULL, decision VARCHAR(16) NOT NULL,
        approve_threshold FLOAT NOT NULL, refer_threshold FLOAT NOT NULL,
        model_version VARCHAR(64) NOT NULL, shap_values JSON NOT NULL, shap_units VARCHAR(64) NOT NULL,
        top_k_stability FLOAT, stability_k INTEGER, stability_noise FLOAT,
        recourse_status VARCHAR(16) NOT NULL, recourse_suggestions JSON, recourse_cost FLOAT,
        recourse_new_score FLOAT, recourse_violations JSON, notes TEXT, PRIMARY KEY (id),
        CONSTRAINT ck_decision CHECK (decision IN ('APPROVE', 'REFER', 'REJECT')),
        FOREIGN KEY(applicant_id) REFERENCES applicants (id))""",
]


def test_init_db_adds_missing_nullable_columns_to_a_legacy_database(tmp_path):
    engine = make_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    with engine.begin() as conn:
        for ddl in LEGACY_DDL:
            conn.execute(text(ddl))
        conn.execute(text(
            "INSERT INTO applicants (id, created_at, reference, recharge_interval_cv, "
            "transaction_frequency, transaction_amount_stability, inventory_turnover_sim, "
            "digital_engagement_score, loan_amount_requested, business_vintage_months, age) "
            "VALUES (1, '2026-01-01 00:00:00', 'old-1', 0.4, 20, 0.5, 5, 0.6, 50000, 24, 30)"))
        conn.execute(text(
            "INSERT INTO score_logs (id, applicant_id, scored_at, raw_score, calibrated_score, "
            "decision, approve_threshold, refer_threshold, model_version, shap_values, shap_units, "
            "recourse_status) VALUES (1, 1, '2026-01-01 00:00:00', 0.7, 0.72, 'REFER', 0.75, 0.7, "
            "'cs-v2-old', '[]', 'log-odds', 'found')"))
    assert "source" not in {c["name"] for c in inspect(engine).get_columns("score_logs")}

    init_db(engine)

    insp = inspect(engine)
    for table in ("applicants", "score_logs"):
        assert "source" in {c["name"] for c in insp.get_columns(table)}
    assert "audit_events" in insp.get_table_names()           # missing table created
    from sqlalchemy.orm import Session
    with Session(engine) as db:
        a = db.get(Applicant, 1)
        assert a.reference == "old-1" and a.source is None
        assert db.get(ScoreLog, 1).source is None
    assert ensure_schema(engine) == []                        # idempotent
    engine.dispose()


def test_ensure_schema_refuses_a_missing_not_null_column(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'strict.db'}")
    old = MetaData()
    Table("things", old, Column("id", Integer, primary_key=True))
    old.create_all(engine)
    new = MetaData()
    Table("things", new, Column("id", Integer, primary_key=True),
          Column("required", String(8), nullable=False))
    with pytest.raises(SchemaMigrationError, match="things.required"):
        ensure_schema(engine, new)
    engine.dispose()


def test_add_column_ddl_compiles_for_postgresql_too():
    table = ScoreLog.__table__
    assert (add_column_ddl(table, table.c.source, postgresql.dialect())
            == "ALTER TABLE score_logs ADD COLUMN source VARCHAR(16)")
    assert add_column_ddl(table, table.c.scored_at, postgresql.dialect()).endswith(
        "TIMESTAMP WITH TIME ZONE")


# --- OpenAPI ----------------------------------------------------------------------------
def test_openapi_documents_stream_and_simulator():
    from src.api.main import app
    spec = app.openapi()
    paths = spec["paths"]
    for path, method in (("/api/stream/decisions", "get"), ("/api/sim/start", "post"),
                         ("/api/sim/stop", "post"), ("/api/sim/status", "get")):
        op = paths[path][method]
        assert op["description"] and op["summary"] and op["tags"] == ["live"], path
    stream = paths["/api/stream/decisions"]["get"]
    content = stream["responses"]["200"]["content"]["text/event-stream"]
    assert content["schema"] == {"$ref": "#/components/schemas/LiveStreamFrame"}
    for name in ("decision", "override", "summary", ": ping"):
        assert name in stream["description"]
    for model in ("DecisionEvent", "OverrideEvent", "SummaryEvent", "SimStart", "SimStatus"):
        assert model in spec["components"]["schemas"]
    params = {p["name"] for p in paths["/api/portfolio/summary"]["get"]["parameters"]}
    assert "include_simulation" in params


# --- simulator lifecycle races (regressions) -------------------------------------------------
def _slow_simulator(monkeypatch, tick_s=0.3, rows=None):
    """A fresh Simulator whose tick just sleeps in a worker thread (no DB, no model)."""
    from src import simulator as sim_mod
    monkeypatch.setenv("LIVE_SIM", "1")
    if rows is not None:
        monkeypatch.setattr(sim_mod, "simulated_rows", rows)
    monkeypatch.setattr(sim_mod.Simulator, "_tick",
                        staticmethod(lambda service, dep, rows_, seed, k: (next(rows_), time.sleep(tick_s))))
    monkeypatch.setattr(sim_mod.Simulator, "_final_summary", staticmethod(lambda dep: None))
    return sim_mod.Simulator()


def test_start_during_a_pending_stop_is_refused_and_counts_stay_per_run(monkeypatch):
    from src.simulator import SimulatorBusy
    sim = _slow_simulator(monkeypatch, rows=lambda seed: iter(lambda: {}, None))

    async def main():
        sim.start(service=None, db_dependency=None, interval_s=0.05, seed=1)
        await asyncio.sleep(0.05)                        # first tick is now in its thread
        stopping = asyncio.create_task(sim.stop())
        await asyncio.sleep(0.05)                        # stop() is waiting on that tick
        assert sim.running, "the old task must stay registered until it has finished"
        with pytest.raises(SimulatorBusy):
            sim.start(service=None, db_dependency=None, interval_s=0.05, seed=2)
        assert await asyncio.wait_for(stopping, 10) is True
        assert not sim.running and sim.emitted == 1     # the in-flight tick was counted once
        # a fresh run starts from zero and the old task can no longer touch its counter
        sim.start(service=None, db_dependency=None, interval_s=0.05, seed=2, max_events=2)
        for _ in range(200):
            if not sim.running:
                break
            await asyncio.sleep(0.05)
        assert not sim.running and sim.emitted == 2
    asyncio.run(main())


def test_a_dead_row_source_ends_the_run_instead_of_spinning(monkeypatch):
    def broken_rows(seed):
        raise ValueError("expected non-negative integer")
        yield                                            # pragma: no cover - makes it a generator
    sim = _slow_simulator(monkeypatch, tick_s=0, rows=broken_rows)

    async def main():
        sim.start(service=None, db_dependency=None, interval_s=0.05, seed=1)
        for _ in range(100):
            if not sim.running:
                break
            await asyncio.sleep(0.05)
        assert not sim.running and sim.emitted == 0
    asyncio.run(main())


def test_ensure_schema_creates_indexes_and_adds_foreign_keys(tmp_path):
    from sqlalchemy import ForeignKey
    url = f"sqlite:///{tmp_path / 'idx.db'}"
    engine = create_engine(url)
    old = MetaData()
    Table("parent", old, Column("id", Integer, primary_key=True))
    Table("child", old, Column("id", Integer, primary_key=True))
    old.create_all(engine)

    indexed = MetaData()
    Table("parent", indexed, Column("id", Integer, primary_key=True))
    Table("child", indexed, Column("id", Integer, primary_key=True),
          Column("tag", String(16), nullable=True, index=True))
    assert ensure_schema(engine, indexed) == ["child.tag"]
    assert any(ix["column_names"] == ["tag"] for ix in inspect(engine).get_indexes("child"))

    fk = MetaData()
    Table("parent", fk, Column("id", Integer, primary_key=True))
    Table("child", fk, Column("id", Integer, primary_key=True),
          Column("tag", String(16), nullable=True, index=True),
          Column("parent_id", Integer, ForeignKey("parent.id"), nullable=True))
    # A nullable column with one FOREIGN KEY is added with its REFERENCES clause.
    assert ensure_schema(engine, fk) == ["child.parent_id"]
    fks = inspect(engine).get_foreign_keys("child")
    assert [(f["constrained_columns"], f["referred_table"]) for f in fks] == [(["parent_id"], "parent")]
    engine.dispose()
