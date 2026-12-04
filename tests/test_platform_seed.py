"""The public-demo Platform seed is complete, deterministic and reset-scoped.

``scripts/seed_platform_demo.py --reset`` is what the container runs under ``DEMO_MODE=1``.
The reset must recreate the Platform workspace without touching the desktop applicant ledger,
and a second seed must be a no-op rather than duplicating the demo.
"""
from __future__ import annotations

from sqlalchemy import func, select

from src import security
from src.db.models import User as DesktopUser
from src.platform_app import core
from src.platform_app.geography import FieldVisit, Location
from src.platform_app.registry import (
    Account,
    Asset,
    Assessment,
    Cohort,
    Consent,
    Debt,
    Enterprise,
    Invoice,
    Loan,
    Payable,
    Policy,
    Repayment,
    Simulation,
    Transaction,
)
from src.platform_app.workflow import DEFAULT_EDGES, DEFAULT_TASKS, Edge, Task, Workflow
from src.platform_seed import DEMO_STAFF, ENTERPRISES, POLICY_NAME, POLICY_VERSION, seed


def _demo_names():
    return {spec["name"] for spec in ENTERPRISES}


def _linked_profile(db, employee_id):
    account = db.scalar(
        select(DesktopUser).where(
            DesktopUser.employee_id == security.normalise_employee_id(employee_id)
        )
    )
    assert account is not None
    link = db.get(core.IdentityLink, account.id)
    assert link is not None
    return db.get(core.User, link.platform_user_id)


def test_demo_seed_populates_every_workspace_record_and_is_idempotent(
    platform_client, monkeypatch
):
    import src.platform_seed as platform_seed

    c = platform_client
    monkeypatch.setattr(platform_seed, "_service", lambda: c.service)
    db = c.session_factory()
    try:
        summary = seed(db)
        assert summary["seeded"] is True
        assert summary["enterprises"] == 6
        assert summary["transactions"] == 360
        assert summary["assessments"] == 1
        assert summary["workflows"] == 1
        assert summary["policy"] == f"{POLICY_NAME} v{POLICY_VERSION}"

        assert db.query(Enterprise).filter(Enterprise.name.in_(_demo_names())).count() == 6
        assert db.query(Policy).filter(
            Policy.name == POLICY_NAME, Policy.version == POLICY_VERSION
        ).count() == 1
        assert db.query(Account).count() == 6
        assert db.query(Transaction).count() == 360
        assert db.query(Assessment).count() == 1
        assert db.query(Loan).count() == 6
        assert db.query(Repayment).count() == summary["repayments"] > 6
        assert db.query(Simulation).count() == summary["scenarios"] == 12
        assert db.query(Invoice).count() == 18
        assert db.query(Payable).count() == 12
        assert db.query(Asset).count() == 12
        assert db.query(Debt).count() == 3
        assert db.query(Location).count() == 4
        assert db.query(FieldVisit).count() == 2
        assert db.query(Cohort).count() == 4
        assert db.query(Consent).count() == 1
        assert db.query(Workflow).count() == 1
        assert db.query(Task).count() == len(DEFAULT_TASKS)
        assert db.query(Edge).count() == len(DEFAULT_EDGES)

        # Every enterprise gets a twelve-month ledger (five postings a month).
        by_enterprise = dict(
            db.query(Transaction.enterprise_id, func.count(Transaction.id))
            .group_by(Transaction.enterprise_id)
            .all()
        )
        assert len(by_enterprise) == 6
        assert set(by_enterprise.values()) == {60}

        # The ledgers differ: monthly net cash is not the same for every business.
        nets = {}
        for enterprise_id, kind, amount in db.query(
            Transaction.enterprise_id, Transaction.kind, Transaction.amount
        ):
            nets[enterprise_id] = nets.get(enterprise_id, 0) + (amount if kind == "income" else -amount)
        assert len(set(nets.values())) == 6
        assert min(nets.values()) < 0 < max(nets.values())

        # The original demo repayment reference is kept for Asha's loan.
        assert db.query(Repayment).filter(Repayment.reference == "DEMO-REPAY-001").count() == 1

        # Governance staff and the two demo accounts are bound to desktop identities.
        for spec in DEMO_STAFF:
            profile = _linked_profile(db, spec["employee_id"])
            assert profile.role == spec["platform_role"]
            assert profile.active is True
        asha = db.query(DesktopUser).filter(
            DesktopUser.phone == "+919000000001", DesktopUser.role == "applicant"
        ).one()
        rohan = db.query(DesktopUser).filter(
            DesktopUser.employee_id == security.normalise_employee_id("RM-114")
        ).one()
        assert db.get(core.IdentityLink, asha.id) is not None
        assert db.get(core.IdentityLink, rohan.id) is not None

        before = (
            db.query(Enterprise).count(),
            db.query(Transaction).count(),
            db.query(Assessment).count(),
            db.query(Workflow).count(),
        )
        again = seed(db)
        assert again["seeded"] is False
        after = (
            db.query(Enterprise).count(),
            db.query(Transaction).count(),
            db.query(Assessment).count(),
            db.query(Workflow).count(),
        )
        assert after == before
    finally:
        db.close()


def test_reset_recreates_platform_tables_but_keeps_desktop_accounts(
    platform_client, monkeypatch
):
    import src.platform_seed as platform_seed

    c = platform_client
    monkeypatch.setattr(platform_seed, "_service", lambda: c.service)
    monkeypatch.setenv("READ_ONLY", "0")

    db = c.session_factory()
    try:
        seed(db)
        desktop_before = db.query(DesktopUser).count()
        # The fixture's two enterprises are Platform records, so a Platform-only reset drops
        # them while every desktop login remains.
        assert db.query(Enterprise).count() > 6
    finally:
        db.close()

    db = c.session_factory()
    try:
        summary = seed(db, reset=True)
        assert summary["seeded"] is True
        assert summary["enterprises"] == 6
    finally:
        db.close()

    db = c.session_factory()
    try:
        assert db.query(DesktopUser).count() == desktop_before
        assert db.query(Enterprise).count() == 6
        assert db.query(Enterprise).filter(
            Enterprise.name.in_(_demo_names())
        ).count() == 6
        assert db.query(Transaction).count() == 360
        assert db.query(Assessment).count() == 1
        assert db.query(Workflow).count() == 1
        for spec in DEMO_STAFF:
            assert _linked_profile(db, spec["employee_id"]).active is True
    finally:
        db.close()
