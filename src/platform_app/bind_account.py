"""Bind an imported Platform identity to an operator-verified Desktop account."""
import argparse
import getpass

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from src import security
from src.api.main import app  # register all Platform tables before schema creation
from src.db.models import Organization, User as DesktopUser
from src.db.session import init_db
from .core import IdentityLink, SessionLocal, User, compatible_roles, init_platform_db


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform_user_id", type=int)
    identity = parser.add_mutually_exclusive_group(required=True)
    identity.add_argument("--desktop-user-id", type=int)
    identity.add_argument("--phone")
    identity.add_argument("--employee-id")
    parser.add_argument("--org-id", help="Desktop organisation ID when provisioning an account")
    args = parser.parse_args()
    init_db()
    init_platform_db()
    with SessionLocal() as db:
        profile = db.get(User, args.platform_user_id)
        if not profile or not profile.active:
            parser.error("Choose an active imported Platform profile.")
        if db.scalar(select(IdentityLink).where(IdentityLink.platform_user_id == profile.id)):
            parser.error("This Platform profile is already linked.")
        if args.desktop_user_id:
            desktop = db.get(DesktopUser, args.desktop_user_id)
            if not desktop or not compatible_roles(desktop.role, profile.role):
                parser.error("The Desktop account is missing or has an incompatible role.")
        else:
            role = "applicant" if profile.role == "applicant" else "officer"
            phone = security.normalise_mobile(args.phone) if args.phone else None
            employee = security.normalise_employee_id(args.employee_id) if args.employee_id else None
            if role == "applicant" and (not phone or employee):
                parser.error("An applicant requires a valid Indian mobile number.")
            if role == "officer" and (phone or not employee or not 2 <= len(employee) <= 32):
                parser.error("A staff account requires an employee ID of 2–32 characters.")
            if not args.org_id or not db.get(Organization, args.org_id):
                parser.error("Use --org-id with a verified Desktop organisation.")
            password = getpass.getpass("New Desktop password: ")
            if issue := security.password_problem(password):
                parser.error(issue)
            if password != getpass.getpass("Confirm password: "):
                parser.error("Passwords differ.")
            desktop = DesktopUser(role=role, display_name=profile.display_name, phone=phone,
                                  employee_id=employee, org_id=args.org_id,
                                  password_hash=security.hash_password(password))
            db.add(desktop)
        try:
            db.flush()
            if db.get(IdentityLink, desktop.id):
                parser.error("This Desktop account already has a workspace link.")
            db.add(IdentityLink(desktop_user_id=desktop.id, platform_user_id=profile.id))
            account_id = desktop.id
            db.commit()
        except IntegrityError:
            db.rollback()
            parser.error("The identifier or link already exists. Review account ownership first.")
    print(f"Linked Desktop account {account_id} to Platform profile {args.platform_user_id}.")


if __name__ == "__main__":
    main()
