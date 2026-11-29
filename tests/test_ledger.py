"""Slice 10: tamper-evident ledger -- hash chains over score_logs and audit_events."""
import json
import os
import sqlite3
import subprocess
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

from src.api.service import persist_score
from src.db.models import Applicant, AuditEvent, ScoreLog
from src.db.session import init_db
from src.ledger import GENESIS, backfill_ledger, row_hash, verify_ledger
from src.passport import HASHED_COLUMNS, canonical_row

ROOT = Path(__file__).resolve().parents[1]


def _features(bundle, index=0):
    return dict(bundle.samples[index]["features"])


def _db_path(client) -> str:
    db = client.session_factory()
    try:
        return db.get_bind().url.database
    finally:
        db.close()


def _raw(client, sql, params=()):
    """Edit the SQLite file DIRECTLY -- no ORM, no append-only guard, no listener."""
    con = sqlite3.connect(_db_path(client))
    try:
        con.execute(sql, params)
        con.commit()
    finally:
        con.close()


def _seed(client, bundle, n=3, override=True):
    ids = [client.post("/api/score", json={"reference": f"L-{i}", "features": _features(bundle)}).json()
           for i in range(n)]
    if override:
        client.post(f"/api/applicants/{ids[0]['applicant_id']}/override",
                    json={"decision": "REFER", "reason": "Manual income check needed."})
    return ids


def _verify(client):
    r = client.get("/api/ledger/verify")
    assert r.status_code == 200
    return r.json()


def test_new_rows_are_chained_and_verify(client, bundle):
    scored = _seed(client, bundle)
    body = _verify(client)
    assert body["ok"] is True and body["first_broken"] is None
    assert body["tables"]["score_logs"]["rows"] == 3
    assert body["tables"]["audit_events"]["rows"] == 1

    db = client.session_factory()
    logs = db.query(ScoreLog).order_by(ScoreLog.id).all()
    assert logs[0].prev_hash == GENESIS
    assert [l.prev_hash for l in logs[1:]] == [l.row_hash for l in logs[:-1]]
    assert body["tables"]["score_logs"]["head"] == logs[-1].row_hash
    assert len({l.row_hash for l in logs}) == 3 and all(len(l.row_hash) == 64 for l in logs)
    # The API exposes each row's hashes, and they are the stored ones.
    assert scored[1]["row_hash"] == logs[1].row_hash and scored[1]["prev_hash"] == logs[0].row_hash
    ev = db.query(AuditEvent).one()
    assert ev.prev_hash == GENESIS and ev.actor == "RM-1"        # the signed-in officer, hashed
    detail = client.get(f"/api/applicants/{scored[0]['applicant_id']}").json()
    assert detail["audit"][0]["row_hash"] == ev.row_hash
    db.close()


def test_editing_a_sqlite_row_directly_fails_verification(client, bundle):
    _seed(client, bundle)
    assert _verify(client)["ok"] is True
    _raw(client, "UPDATE score_logs SET calibrated_score = 0.99 WHERE id = 2")
    body = _verify(client)
    assert body["ok"] is False
    assert body["first_broken"] == {"table": "score_logs", "index": 1, "id": 2,
                                    "reason": body["first_broken"]["reason"]}
    assert "edited" in body["first_broken"]["reason"]
    assert body["tables"]["score_logs"]["rows"] == 1          # only the row before the break


ALLOWED = {"source": ["live", "simulation"], "kind": ["note", "override"],
           "decision": ["APPROVE", "REFER", "REJECT"],
           "recourse_status": ["not_applicable", "found", "infeasible"]}


def _tampered(value, column=None):
    """A different value of the same storage class (respecting CHECK constraints)."""
    if column in ALLOWED:
        return next(v for v in ALLOWED[column] if v != value)
    if column == "calibrated_score":                  # ck_score_range: stays within [0, 1]
        return 0.5 if value != 0.5 else 0.25
    if value is None:
        return "tampered"
    if isinstance(value, (int, float)):
        return value + 1
    if isinstance(value, str) and value[:1] in "[{":
        return value.replace("}", ', "x": 1}', 1) if value.startswith("{") else "[]" if value != "[]" else "[1]"
    return value + "x"


@pytest.mark.parametrize("table_name", ["score_logs", "audit_events", "consent_events"])
def test_every_hashed_column_is_covered(client, bundle, table_name):
    """Edit each hashed column of a middle row directly in SQLite, one at a time: verify must
    break at exactly that row, and restoring the original raw value must heal it."""
    from src.ledger import hashed_columns
    _seed(client, bundle, n=3)
    db = client.session_factory()
    db.add(AuditEvent(applicant_id=1, kind="note", reason="second event", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6, detail={"a": 1}))
    db.add(AuditEvent(applicant_id=1, kind="note", reason="third event", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6))
    db.commit()
    db.close()
    db = client.session_factory()
    first = db.get(Applicant, 1)
    first.user_id = client.users["applicant"].id           # consent is the owner's own act
    public_id = first.public_id
    db.commit()
    db.close()
    client.login_as("applicant")
    for research in (True, False, True):
        r = client.post(f"/api/applicants/{public_id}/consent",
                        json={"decision": True, "human_review": False, "research": research})
        assert r.status_code == 201, r.text
    client.login_as("officer")
    from src.db.models import ConsentEvent
    table = {"score_logs": ScoreLog, "audit_events": AuditEvent,
             "consent_events": ConsentEvent}[table_name].__table__
    columns = [c.name for c in hashed_columns(table) if c.name != "prev_hash"]
    assert len(columns) >= 6
    from sqlalchemy import Boolean
    booleans = {c.name for c in table.columns if isinstance(c.type, Boolean)}
    con = sqlite3.connect(_db_path(client))
    try:
        for col in columns:
            original = con.execute(f'SELECT "{col}" FROM {table_name} WHERE id = 2').fetchone()[0]
            changed = (1 - original) if col in booleans else _tampered(original, col)   # 1 -> 2 is still True
            con.execute(f'UPDATE {table_name} SET "{col}" = ? WHERE id = 2', (changed,))
            con.commit()
            broken = _verify(client)["first_broken"]
            assert broken is not None and (broken["table"], broken["id"]) == (table_name, 2), col
            con.execute(f'UPDATE {table_name} SET "{col}" = ? WHERE id = 2', (original,))
            con.commit()
            assert _verify(client)["ok"] is True, col
    finally:
        con.close()


def test_editing_an_audit_event_directly_fails_verification(client, bundle):
    _seed(client, bundle)
    _raw(client, "UPDATE audit_events SET reason = 'Approved, no checks.' WHERE id = 1")
    broken = _verify(client)["first_broken"]
    assert broken["table"] == "audit_events" and broken["index"] == 0 and broken["id"] == 1


def test_deleting_a_row_breaks_the_next_link(client, bundle):
    _seed(client, bundle, override=False)
    _raw(client, "DELETE FROM score_logs WHERE id = 2")
    broken = _verify(client)["first_broken"]
    assert broken["table"] == "score_logs" and broken["index"] == 1 and broken["id"] == 3
    assert "prev_hash" in broken["reason"]


def test_recomputing_the_edited_rows_own_hash_still_breaks_the_chain(client, bundle):
    """An attacker who edits a row AND rewrites its row_hash is caught at the next row."""
    _seed(client, bundle, override=False)
    db = client.session_factory()
    table = ScoreLog.__table__
    row = dict(db.execute(table.select().where(table.c.id == 2)).mappings().one())
    db.close()
    row["calibrated_score"] = 0.99
    _raw(client, "UPDATE score_logs SET calibrated_score = 0.99, row_hash = ? WHERE id = 2",
         (row_hash(table, row),))
    broken = _verify(client)["first_broken"]
    assert broken["index"] == 2 and broken["id"] == 3 and "prev_hash" in broken["reason"]


def test_backfill_chains_legacy_rows_and_new_rows_chain_onto_them(client, bundle):
    _seed(client, bundle)
    # Simulate a database written before the ledger columns existed.
    _raw(client, "UPDATE score_logs SET prev_hash = NULL, row_hash = NULL")
    _raw(client, "UPDATE audit_events SET prev_hash = NULL, row_hash = NULL")
    broken = _verify(client)["first_broken"]
    assert broken["index"] == 0 and "missing hash" in broken["reason"]

    engine = client.session_factory().get_bind()
    assert backfill_ledger(engine) == {"score_logs": 3, "audit_events": 1, "consent_events": 0, "case_events": 0,
                                       "auth_events": 0}
    assert backfill_ledger(engine) == {"score_logs": 0, "audit_events": 0, "consent_events": 0, "case_events": 0,
                                       "auth_events": 0}
    assert _verify(client)["ok"] is True

    # A new row after an unhashed tail: the listener chains the legacy rows first.
    _raw(client, "UPDATE score_logs SET prev_hash = NULL, row_hash = NULL")
    client.post("/api/score", json={"features": _features(bundle)})
    body = _verify(client)
    assert body["ok"] is True and body["tables"]["score_logs"]["rows"] == 4


def test_init_db_backfills_on_start_up(tmp_path, bundle):
    url = f"sqlite:///{tmp_path / 'legacy.db'}"
    engine = create_engine(url)
    init_db(engine)
    from sqlalchemy.orm import sessionmaker
    db = sessionmaker(bind=engine)()
    a = Applicant(reference="legacy", source="live", **_features(bundle))
    db.add(a)
    db.flush()
    db.add(AuditEvent(applicant=a, kind="note", reason="legacy note", model_version="v0",
                      approve_threshold=0.7, refer_threshold=0.6))
    db.commit()
    db.close()
    with engine.begin() as conn:
        conn.execute(text("UPDATE audit_events SET prev_hash = NULL, row_hash = NULL"))
    init_db(engine)
    with engine.connect() as conn:
        assert verify_ledger(conn)["ok"] is True
    engine.dispose()


def test_several_rows_in_one_flush_chain_in_order(client, bundle):
    db = client.session_factory()
    a = Applicant(reference="batch", source="live", **_features(bundle))
    db.add(a)
    for i in range(4):
        db.add(AuditEvent(applicant=a, kind="note", reason=f"note {i}", model_version="v",
                          approve_threshold=0.7, refer_threshold=0.6))
    db.commit()
    events = db.query(AuditEvent).order_by(AuditEvent.id).all()
    db.close()
    assert events[0].prev_hash == GENESIS
    assert [e.prev_hash for e in events[1:]] == [e.row_hash for e in events[:-1]]
    assert _verify(client)["ok"] is True


def test_a_rolled_back_insert_does_not_poison_the_chain(client, bundle):
    db = client.session_factory()
    a = Applicant(reference="rb", source="live", **_features(bundle))
    db.add(a)
    db.add(AuditEvent(applicant=a, kind="note", reason="kept", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6))
    db.commit()
    db.add(AuditEvent(applicant=a, kind="note", reason="rolled back", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6))
    db.flush()
    db.rollback()
    db.add(AuditEvent(applicant=a, kind="note", reason="after rollback", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6))
    db.commit()
    db.close()
    body = _verify(client)
    assert body["ok"] is True and body["tables"]["audit_events"]["rows"] == 2


def test_concurrent_writers_never_fork_the_chain(client, bundle, monkeypatch):
    # End-to-end: many threads scoring at once leave one unbroken chain. (Here SQLite itself
    # also serialises the writers -- the Applicant INSERT in the same flush takes the write
    # lock before the tail is read; the override test below is the one that needs ledger_lock.)
    import time
    from src import ledger
    real_tail = ledger._tail

    def slow_tail(connection, table, cache):
        tail = real_tail(connection, table, cache)
        time.sleep(0.02)
        return tail
    monkeypatch.setattr(ledger, "_tail", slow_tail)
    from src.api.service import get_service
    svc = client.app.dependency_overrides[get_service]()
    result = svc.score(_features(bundle), with_stability=False)
    errors = []

    def writer(k):
        db = client.session_factory()
        try:
            for j in range(3):
                a = Applicant(reference=f"T{k}-{j}", source="live", **_features(bundle))
                db.add(a)
                persist_score(db, a, result)
        except Exception as exc:               # surfaced below
            errors.append(exc)
        finally:
            db.close()

    threads = [threading.Thread(target=writer, args=(k,)) for k in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert not errors, errors
    body = _verify(client)
    assert body["ok"] is True and body["tables"]["score_logs"]["rows"] == 18


def test_row_hash_is_the_same_for_naive_and_aware_utc_timestamps():
    """SQLite returns timezone-aware columns naive, PostgreSQL returns them aware."""
    table = AuditEvent.__table__
    base = {"applicant_id": 1, "actor": "officer", "kind": "note", "model_version": "v",
            "approve_threshold": 0.7, "refer_threshold": 0.6, "prev_hash": GENESIS}
    aware = datetime(2026, 11, 26, 9, 30, 1, 123456, tzinfo=timezone.utc)
    assert row_hash(table, {**base, "created_at": aware}) == \
        row_hash(table, {**base, "created_at": aware.replace(tzinfo=None)})
    assert row_hash(table, {**base, "created_at": aware}) != \
        row_hash(table, {**base, "created_at": aware.replace(microsecond=0)})


def test_passport_codes_ignore_the_ledger_columns(client, bundle):
    assert "prev_hash" not in HASHED_COLUMNS and "row_hash" not in HASHED_COLUMNS
    scored = _seed(client, bundle, n=1, override=False)[0]
    db = client.session_factory()
    log = db.get(ScoreLog, scored["score_id"])
    assert set(canonical_row(log)) == set(HASHED_COLUMNS)
    db.close()


def test_backfill_script_runs_against_a_database_url(tmp_path, bundle):
    url = f"sqlite:///{tmp_path / 'script.db'}"
    engine = create_engine(url)
    init_db(engine)
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO applicants (created_at, reference, source, recharge_interval_cv, "
                          "transaction_frequency, transaction_amount_stability, inventory_turnover_sim, "
                          "digital_engagement_score, loan_amount_requested, business_vintage_months) "
                          "VALUES ('2026-11-01 00:00:00.000000', 'legacy', 'live', 0.1, 5, 0.5, 4, 0.5, 50000, 24)"))
        conn.execute(text("INSERT INTO audit_events (applicant_id, created_at, actor, kind, reason, "
                          "model_version, approve_threshold, refer_threshold) VALUES "
                          "(1, '2026-11-01 00:00:00.000000', 'officer', 'note', 'raw legacy row', 'v0', 0.7, 0.6)"))
    engine.dispose()
    out = subprocess.run([sys.executable, "scripts/backfill_ledger.py"], cwd=ROOT, capture_output=True,
                         text=True, timeout=120, env={**os.environ, "DATABASE_URL": url})
    assert out.returncode == 0, out.stderr
    report = json.loads(out.stdout)
    assert report["ok"] is True and report["backfilled"]["audit_events"] == 1


def test_openapi_documents_the_ledger(client):
    op = client.app.openapi()["paths"]["/api/ledger/verify"]["get"]
    assert "first_broken" in op["description"] and op["tags"] == ["ledger"]
    schemas = client.app.openapi()["components"]["schemas"]
    assert "row_hash" in schemas["ScoreResponse"]["properties"]
    assert "row_hash" in schemas["AuditEventOut"]["properties"]


def test_a_failed_flush_does_not_leave_a_stale_tail(client, bundle):
    """before_insert runs for the whole batch, then the INSERT fails (CHECK constraint), so
    after_flush never runs: the rollback itself must drop the cached tail, or the next insert
    on the same pooled connection would chain onto a row that does not exist."""
    from sqlalchemy.exc import IntegrityError
    db = client.session_factory()
    a = Applicant(reference="fail", source="live", **_features(bundle))
    db.add(a)
    db.commit()
    db.add(AuditEvent(applicant=a, kind="note", reason="ok", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6))
    db.add(AuditEvent(applicant=a, kind="bogus", reason="violates ck_audit_kind", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
    db.add(AuditEvent(applicant=a, kind="note", reason="after the failure", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6))
    db.commit()
    db.close()
    body = _verify(client)
    assert body["ok"] is True, body["first_broken"]
    assert body["tables"]["audit_events"]["rows"] == 1


def test_concurrent_overrides_never_fork_the_audit_chain(client, bundle, monkeypatch):
    """An override inserts ONE AuditEvent with no earlier write in its transaction, so SQLite
    does not serialise the tail read -- ledger_lock must. The race window is widened."""
    import time
    from src import ledger
    scored = client.post("/api/score", json={"features": _features(bundle)}).json()
    real_tail = ledger._tail

    def slow_tail(connection, table, cache):
        tail = real_tail(connection, table, cache)
        time.sleep(0.03)
        return tail
    monkeypatch.setattr(ledger, "_tail", slow_tail)
    errors = []

    def officer(k):
        try:
            for j in range(3):
                r = client.post(f"/api/applicants/{scored['applicant_id']}/override",
                                json={"decision": "REFER", "reason": f"check {k}-{j}", "actor": f"o{k}"})
                assert r.status_code == 200, r.text
        except Exception as exc:                 # surfaced below
            errors.append(exc)

    threads = [threading.Thread(target=officer, args=(k,)) for k in range(5)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(120)
    assert not errors, errors
    body = _verify(client)
    assert body["ok"] is True, body["first_broken"]
    assert body["tables"]["audit_events"]["rows"] == 15



# --- review regressions -------------------------------------------------------------------
def test_a_failed_flush_inside_a_savepoint_does_not_leave_a_stale_tail(client, bundle):
    from sqlalchemy.exc import IntegrityError
    db = client.session_factory()
    a = Applicant(reference="sp", source="live", **_features(bundle))
    db.add(a)
    db.add(AuditEvent(applicant=a, kind="note", reason="ev1", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6))
    db.commit()
    try:
        with db.begin_nested():
            db.add(AuditEvent(applicant=a, kind="note", reason="ok", model_version="v",
                              approve_threshold=0.7, refer_threshold=0.6))
            db.add(AuditEvent(applicant=a, kind="bogus", reason="x", model_version="v",
                              approve_threshold=0.7, refer_threshold=0.6))
    except IntegrityError:
        pass
    db.add(AuditEvent(applicant=a, kind="note", reason="ev2", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6))
    db.commit()
    db.close()
    body = _verify(client)
    assert body["ok"] is True, body["first_broken"]
    assert body["tables"]["audit_events"]["rows"] == 2


def test_nulling_hashes_after_hashed_rows_is_never_laundered(client, bundle, tmp_path):
    """Edit rows k.. and NULL their hashes: neither the next insert nor a restart (init_db
    backfill) may re-chain them -- it stays a reported break."""
    _seed(client, bundle, override=False)
    _raw(client, "UPDATE score_logs SET decision = 'APPROVE', calibrated_score = 0.99, "
                 "prev_hash = NULL, row_hash = NULL WHERE id >= 2")
    broken = _verify(client)["first_broken"]
    assert (broken["index"], "removed hash" in broken["reason"]) == (1, True)
    client.post("/api/score", json={"features": _features(bundle)})            # next insert
    engine = client.session_factory().get_bind()
    init_db(engine)                                                            # next restart
    assert backfill_ledger(engine)["score_logs"] == 0
    body = _verify(client)
    assert body["ok"] is False and body["first_broken"]["index"] == 1


def test_a_corrupted_cell_is_a_reported_break_not_a_500(client, bundle):
    _seed(client, bundle)
    _raw(client, "UPDATE audit_events SET detail = '{broken' WHERE id = 1")
    body = _verify(client)
    assert body["ok"] is False and "unreadable value in detail" in body["first_broken"]["reason"]
    _raw(client, "UPDATE audit_events SET detail = NULL WHERE id = 1")
    _raw(client, "UPDATE score_logs SET scored_at = scored_at || 'Z tampered' WHERE id = 2")
    broken = _verify(client)["first_broken"]
    assert broken["table"] == "score_logs" and broken["id"] == 2 and "unreadable value in scored_at" in broken["reason"]


def test_values_are_hashed_as_they_are_stored(client, bundle):
    """NaN is stored as NULL by SQLite; a non-str in a text column is stored as text; a JSON
    string is a string (not parsed as JSON) and differs from the equivalent object."""
    db = client.session_factory()
    a = Applicant(reference="types", source="live", **_features(bundle))
    db.add(a)
    db.add(AuditEvent(applicant=a, kind="note", reason=1.5, actor=12345, model_version=2,
                      approve_threshold=0.7, refer_threshold=0.6, detail="manual note"))
    db.add(AuditEvent(applicant=a, kind="note", reason="json string", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6, detail='{"a": 1}'))
    db.commit()
    db.close()
    assert _verify(client)["ok"] is True
    _raw(client, """UPDATE audit_events SET detail = '{"a": 1}' WHERE id = 2""")   # string -> object
    assert _verify(client)["first_broken"]["id"] == 2
    _raw(client, "UPDATE audit_events SET detail = ? WHERE id = 2", (json.dumps('{"a": 1}'),))
    assert _verify(client)["ok"] is True

    from src.api.service import get_service
    svc = client.app.dependency_overrides[get_service]()
    result = svc.score(_features(bundle), with_stability=False)
    db = client.session_factory()
    a = Applicant(reference="nan", source="live", **_features(bundle))
    db.add(a)
    result["stability"] = {"value": float("nan"), "k": 3, "noise_level": 0.05, "perturbations": 30}
    persist_score(db, a, result)
    db.close()
    assert _verify(client)["ok"] is True
    _raw(client, "UPDATE score_logs SET stability_k = 3.9 WHERE id = 1")          # never truncated
    assert _verify(client)["first_broken"]["id"] == 1


def test_non_utc_timestamps_are_stored_and_hashed_as_the_same_instant(client, bundle):
    from datetime import timedelta
    ist = timezone(timedelta(hours=5, minutes=30))
    db = client.session_factory()
    a = Applicant(reference="ist", source="live", **_features(bundle))
    db.add(a)
    db.add(AuditEvent(applicant=a, kind="note", reason="ist", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6,
                      created_at=datetime(2026, 11, 26, 9, 0, tzinfo=ist)))
    db.add(AuditEvent(applicant=a, kind="note", reason="naive", model_version="v",
                      approve_threshold=0.7, refer_threshold=0.6,
                      created_at=datetime(2026, 11, 26, 3, 30)))
    db.commit()
    stored = [e.created_at for e in db.query(AuditEvent).order_by(AuditEvent.id)]
    db.close()
    assert stored[0].replace(tzinfo=None) == datetime(2026, 11, 26, 3, 30) == stored[1].replace(tzinfo=None)
    assert _verify(client)["ok"] is True
    table = AuditEvent.__table__
    base = {"applicant_id": 1, "actor": "officer", "kind": "note", "model_version": "v",
            "approve_threshold": 0.7, "refer_threshold": 0.6, "prev_hash": GENESIS}
    assert row_hash(table, {**base, "created_at": datetime(2026, 11, 26, 9, 0, tzinfo=ist)}) == \
        row_hash(table, {**base, "created_at": datetime(2026, 11, 26, 3, 30, tzinfo=timezone.utc)})


def test_anchor_catches_tail_truncation_edits_and_forged_appends(client, bundle):
    _seed(client, bundle, override=False)
    head = _verify(client)["tables"]["score_logs"]["head"]
    good = client.get(f"/api/ledger/verify?anchor={head}").json()
    assert good["ok"] is True and good["anchor"] == {"hash": head, "found": True,
                                                       "table": "score_logs", "index": 2}
    # Without an anchor, deleting the newest row is invisible -- the documented limit...
    _raw(client, "DELETE FROM score_logs WHERE id = 3")
    assert _verify(client)["ok"] is True
    # ...and with the recorded head it is caught.
    body = client.get(f"/api/ledger/verify?anchor={head}").json()
    assert body["ok"] is False and body["anchor"]["found"] is False and body["first_broken"] is None
    assert client.get("/api/ledger/verify?anchor=nothex").status_code == 422


def test_two_processes_on_sqlite_never_fork_the_chain(tmp_path, bundle):
    """ledger_lock is per process. Two PROCESSES each insert one AuditEvent with the race window
    widened; the listener's early write lock must serialise them."""
    url = f"sqlite:///{tmp_path / 'procs.db'}"
    engine = create_engine(url)
    init_db(engine)
    from sqlalchemy.orm import sessionmaker
    db = sessionmaker(bind=engine)()
    db.add(Applicant(reference="p", source="live", **_features(bundle)))
    db.commit()
    db.close()
    engine.dispose()
    code = (
        "import sys, time\n"
        "from sqlalchemy import create_engine\n"
        "from sqlalchemy.orm import sessionmaker\n"
        "from src import ledger\n"
        "from src.db.models import AuditEvent\n"
        "real = ledger._tail\n"
        "def slow(c, t, cache):\n"
        "    h = real(c, t, cache); time.sleep(1.0); return h\n"
        "ledger._tail = slow\n"
        "db = sessionmaker(bind=create_engine(sys.argv[1], connect_args={'timeout': 30}))()\n"
        "db.add(AuditEvent(applicant_id=1, kind='note', reason=sys.argv[2], model_version='v',\n"
        "                  approve_threshold=0.7, refer_threshold=0.6))\n"
        "db.commit()\n")
    import time
    p1 = subprocess.Popen([sys.executable, "-c", code, url, "first"], cwd=ROOT)
    time.sleep(0.4)
    p2 = subprocess.Popen([sys.executable, "-c", code, url, "second"], cwd=ROOT)
    assert p1.wait(120) == 0 and p2.wait(120) == 0
    engine = create_engine(url)
    with engine.connect() as conn:
        result = verify_ledger(conn)
    engine.dispose()
    assert result["ok"] is True, result["first_broken"]
    assert result["tables"]["audit_events"]["rows"] == 2


def test_concurrent_rescores_never_fork_the_chain(client, bundle, monkeypatch):
    """Rescore inserts ONE ScoreLog with no earlier write in its transaction -- the path that
    relies on ledger_lock inside persist_score."""
    import time
    from src import ledger
    scored = client.post("/api/score", json={"features": _features(bundle)}).json()
    real_tail = ledger._tail

    def slow_tail(connection, table, cache):
        tail = real_tail(connection, table, cache)
        time.sleep(0.03)
        return tail
    monkeypatch.setattr(ledger, "_tail", slow_tail)
    errors = []

    def officer():
        try:
            for _ in range(3):
                r = client.post(f"/api/applicants/{scored['applicant_id']}/rescore")
                assert r.status_code == 200, r.text
        except Exception as exc:
            errors.append(exc)

    threads = [threading.Thread(target=officer) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(180)
    assert not errors, errors
    body = _verify(client)
    assert body["ok"] is True, body["first_broken"]
    assert body["tables"]["score_logs"]["rows"] == 13


def test_the_table_name_is_part_of_the_hash():
    """Identical contents in two chained tables must not share a hash (no cross-table swap)."""
    from sqlalchemy import Column, Integer, MetaData, String, Table
    md = MetaData()
    a = Table("t_a", md, Column("id", Integer, primary_key=True), Column("v", String),
              Column("prev_hash", String), Column("row_hash", String))
    b = Table("t_b", md, Column("id", Integer, primary_key=True), Column("v", String),
              Column("prev_hash", String), Column("row_hash", String))
    assert row_hash(a, {"v": "x", "prev_hash": GENESIS}) != row_hash(b, {"v": "x", "prev_hash": GENESIS})
