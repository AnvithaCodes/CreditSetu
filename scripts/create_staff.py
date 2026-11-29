"""
Create officer and researcher accounts. Staff accounts exist ONLY through this script:
there is no self-service staff sign-up in the API.

    # an account, directly (the password is read from STAFF_PASSWORD or prompted, never argv)
    python scripts/create_staff.py create --role officer --employee-id RM-200 --name "Priya Shah"

    # a one-time invite code (printed once; stored only as a hash), redeemed at
    # POST /api/auth/staff/redeem with an employee id, a name and a password
    python scripts/create_staff.py invite --role researcher --days 7

Both join the default lender organisation unless --org names another (created if missing).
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

from src import config, security  # noqa: E402
from src.api.routes.auth import record  # noqa: E402
from src.db.models import Organization, StaffInvite, User  # noqa: E402
from src.db.session import SessionLocal, init_db  # noqa: E402


def _org(db, name: str) -> Organization:
    org = db.query(Organization).filter(Organization.name == name).first()
    if org is None:
        org = Organization(name=name)
        db.add(org)
        db.commit()
    return org


def create(db, a) -> int:
    employee_id = security.normalise_employee_id(a.employee_id)
    if db.query(User.id).filter(User.employee_id == employee_id).first():
        print(f"error: employee id {employee_id} already has an account", file=sys.stderr)
        return 1
    password = os.getenv("STAFF_PASSWORD") or getpass.getpass(f"Password for {employee_id}: ")
    problem = security.password_problem(password)
    if problem:
        print(f"error: {problem}", file=sys.stderr)
        return 1
    user = User(role=a.role, display_name=a.name.strip(), employee_id=employee_id,
                password_hash=security.hash_password(password), org_id=_org(db, a.org).id)
    db.add(user)
    db.commit()
    record(db, "staff_created", user, "script")
    print(f"created {a.role} {employee_id} ({user.public_id}) in '{a.org}'")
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
    c.add_argument("--role", choices=["officer", "researcher"], required=True)
    c.add_argument("--employee-id", required=True)
    c.add_argument("--name", required=True)
    c.add_argument("--org", default=config.DEFAULT_ORG_NAME)
    i = sub.add_parser("invite", help="print a one-time invite code")
    i.add_argument("--role", choices=["officer", "researcher"], required=True)
    i.add_argument("--org", default=config.DEFAULT_ORG_NAME)
    i.add_argument("--days", type=int, default=7)
    a = ap.parse_args(argv)
    init_db()
    db = SessionLocal()
    try:
        return create(db, a) if a.command == "create" else invite(db, a)
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
