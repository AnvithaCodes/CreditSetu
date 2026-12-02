"""
Create staff accounts. Staff accounts exist ONLY through this script, the first-admin
environment variables, or an administrator in the app: there is no self-service staff sign-up.

    # an account, directly (the password is read from STAFF_PASSWORD or prompted, never argv)
    python scripts/create_staff.py create --role officer --employee-id RM-200 --name "Priya Shah"
    python scripts/create_staff.py create --role supervisor --employee-id SP-200 \
        --name "Ananya Rao" --email ananya.rao@lender.example
    python scripts/create_staff.py create --role admin --employee-id AD-200 \
        --name "Platform Admin" --email admin@lender.example

    # a one-time invite code (printed once; stored only as a hash), redeemed at
    # POST /api/auth/staff/redeem with an employee id, a name and a password
    python scripts/create_staff.py invite --role researcher --days 7

Roles
* officer, supervisor, compliance, admin: a desktop staff account (role "officer"; signs in with
  the employee id) PLUS its Platform profile with that role PLUS the identity link between them,
  written in ONE transaction: either all three exist afterwards or none does. --email is
  required for supervisor, compliance and admin (the Platform profile's address).
* researcher: a desktop account only (researchers have no operational Platform profile).

The first administrator of a fresh production deployment can also come from the environment:
FIRST_ADMIN_EMAIL + FIRST_ADMIN_PASSWORD (+ FIRST_ADMIN_NAME, FIRST_ADMIN_EMPLOYEE_ID) create it on
start (src/platform_app/core.ensure_first_admin); that administrator can then add staff in the app
(POST /api/platform/auth/staff). See docs/DEPLOY.md.

Accounts join the default lender organisation unless --org names another (created if missing).
Every account created here is a `staff_created` event in the hash-chained ledger.
"""
import argparse
import getpass
import os
import secrets
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import func, select  # noqa: E402

from src import config, security  # noqa: E402
from src.api.routes.auth import record  # noqa: E402
from src.db.models import Organization, StaffInvite, User  # noqa: E402
from src.db.session import SessionLocal, init_db  # noqa: E402

PLATFORM_ROLES = ("officer", "supervisor", "compliance", "admin")
ROLES = ("officer", "researcher", "supervisor", "compliance", "admin")
NEEDS_EMAIL = {"supervisor", "compliance", "admin"}


class StaffError(ValueError):
    """A staff account could not be created; nothing was written."""


def _org(db, name: str) -> Organization:
    org = db.query(Organization).filter(Organization.name == name).first()
    if org is None:
        org = Organization(name=name)
        db.add(org)
        db.flush()
    return org


def create_account(db, *, role: str, employee_id: str, name: str, password: str,
                   email: str | None = None, org: str = config.DEFAULT_ORG_NAME) -> User:
    """Create the staff account (and, for operational roles, its Platform profile and link)
    atomically. Raises StaffError and leaves the database unchanged on any problem."""
    from src.platform_app import core            # lazy: the Platform models need the app config
    if role not in ROLES:
        raise StaffError(f"unknown role {role!r} (choose from {', '.join(ROLES)})")
    employee_id = security.normalise_employee_id(employee_id)
    if len(employee_id) < 2:
        raise StaffError("enter an employee id")
    name = (name or "").strip()
    if len(name) < 2:
        raise StaffError("enter a display name")
    email = (email or "").strip().lower() or None
    if role in NEEDS_EMAIL and not email:
        raise StaffError(f"--email is required for a {role} (the Platform profile's address)")
    problem = security.password_problem(password)
    if problem:
        raise StaffError(problem)
    if db.query(User.id).filter(User.employee_id == employee_id).first():
        raise StaffError(f"employee id {employee_id} already has an account")
    if email and (db.query(User.id).filter(func.lower(User.email) == email).first()
                  or db.scalar(select(core.User.id).where(func.lower(core.User.email) == email))):
        raise StaffError(f"{email} is already in use")
    desktop_role = "researcher" if role == "researcher" else "officer"
    try:
        user = User(role=desktop_role, display_name=name, employee_id=employee_id, email=email,
                    password_hash=security.hash_password(password), org_id=_org(db, org).id)
        db.add(user)
        db.flush()
        if role in PLATFORM_ROLES:
            profile = core.User(email=email or f"{user.public_id.lower()}@desktop.creditsetu.invalid",
                                display_name=name[:120], role=role, password_hash="desktop-managed")
            db.add(profile)
            db.flush()
            db.add(core.IdentityLink(desktop_user_id=user.id, platform_user_id=profile.id))
        db.commit()
    except Exception as exc:
        db.rollback()
        raise StaffError(f"nothing was created: {exc}") from exc
    record(db, "staff_created", user, "script")
    return user


def create(db, a) -> int:
    password = os.getenv("STAFF_PASSWORD") or getpass.getpass(f"Password for {a.employee_id}: ")
    try:
        user = create_account(db, role=a.role, employee_id=a.employee_id, name=a.name,
                              password=password, email=a.email, org=a.org)
    except StaffError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    linked = " with a linked Platform profile" if a.role in PLATFORM_ROLES else ""
    print(f"created {a.role} {user.employee_id} ({user.public_id}){linked} in '{a.org}'")
    return 0


def invite(db, a) -> int:
    code = secrets.token_urlsafe(18)
    org = _org(db, a.org)
    db.add(StaffInvite(code_hash=security.sha256_hex(code), role=a.role, org_id=org.id,
                       expires_at=datetime.now(timezone.utc) + timedelta(days=a.days)))
    db.commit()
    print(f"invite for a {a.role} in '{a.org}', valid {a.days} days (shown once):\n{code}")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    c = sub.add_parser("create", help="create a staff account now")
    c.add_argument("--role", choices=ROLES, required=True)
    c.add_argument("--employee-id", required=True)
    c.add_argument("--name", required=True)
    c.add_argument("--email", default=None, help="required for supervisor, compliance and admin")
    c.add_argument("--org", default=config.DEFAULT_ORG_NAME)
    i = sub.add_parser("invite", help="print a one-time invite code")
    i.add_argument("--role", choices=["officer", "researcher"], required=True)
    i.add_argument("--org", default=config.DEFAULT_ORG_NAME)
    i.add_argument("--days", type=int, default=7)
    a = ap.parse_args(argv)
    init_db()
    from src.platform_app import core
    core.init_platform_db()
    db = SessionLocal()
    try:
        return create(db, a) if a.command == "create" else invite(db, a)
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
