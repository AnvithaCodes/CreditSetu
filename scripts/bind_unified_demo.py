"""Bind the seeded Desktop demo accounts to their Platform profiles (repair tool, idempotent).

    python scripts/seed_demo.py              # Desktop demo users (Asha, Rohan, Meera)
    python scripts/seed_platform_demo.py     # Platform workspace + governance staff (links them too)
    DEMO_STAFF_PASSWORD=... python scripts/bind_unified_demo.py

seed_platform_demo.py already creates every link; this script re-creates missing links in a
database where the two seeds ran separately or a link was removed. It resolves every account
by its stable identity -- desktop employee id / mobile and Platform e-mail -- never by
Platform row ids, and it FAILS LOUDLY (exit 1, nothing written) when:

* the Desktop demo users or the Platform demo profiles are missing (run the seeds first);
* a desktop account is already linked to a different Platform profile (or vice versa);
* a governance staff login must be created and DEMO_STAFF_PASSWORD is not set.
"""
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from sqlalchemy import select  # noqa: E402

from src import config, security  # noqa: E402
from src.db.models import Organization, User as DesktopUser  # noqa: E402
from src.db.session import SessionLocal, engine, init_db  # noqa: E402
from src.ledger import verify_ledger  # noqa: E402
from src.platform_app import core  # noqa: E402
from src.platform_seed import DEMO_STAFF  # noqa: E402

# (how to find the desktop account, Platform profile e-mail, expected Platform role)
DEMO_PEOPLE = (
    ({"phone": "+919000000001"}, "asha@example.in", "applicant"),
    ({"employee_id": "RM-114"}, "rohan@creditsetu.local", "officer"),
)


class BindError(RuntimeError):
    """The demo accounts cannot be bound; nothing was written."""


def _desktop(db, **by):
    field, value = next(iter(by.items()))
    return db.scalar(select(DesktopUser).where(getattr(DesktopUser, field) == value))


def _profile(db, email, role):
    profile = db.scalar(select(core.User).where(core.User.email == email))
    if profile is None:
        raise BindError(f"Platform profile {email} is missing: run scripts/seed_platform_demo.py first")
    if profile.role != role:
        raise BindError(f"Platform profile {email} has role {profile.role!r}, expected {role!r}")
    return profile


def _link(db, account, profile, links):
    mine = db.get(core.IdentityLink, account.id)
    theirs = db.scalar(select(core.IdentityLink).where(core.IdentityLink.platform_user_id == profile.id))
    if mine is not None and mine.platform_user_id != profile.id:
        raise BindError(f"desktop account {account.employee_id or account.public_id} is already linked "
                        f"to another Platform profile (id {mine.platform_user_id})")
    if theirs is not None and theirs.desktop_user_id != account.id:
        raise BindError(f"Platform profile {profile.email} is already linked to another desktop account")
    if mine is None:
        db.add(core.IdentityLink(desktop_user_id=account.id, platform_user_id=profile.id))
        links.append({"desktop": account.employee_id or account.display_name, "platform": profile.email,
                      "role": profile.role})


def bind(db, staff_password: str | None) -> list[dict]:
    """Create the missing links (and missing governance staff logins). Raises BindError and
    rolls back on any problem; returns the links added."""
    links: list[dict] = []
    try:
        for by, email, role in DEMO_PEOPLE:
            account = _desktop(db, **by)
            if account is None:
                raise BindError(f"Desktop demo user {by} is missing: run scripts/seed_demo.py first")
            _link(db, account, _profile(db, email, role), links)

        org = db.scalar(select(Organization).where(Organization.name == config.DEFAULT_ORG_NAME))
        for spec in DEMO_STAFF:
            profile = _profile(db, spec["email"], spec["platform_role"])
            account = _desktop(db, employee_id=spec["employee_id"])
            if account is None:
                if not staff_password:
                    raise BindError(f"desktop login {spec['employee_id']} is missing and DEMO_STAFF_PASSWORD "
                                    "is not set: export it to create the governance staff logins")
                problem = security.password_problem(staff_password)
                if problem:
                    raise BindError(f"DEMO_STAFF_PASSWORD: {problem}")
                if org is None:
                    org = Organization(name=config.DEFAULT_ORG_NAME)
                    db.add(org)
                    db.flush()
                account = DesktopUser(role="officer", display_name=spec["display_name"], email=spec["email"],
                                      employee_id=spec["employee_id"], org_id=org.id,
                                      password_hash=security.hash_password(staff_password))
                db.add(account)
                db.flush()
            elif account.role != "officer":
                raise BindError(f"desktop account {spec['employee_id']} is a {account.role}, not staff")
            _link(db, account, profile, links)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return links


def main() -> int:
    init_db()
    core.init_platform_db()
    with SessionLocal() as db:
        try:
            links = bind(db, os.getenv("DEMO_STAFF_PASSWORD"))
        except BindError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
    with engine.connect() as conn:
        ledger = verify_ledger(conn)
    print(json.dumps({"links_added": links, "ledger_ok": ledger["ok"]}, indent=2))
    return 0 if ledger["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
