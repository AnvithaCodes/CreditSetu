"""Bind seeded Desktop demo accounts and add optional Admin/Supervisor/Compliance demo staff."""
import json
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

DEMO_STAFF = [
    ("AD-100", "Demo Admin", "admin@creditsetu.local", 1),
    ("SP-101", "Ananya Deshmukh (Supervisor)", "ananya.supervisor@creditsetu.local", 6),
    ("CM-102", "Vikram Rao (Compliance)", "vikram.compliance@creditsetu.local", 5),
]


def main() -> int:
    init_db()
    core.init_platform_db()
    links = []
    with SessionLocal() as db:
        org = db.scalar(select(Organization).where(Organization.name == config.DEFAULT_ORG_NAME))
        if org is None:
            org = Organization(name=config.DEFAULT_ORG_NAME)
            db.add(org)
            db.flush()

        asha = db.scalar(select(DesktopUser).where(DesktopUser.phone == "+919000000001"))
        if asha and db.get(core.User, 2) and not db.get(core.IdentityLink, asha.id):
            if not db.scalar(select(core.IdentityLink).where(core.IdentityLink.platform_user_id == 2)):
                db.add(core.IdentityLink(desktop_user_id=asha.id, platform_user_id=2))
                links.append({"desktop": asha.display_name, "platform_user_id": 2})

        rohan = db.scalar(select(DesktopUser).where(DesktopUser.employee_id == "RM-114"))
        if rohan and db.get(core.User, 4) and not db.get(core.IdentityLink, rohan.id):
            if not db.scalar(select(core.IdentityLink).where(core.IdentityLink.platform_user_id == 4)):
                db.add(core.IdentityLink(desktop_user_id=rohan.id, platform_user_id=4))
                links.append({"desktop": rohan.display_name, "platform_user_id": 4})

        for emp_id, name, email, platform_id in DEMO_STAFF:
            puser = db.get(core.User, platform_id)
            if not puser:
                continue
            account = db.scalar(select(DesktopUser).where(DesktopUser.employee_id == emp_id))
            if account is None:
                account = DesktopUser(
                    role="officer",
                    display_name=name,
                    email=email,
                    employee_id=emp_id,
                    password_hash=security.hash_password("DemoStaff-2026!"),
                    org_id=org.id,
                )
                db.add(account)
                db.flush()
            if not db.get(core.IdentityLink, account.id) and not db.scalar(
                select(core.IdentityLink).where(core.IdentityLink.platform_user_id == platform_id)
            ):
                db.add(core.IdentityLink(desktop_user_id=account.id, platform_user_id=platform_id))
                links.append({"desktop": emp_id, "platform_user_id": platform_id})

        db.commit()

    with engine.connect() as conn:
        ledger = verify_ledger(conn)
    print(json.dumps({"links_added": links, "ledger_ok": ledger["ok"]}, indent=2))
    return 0 if ledger["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
