"""B3: enterprises are archived instead of deleted; real 409 reasons reach the client."""
import pytest
from sqlalchemy import create_engine, inspect, select
from sqlalchemy.exc import IntegrityError

from src.platform_app import core
from src.platform_app.registry import integrity_reason

NEW = {"name": "Archive Me Traders", "category": "Retail", "sector": "Food & grocery",
       "structure": "Proprietorship", "established": "2020-01-01", "employee_count": 2,
       "state": "Maharashtra", "district": "Pune", "pin": "411001"}
ACCOUNT = {"name": "Current account", "institution": "Demo Bank", "category": "bank",
           "purpose": "business", "opening_balance": 1000, "opening_date": "2026-04-01"}


def _ids(c):
    return {e["id"] for e in c.get("/api/platform/enterprises").json()}


def test_a_new_enterprise_can_be_archived_and_disappears(platform_client):
    c = platform_client
    c.login_as("applicant")
    eid = c.post("/api/platform/enterprises", json=NEW).json()["id"]
    assert eid in _ids(c)
    r = c.delete(f"/api/platform/enterprises/{eid}")
    assert r.status_code == 204, r.text          # was always 409 before (audit FK)
    assert eid not in _ids(c)
    assert c.get(f"/api/platform/enterprises/{eid}").status_code == 404
    assert c.get(f"/api/platform/enterprises/{eid}/overview").status_code == 404
    assert c.delete(f"/api/platform/enterprises/{eid}").status_code == 404     # already archived
    c.login_as("admin")
    assert eid not in _ids(c) and c.get(f"/api/platform/enterprises/{eid}").status_code == 404


def test_an_enterprise_with_records_is_archived_and_its_audit_rows_are_kept(platform_client):
    c = platform_client
    c.login_as("applicant")
    eid = c.enterprise_id
    assert c.post(f"/api/platform/enterprises/{eid}/accounts", json=ACCOUNT).status_code == 201
    db = c.session_factory()
    try:
        before = db.scalars(select(core.Audit).where(core.Audit.enterprise_id == eid)).all()
        assert before, "creating the account wrote audit rows"
    finally:
        db.close()
    assert c.delete(f"/api/platform/enterprises/{eid}").status_code == 204
    db = c.session_factory()
    try:
        row = db.get(core.Enterprise, eid)
        assert row is not None and row.archived_at is not None        # archived, not deleted
        after = db.scalars(select(core.Audit).where(core.Audit.enterprise_id == eid)).all()
        assert len(after) == len(before) + 1 and after[-1].action == "archived"
    finally:
        db.close()


@pytest.mark.parametrize("key,status", [("applicant2", 404), ("officer", 403), ("researcher", 403)])
def test_only_the_owner_or_admin_can_archive(platform_client, key, status):
    c = platform_client
    c.login_as(key)
    assert c.delete(f"/api/platform/enterprises/{c.enterprise_id}").status_code == status
    c.login_as("applicant")
    assert c.enterprise_id in _ids(c)


def test_cohorts_and_maps_ignore_archived_enterprises(platform_client):
    c = platform_client
    c.login_as("applicant")
    eid = c.post("/api/platform/enterprises", json=NEW).json()["id"]
    c.delete(f"/api/platform/enterprises/{eid}")
    c.login_as("admin")
    cohort = c.post("/api/platform/cohorts", json={"name": "with archived", "enterprise_ids": [eid]})
    if cohort.status_code == 201:
        detail = c.get(f"/api/platform/cohorts/{cohort.json()['id']}").json()
        assert all(m["id"] != eid for m in detail.get("members", []))
    else:
        assert cohort.status_code in (404, 422)


def test_the_real_conflict_reason_is_reported(platform_client):
    c = platform_client
    c.login_as("applicant")
    eid = c.enterprise_id
    acc = c.post(f"/api/platform/enterprises/{eid}/accounts", json=ACCOUNT).json()
    tx = {"posted_on": "2026-10-01", "account_id": acc["id"], "kind": "income", "category": "Sales", "amount": 10}
    assert c.post(f"/api/platform/enterprises/{eid}/transactions", json=tx).status_code == 201
    r = c.delete(f"/api/platform/enterprises/{eid}/accounts/{acc['id']}")
    assert r.status_code == 409 and r.json()["detail"] == "Cannot delete account while transactions still reference it"


@pytest.mark.parametrize("message,expected", [
    ("FOREIGN KEY constraint failed", "Other records still reference this record"),
    ('duplicate key value violates unique constraint "x"', "same identifying details"),
    ("UNIQUE constraint failed: enterprises.udyam", "same identifying details"),
    ("CHECK constraint failed: enterprise_employee_count", "outside the allowed range"),
    ("NOT NULL constraint failed: enterprises.name", "required value is missing"),
])
def test_integrity_reasons_are_specific(message, expected):
    assert expected in integrity_reason(IntegrityError("stmt", {}, Exception(message)))


def test_existing_databases_gain_the_archived_at_column(tmp_path, monkeypatch):
    from sqlalchemy import Column, MetaData, Table
    engine = create_engine(f"sqlite:///{(tmp_path / 'old.db').as_posix()}")
    old = MetaData()                  # the enterprises table exactly as before this change
    Table("enterprises", old, *[Column(c.name, c.type, primary_key=c.primary_key, nullable=c.nullable)
                                for c in core.Enterprise.__table__.columns if c.name != "archived_at"])
    old.create_all(engine)
    from src.db.migrate import ensure_schema
    from src.db.models import Base as DesktopBase
    DesktopBase.metadata.create_all(engine)            # the desktop tables the Platform references
    ensure_schema(engine, core.Base.metadata)
    assert "archived_at" in {col["name"] for col in inspect(engine).get_columns("enterprises")}
