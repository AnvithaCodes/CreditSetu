"""Identity and enterprise scoping for the application workspace."""

import os
import re
import threading
import time
from collections import OrderedDict
from datetime import date
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    ForeignKey,
    String,
    create_engine,
    event,
    func,
    select,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker
from starlette.requests import HTTPConnection

from src import config, security
from src.db.models import Organization, User as DesktopUser

Roles = Literal["applicant", "officer", "supervisor", "compliance", "admin"]
STAFF_ROLES = {"officer", "supervisor", "compliance", "admin"}
URL = config.DATABASE_URL


class Base(DeclarativeBase):
    pass


engine = create_engine(
    URL,
    pool_pre_ping=True,
    connect_args={"check_same_thread": False, "timeout": 10}
    if URL.startswith("sqlite")
    else {},
)
if URL.startswith("sqlite"):

    @event.listens_for(engine, "connect")
    def activate_foreign_keys(connection, _record):
        connection.execute("PRAGMA foreign_keys = ON")


SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class User(Base):
    __tablename__ = "platform_users"
    __table_args__ = (
        CheckConstraint(
            "role IN ('applicant','officer','supervisor','compliance','admin')",
            name="platform_user_role",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(254), unique=True)
    password_hash: Mapped[str] = mapped_column(String(256))
    display_name: Mapped[str] = mapped_column(String(120))
    role: Mapped[str] = mapped_column(String(16), default="applicant")
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class IdentityLink(Base):
    __tablename__ = "platform_identity_links"
    desktop_user_id: Mapped[int] = mapped_column(
        ForeignKey(DesktopUser.__table__.c.id, ondelete="CASCADE"), primary_key=True
    )
    platform_user_id: Mapped[int] = mapped_column(
        ForeignKey("platform_users.id", ondelete="CASCADE"), unique=True
    )


class SessionToken(Base):
    __tablename__ = "platform_sessions"
    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("platform_users.id", ondelete="CASCADE"), index=True
    )
    expires: Mapped[int] = mapped_column(BigInteger, index=True)


class Enterprise(Base):
    __tablename__ = "enterprises"
    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"), index=True)
    name: Mapped[str] = mapped_column(String(160))
    category: Mapped[str] = mapped_column(String(80))
    sector: Mapped[str] = mapped_column(String(80))
    structure: Mapped[str] = mapped_column(String(40))
    established: Mapped[date]
    employee_count: Mapped[int]
    state: Mapped[str] = mapped_column(String(80))
    district: Mapped[str] = mapped_column(String(90))
    pin: Mapped[str] = mapped_column(String(6))
    address: Mapped[str] = mapped_column(String(500), default="")
    registration: Mapped[str] = mapped_column(String(100), default="")
    udyam: Mapped[str] = mapped_column(String(50), default="")
    gst_status: Mapped[str] = mapped_column(String(24), default="not_declared")
    revenue_source: Mapped[str] = mapped_column(String(100), default="Sales")
    operating_model: Mapped[str] = mapped_column(String(20), default="physical")
    seasonal: Mapped[bool] = mapped_column(Boolean, default=False)
    description: Mapped[str] = mapped_column(String(1000), default="")
    created_at: Mapped[int] = mapped_column(
        BigInteger, default=lambda: int(time.time())
    )
    updated_at: Mapped[int] = mapped_column(
        BigInteger, default=lambda: int(time.time())
    )
    provenance: Mapped[str] = mapped_column(String(20), default="user_entered")
    # Enterprises are archived, never deleted: audit rows, workflows and loans keep pointing at
    # them. An archived enterprise is hidden from every list and lookup (404).
    archived_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True, default=None)
    __table_args__ = (
        CheckConstraint("employee_count >= 0", name="enterprise_employee_count"),
    )


class EnterpriseMember(Base):
    __tablename__ = "enterprise_members"
    enterprise_id: Mapped[int] = mapped_column(
        ForeignKey("enterprises.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[int] = mapped_column(
        ForeignKey("platform_users.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    )


class Audit(Base):
    __tablename__ = "platform_audit"
    id: Mapped[int] = mapped_column(primary_key=True)
    actor_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"), index=True)
    enterprise_id: Mapped[int | None] = mapped_column(
        ForeignKey("enterprises.id"), index=True
    )
    action: Mapped[str] = mapped_column(String(60))
    object_type: Mapped[str] = mapped_column(String(60))
    object_id: Mapped[str] = mapped_column(String(60))
    created_at: Mapped[int] = mapped_column(
        BigInteger, default=lambda: int(time.time()), index=True
    )


def init_platform_db():
    """Create missing Platform tables and add missing nullable columns (e.g. enterprises.
    archived_at) to databases created before the column existed."""
    from src.db.migrate import ensure_schema
    ensure_schema(engine, Base.metadata)


def ensure_first_admin() -> dict | None:
    """Create the first Platform administrator from environment variables.

    A production deployment has no demo seed, so the first admin has to be provisioned
    explicitly. Set ``FIRST_ADMIN_EMAIL`` and ``FIRST_ADMIN_PASSWORD`` (optionally
    ``FIRST_ADMIN_NAME`` and ``FIRST_ADMIN_EMPLOYEE_ID``); the function is idempotent and is
    called once at application startup. An incomplete or weak configuration fails loudly
    instead of leaving a deployment with no administrator.
    """
    email = os.getenv("FIRST_ADMIN_EMAIL", "").strip().lower()
    password = os.getenv("FIRST_ADMIN_PASSWORD", "")
    if not email and not password:
        return None
    if not email or not password:
        raise RuntimeError(
            "First-admin bootstrap needs BOTH FIRST_ADMIN_EMAIL and FIRST_ADMIN_PASSWORD"
        )
    problem = security.password_problem(password)
    if problem:
        raise RuntimeError(f"FIRST_ADMIN_PASSWORD is not acceptable: {problem}")
    name = os.getenv("FIRST_ADMIN_NAME", "Platform Administrator").strip() or "Platform Administrator"
    employee_id = security.normalise_employee_id(
        os.getenv("FIRST_ADMIN_EMPLOYEE_ID", "ADMIN-1") or "ADMIN-1"
    )

    with SessionLocal() as db:
        org = db.scalar(
            select(Organization).where(Organization.name == config.DEFAULT_ORG_NAME)
        )
        if org is None:
            org = Organization(name=config.DEFAULT_ORG_NAME)
            db.add(org)
            db.flush()

        account = db.scalar(select(DesktopUser).where(DesktopUser.email == email))
        if account is None:
            account = DesktopUser(
                role="officer",
                display_name=name,
                email=email,
                employee_id=employee_id,
                password_hash=security.hash_password(password),
                org_id=org.id,
            )
            db.add(account)
            db.flush()
        elif account.role != "officer":
            raise RuntimeError(
                f"FIRST_ADMIN_EMAIL belongs to a non-staff desktop account ({account.role})"
            )

        mapping = db.get(IdentityLink, account.id)
        if mapping is None:
            profile = db.scalar(select(User).where(User.email == email))
            if profile is None:
                profile = User(
                    email=email,
                    password_hash="desktop-managed",
                    display_name=name,
                    role="admin",
                )
                db.add(profile)
                db.flush()
            else:
                profile.role = "admin"
                profile.active = True
            db.add(IdentityLink(desktop_user_id=account.id, platform_user_id=profile.id))
        else:
            profile = db.get(User, mapping.platform_user_id)
            if profile is None:
                raise RuntimeError("The first-admin identity link points at a missing profile")
            profile.role = "admin"
            profile.active = True
        db.commit()
        return {"email": email, "platform_user_id": profile.id}


def get_db():
    with SessionLocal() as db:
        yield db


def audit(
    db: Session,
    actor: User,
    action: str,
    object_type: str,
    object_id: int | str,
    enterprise_id: int | None,
):
    db.add(
        Audit(
            actor_id=actor.id,
            enterprise_id=enterprise_id,
            action=action,
            object_type=object_type,
            object_id=str(object_id),
        )
    )


def can_access(db: Session, user: User, enterprise_id: int) -> Enterprise:
    enterprise = db.get(Enterprise, enterprise_id)
    if enterprise and enterprise.archived_at is None and (
        enterprise.owner_id == user.id
        or user.role == "admin"
        or (
            user.role in STAFF_ROLES
            and db.get(EnterpriseMember, (enterprise_id, user.id))
        )
    ):
        return enterprise
    raise HTTPException(404, "Enterprise not found")


def accessible_enterprises(db: Session, user: User):
    live = Enterprise.archived_at.is_(None)
    if user.role == "admin":
        return select(Enterprise).where(live)
    member_ids = select(EnterpriseMember.enterprise_id).where(
        EnterpriseMember.user_id == user.id
    )
    predicate = Enterprise.owner_id == user.id
    if user.role in STAFF_ROLES:
        predicate |= Enterprise.id.in_(member_ids)
    return select(Enterprise).where(live, predicate)


def check_origin(connection: HTTPConnection):
    origin = connection.headers.get("origin")
    if not origin:
        return

    if origin == "null":
        raise HTTPException(403, "Request origin is not allowed")

    parsed = urlsplit(origin)

    if parsed.scheme not in {"http", "https"}:
        raise HTTPException(403, "Request origin is not allowed")

    # Accept the exact request origin when host and port match.
    request_host = connection.headers.get("host", "").lower()

    if parsed.netloc.lower() == request_host:
        return

    # Accept explicitly configured trusted origins.
    allowed_origins = {
        item.strip().rstrip("/")
        for item in config.CORS_ORIGINS
    }

    public_origin = os.getenv("CREDITSETU_PUBLIC_ORIGIN", "").strip().rstrip("/")

    if public_origin:
        allowed_origins.add(public_origin)

    if origin.rstrip("/") not in allowed_origins:
        raise HTTPException(403, "Request origin is not allowed")


def desktop_account(db: Session, connection: HTTPConnection) -> DesktopUser:
    token = security.request_access_token(connection)
    if not token:
        raise HTTPException(401, "Sign in to continue")
    try:
        claims = security.decode_jwt(token, "access")
    except security.TokenError as exc:
        raise HTTPException(401, "Session invalid or expired") from exc
    account = db.scalar(select(DesktopUser).where(DesktopUser.public_id == claims.get("sub")))
    if account is None:
        raise HTTPException(401, "Session invalid or expired")
    return account


def compatible_roles(desktop_role: str, platform_role: str) -> bool:
    return ((desktop_role == "applicant" and platform_role == "applicant")
            or (desktop_role == "officer" and platform_role in STAFF_ROLES))


def workspace_account(db: Session, account: DesktopUser, provision: bool = True) -> User:
    mapping = db.get(IdentityLink, account.id)
    if mapping is None and account.role in {"applicant", "officer"} and provision and not config.read_only():
        # New accounts get a fresh profile. Never claim a migrated identity by email.
        profile = User(email=f"{account.public_id.lower()}@desktop.creditsetu.invalid",
                       display_name=account.display_name[:120], role=account.role,
                       password_hash="desktop-managed")
        try:
            db.add(profile)
            db.flush()
            db.add(IdentityLink(desktop_user_id=account.id, platform_user_id=profile.id))
            db.commit()
        except IntegrityError:
            db.rollback()
        mapping = db.get(IdentityLink, account.id)
    if mapping is None:
        raise HTTPException(403, "This account has no operational workspace profile")
    profile = db.get(User, mapping.platform_user_id)
    if not profile or not profile.active or not compatible_roles(account.role, profile.role):
        raise HTTPException(403, "This workspace profile is unavailable")
    return profile


def authenticate_connection(db: Session, connection: HTTPConnection):
    return workspace_account(db, desktop_account(db, connection), provision=False)


def current_user(connection: HTTPConnection, db: Session = Depends(get_db)):
    if connection.scope.get("method") not in {"GET", "HEAD", "OPTIONS"}:
        check_origin(connection)
    return workspace_account(db, desktop_account(db, connection))


def optional_user(db: Session, connection: HTTPConnection):
    if not security.request_access_token(connection):
        return None
    account = desktop_account(db, connection)
    if account.role == "researcher":
        return None
    return workspace_account(db, account)


def _view(user):
    return {
        "id": user.id,
        "email": user.email,
        "display_name": user.display_name,
        "role": user.role,
    }


class AuthInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=5, max_length=254)
    password: str = Field(min_length=12, max_length=128)

    @field_validator("email")
    @classmethod
    def email_address(cls, value):
        value = value.strip().lower()
        if not re.fullmatch(
            r"[a-z0-9.!#$%&'*+/=?^_{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}", value
        ):
            raise ValueError("Enter a valid email address")
        return value


class RegisterInput(AuthInput):
    display_name: str = Field(min_length=2, max_length=120)


class StaffInput(RegisterInput):
    employee_id: str = Field(min_length=2, max_length=32)
    role: Literal["officer", "supervisor", "compliance"]


class MembershipInput(BaseModel):
    user_id: int = Field(gt=0)


router = APIRouter(tags=["Platform access"])
_throttle_lock = threading.Lock()
_attempts = OrderedDict()


def _throttle(connection, kind, email):
    now = time.monotonic()
    address = connection.client.host if connection.client else "unknown"
    keys = [(kind, address), (kind, email)]
    with _throttle_lock:
        for key in keys:
            recent = [t for t in _attempts.get(key, []) if t > now - 60]
            limit = 24 if key[1] == address else 8
            if len(recent) >= limit:
                raise HTTPException(429, "Too many attempts. Try again in one minute.")
            _attempts[key] = recent + [now]
            _attempts.move_to_end(key)
        while len(_attempts) > 4000:
            _attempts.popitem(last=False)


def _validate_name(name):
    if len(name.strip()) < 2:
        raise HTTPException(422, "Enter a display name")
    return name.strip()


@router.get("/auth/me")
def me(connection: HTTPConnection, db: Session = Depends(get_db)):
    account = desktop_account(db, connection)
    if account.role == "researcher":
        return {"id": None, "email": account.email or "", "display_name": account.display_name,
                "role": "researcher"}
    return _view(workspace_account(db, account))


def linked_desktop_user(db, profile_id):
    return db.scalar(select(DesktopUser).join(
        IdentityLink, IdentityLink.desktop_user_id == DesktopUser.id
    ).where(IdentityLink.platform_user_id == profile_id))


@router.post("/auth/staff", status_code=201)
def create_staff(payload: StaffInput, db=Depends(get_db), user=Depends(current_user)):
    if user.role != "admin":
        raise HTTPException(403, "Administrator required")
    problem = security.password_problem(payload.password)
    if problem:
        raise HTTPException(422, problem)
    acting_account = linked_desktop_user(db, user.id)
    if acting_account is None or not acting_account.org_id:
        raise HTTPException(422, "The administrator must belong to a Desktop organisation")
    employee_id = security.normalise_employee_id(payload.employee_id)
    if len(employee_id) < 2:
        raise HTTPException(422, "Enter an employee ID")
    name = _validate_name(payload.display_name)
    staff = User(email=payload.email, display_name=name, role=payload.role,
                 password_hash="desktop-managed")
    account = DesktopUser(role="officer", display_name=name, email=payload.email,
                          employee_id=employee_id,
                          password_hash=security.hash_password(payload.password), org_id=acting_account.org_id)
    try:
        db.add_all([staff, account])
        db.flush()
        db.add(IdentityLink(desktop_user_id=account.id, platform_user_id=staff.id))
        audit(db, user, "created", "staff", staff.id, None)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "That employee ID or email is already in use") from exc
    return {**_view(staff), "employee_id": account.employee_id}


@router.get("/auth/staff")
def list_staff(db=Depends(get_db), user=Depends(current_user)):
    if user.role != "admin":
        raise HTTPException(403, "Administrator required")
    return [
        _view(row)
        for row in db.scalars(
            select(User).where(User.role.in_(STAFF_ROLES)).order_by(User.id)
        )
    ]


@router.post("/enterprises/{enterprise_id}/members")
def assign_member(
    enterprise_id: int,
    payload: MembershipInput,
    db=Depends(get_db),
    user=Depends(current_user),
):
    can_access(db, user, enterprise_id)
    if user.role not in {"admin", "supervisor"}:
        raise HTTPException(403, "Supervisor or administrator required")
    staff = db.get(User, payload.user_id)
    if not staff or not staff.active or staff.role not in STAFF_ROLES:
        raise HTTPException(422, "Select an active staff user")
    if not db.get(EnterpriseMember, (enterprise_id, staff.id)):
        db.add(EnterpriseMember(enterprise_id=enterprise_id, user_id=staff.id))
        audit(db, user, "assigned", "member", staff.id, enterprise_id)
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            if not db.get(EnterpriseMember, (enterprise_id, staff.id)):
                raise
    return {"id": staff.id, "display_name": staff.display_name, "role": staff.role}


def assign_review_team(db, enterprise_id: int, actor: User) -> list[int]:
    """Give the bank's review staff access to an enterprise that has just applied for credit.

    Staff only see enterprises they are members of, so a new application would otherwise be
    invisible to every officer. The team is every active supervisor and compliance officer
    (they oversee all cases) plus the one officer who currently holds the fewest enterprises.
    Idempotent; each new membership is audited. Returns the user ids that were newly added.
    """
    def active(role):
        return list(db.scalars(select(User).where(User.active.is_(True), User.role == role).order_by(User.id)))

    load = dict(db.execute(
        select(EnterpriseMember.user_id, func.count()).group_by(EnterpriseMember.user_id)
    ).all())
    officers = sorted(active("officer"), key=lambda u: (load.get(u.id, 0), u.id))
    team = active("supervisor") + active("compliance") + officers[:1]
    existing = set(db.scalars(select(EnterpriseMember.user_id).where(EnterpriseMember.enterprise_id == enterprise_id)))
    if existing & {u.id for u in officers}:
        team = [u for u in team if u.role != "officer"]  # an officer is already on the case
    added = []
    for person in team:
        if person.id in existing:
            continue
        db.add(EnterpriseMember(enterprise_id=enterprise_id, user_id=person.id))
        audit(db, actor, "assigned", "member", person.id, enterprise_id)
        added.append(person.id)
    return added


@router.get("/enterprises/{enterprise_id}/members")
def members(enterprise_id: int, db=Depends(get_db), user=Depends(current_user)):
    can_access(db, user, enterprise_id)
    rows = db.scalars(
        select(User)
        .join(EnterpriseMember)
        .where(EnterpriseMember.enterprise_id == enterprise_id)
    )
    return [
        {"id": row.id, "display_name": row.display_name, "role": row.role}
        for row in rows
    ]

