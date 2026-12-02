"""B5: create_staff.py makes every staff role atomically; bind_unified_demo.py fails loudly."""
import importlib.util
from pathlib import Path

import pytest
from sqlalchemy import func, select

from src.db.models import User as DesktopUser
from src.platform_app import core

ROOT = Path(__file__).resolve().parents[1]
PW = "Staff-pass-2026"


def _script(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture()
def staff():
    return _script("create_staff")


@pytest.mark.parametrize("role", ["admin", "supervisor", "compliance", "officer"])
def test_operational_roles_get_account_profile_and_link(platform_client, staff, role):
    c = platform_client
    db = c.session_factory()
    try:
        user = staff.create_account(db, role=role, employee_id=f"NEW-{role[:3]}", name=f"New {role}",
                                    password=PW, email=f"new.{role}@lender.example")
        link = db.get(core.IdentityLink, user.id)
        profile = db.get(core.User, link.platform_user_id)
        assert user.role == "officer" and profile.role == role
    finally:
        db.close()
    c.cookies.clear()
    r = c.post("/api/auth/login", json={"employee_id": f"NEW-{role[:3]}", "password": PW})
    assert r.status_code == 200
    assert c.get("/api/platform/auth/me").json()["role"] == role


def test_researcher_gets_no_platform_profile(platform_client, staff):
    db = platform_client.session_factory()
    try:
        user = staff.create_account(db, role="researcher", employee_id="RS-NEW", name="New Researcher", password=PW)
        assert user.role == "researcher" and db.get(core.IdentityLink, user.id) is None
    finally:
        db.close()


def _counts(db):
    return (db.scalar(select(func.count()).select_from(DesktopUser)),
            db.scalar(select(func.count()).select_from(core.User)),
            db.scalar(select(func.count()).select_from(core.IdentityLink)))


@pytest.mark.parametrize("kwargs,message", [
    ({"role": "admin", "employee_id": "AD-X", "name": "No Mail", "password": PW}, "--email is required"),
    ({"role": "supervisor", "employee_id": "SP-X", "name": "Weak", "password": "short", "email": "w@lender.example"}, "password"),
    ({"role": "compliance", "employee_id": "AD-TEST", "name": "Dup Id", "password": PW, "email": "d@lender.example"}, "already has an account"),
    ({"role": "admin", "employee_id": "AD-Y", "name": "Dup Mail", "password": PW, "email": "admin.test@creditsetu.local"}, "already in use"),
])
def test_invalid_requests_write_nothing(platform_client, staff, kwargs, message):
    db = platform_client.session_factory()
    try:
        before = _counts(db)
        with pytest.raises(staff.StaffError, match=message):
            staff.create_account(db, **kwargs)
        assert _counts(db) == before
    finally:
        db.close()


def test_a_failure_part_way_rolls_back_everything(platform_client, staff, monkeypatch):
    db = platform_client.session_factory()
    try:
        before = _counts(db)

        class Boom(core.IdentityLink):        # the link insert fails after both users were flushed
            def __init__(self, **kw):
                raise RuntimeError("link insert failed")
        monkeypatch.setattr(core, "IdentityLink", Boom)
        with pytest.raises(staff.StaffError, match="nothing was created"):
            staff.create_account(db, role="admin", employee_id="AD-ATOM", name="Atomic", password=PW,
                                 email="atomic@lender.example")
        monkeypatch.undo()
        assert _counts(db) == before
        assert db.scalar(select(DesktopUser).where(DesktopUser.employee_id == "AD-ATOM")) is None
    finally:
        db.close()


def test_cli_creates_admin_with_password_from_env(platform_client, staff, monkeypatch, capsys):
    monkeypatch.setenv("STAFF_PASSWORD", PW)
    db = platform_client.session_factory()
    try:
        args = staff.argparse.Namespace(role="admin", employee_id="AD-CLI", name="CLI Admin",
                                        email="cli.admin@lender.example", org=staff.config.DEFAULT_ORG_NAME)
        assert staff.create(db, args) == 0
    finally:
        db.close()
    assert "linked Platform profile" in capsys.readouterr().out


# --- bind_unified_demo.py ----------------------------------------------------------------
@pytest.fixture()
def bind():
    return _script("bind_unified_demo")


def _seed_desktop(db):
    from src.demo_seed import ensure_demo_users
    ensure_demo_users(db)
    db.commit()


def test_bind_fails_loudly_before_the_platform_seed(platform_client, bind):
    db = platform_client.session_factory()
    try:
        _seed_desktop(db)
        with pytest.raises(bind.BindError, match="seed_platform_demo.py"):
            bind.bind(db, "Demo-staff-2026")
    finally:
        db.close()


def test_bind_restores_links_by_identity_and_is_idempotent(platform_client, bind):
    from src.platform_seed import seed
    db = platform_client.session_factory()
    try:
        _seed_desktop(db)
        seed(db)
        admin = db.scalar(select(DesktopUser).where(DesktopUser.employee_id == "AD-100"))
        db.delete(db.get(core.IdentityLink, admin.id))        # a lost link
        db.commit()
        added = bind.bind(db, None)                            # logins exist: no password needed
        assert [a["desktop"] for a in added] == ["AD-100"]
        assert bind.bind(db, None) == []                        # idempotent
    finally:
        db.close()


def test_bind_refuses_conflicting_links(platform_client, bind):
    from src.platform_seed import seed
    db = platform_client.session_factory()
    try:
        _seed_desktop(db)
        seed(db)
        sp = db.scalar(select(DesktopUser).where(DesktopUser.employee_id == "SP-101"))
        link = db.get(core.IdentityLink, sp.id)
        other = db.scalar(select(core.User).where(core.User.email == "admin.test@creditsetu.local"))
        db.delete(db.get(core.IdentityLink, db.scalar(select(core.IdentityLink.desktop_user_id)
                                                     .where(core.IdentityLink.platform_user_id == other.id))))
        db.flush()
        link.platform_user_id = other.id                       # SP-101 now points at the wrong profile
        db.commit()
        with pytest.raises(bind.BindError, match="already linked"):
            bind.bind(db, None)
    finally:
        db.close()


def test_bind_needs_demo_staff_password_to_create_a_missing_login(platform_client, bind):
    from src.platform_seed import seed
    db = platform_client.session_factory()
    try:
        _seed_desktop(db)
        seed(db)
        cm = db.scalar(select(DesktopUser).where(DesktopUser.employee_id == "CM-102"))
        db.delete(db.get(core.IdentityLink, cm.id))
        db.delete(cm)
        db.commit()
        with pytest.raises(bind.BindError, match="DEMO_STAFF_PASSWORD"):
            bind.bind(db, None)
        added = bind.bind(db, "Demo-staff-2026")
        assert [a["desktop"] for a in added] == ["CM-102"]
    finally:
        db.close()
