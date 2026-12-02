"""
Accounts and sessions (slice 23): register (applicants only), sign in, refresh, sign out, me.

Applicants register themselves (name, mobile, password, a one-time code). Officers and
researchers are created ONLY by scripts/create_staff.py, directly or through a one-time
invite code redeemed at POST /api/auth/staff/redeem; there is no self-service staff sign-up.

Sessions are two httpOnly, Secure, SameSite=Strict cookies: a 15-minute access JWT (sent to
/api) and a 7-day refresh token (sent only to /api/auth), rotated on every refresh. Every
registration, sign-in, failed sign-in, lock, sign-out and refresh-token reuse is an event in
the hash-chained ledger (auth_events).
"""

from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from src import config, security
from src.api.deps import UNAUTHENTICATED, current_user
from src.db.models import Applicant, AuthEvent, Organization, RefreshToken, StaffInvite, User
from src.db.session import get_db
from src.ids import new_ulid
from src.ledger import ledger_lock

router = APIRouter(prefix="/auth", tags=["auth"])

# The seeded demo accounts "Try demo" signs in (scripts/seed_demo.py creates them).
DEMO_ACCOUNTS = {
    "asha": {"role": "applicant", "phone": "+919000000001"},
    "rohan": {"role": "officer", "employee_id": "RM-114"},
    "meera": {"role": "researcher", "employee_id": "RS-201"},
}


# --- schemas -------------------------------------------------------------------------------
class OtpIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mobile: str = Field(..., max_length=20)


class OtpOut(BaseModel):
    sent: bool
    expires_in: int
    demo_code: Optional[str] = Field(None, description="OTP_MOCK only: the code an SMS would carry")


class RegisterIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(..., min_length=2, max_length=128)
    mobile: str = Field(..., max_length=20)
    password: str = Field(..., max_length=128)
    otp: str = Field(..., min_length=6, max_length=6)
    language: Optional[str] = Field(None, max_length=8)


class LoginIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mobile: Optional[str] = Field(None, max_length=20, description="Applicants")
    employee_id: Optional[str] = Field(None, max_length=32, description="Officers and researchers")
    password: str = Field(..., max_length=128)


class DemoLoginIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    persona: Literal["asha", "rohan", "meera"]


class DemoStaffIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    employee_id: Literal["AD-100", "SP-101", "CM-102"]


class RedeemIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(..., min_length=8, max_length=64)
    employee_id: str = Field(..., min_length=2, max_length=32)
    display_name: str = Field(..., min_length=2, max_length=128)
    password: str = Field(..., max_length=128)


class UserOut(BaseModel):
    id: str = Field(..., description="Opaque public id (ULID)")
    role: Literal["applicant", "officer", "researcher"]
    display_name: str
    org_id: Optional[str] = None
    language: Optional[str] = None
    mobile: Optional[str] = Field(None, description="Applicants: masked, last four digits only")
    employee_id: Optional[str] = None
    application_id: Optional[str] = Field(None, description="Applicants: their newest application, if any")
    demo: Optional[Literal["asha", "rohan", "meera"]] = Field(
        None, description="Which seeded demo account this is (Try demo), or null for a real account")


def demo_persona(user: User) -> str | None:
    for key, spec in DEMO_ACCOUNTS.items():
        if user.role == spec["role"] and (user.phone == spec.get("phone") if "phone" in spec
                                          else user.employee_id == spec["employee_id"]):
            return key
    return None


# --- helpers -------------------------------------------------------------------------------
def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


def _client(request: Request) -> str:
    """The client address for rate limits and sign-in backoff. Never read X-Forwarded-For here:
    any client can send it. uvicorn --proxy-headers already replaces the peer with the forwarded
    address when the request comes from a trusted proxy (FORWARDED_ALLOW_IPS)."""
    return request.client.host if request.client else "unknown"


def record(db: Session, kind: str, user: User | None = None, method: str | None = None,
           subject: str | None = None, detail: dict | None = None) -> None:
    """Append one auth event to the hash-chained ledger."""
    ev = AuthEvent(kind=kind, user_public_id=user.public_id if user else None, role=user.role if user else None,
                   method=method, subject_hash=security.subject_hash(subject) if subject else None, detail=detail)
    with ledger_lock:
        db.add(ev)
        db.commit()


def default_org(db: Session) -> Organization:
    org = db.query(Organization).filter(Organization.name == config.DEFAULT_ORG_NAME).first()
    if org is None:
        org = Organization(name=config.DEFAULT_ORG_NAME)
        db.add(org)
        db.commit()
    return org


def user_out(db: Session, user: User) -> dict:
    app = None
    if user.role == "applicant":
        app = (db.query(Applicant.public_id).filter(Applicant.user_id == user.id)
               .order_by(Applicant.id.desc()).first())
    return {"id": user.public_id, "role": user.role, "display_name": user.display_name, "org_id": user.org_id,
            "language": user.language,
            "mobile": f"••••••{user.phone[-4:]}" if user.phone else None,
            "employee_id": user.employee_id, "application_id": app[0] if app else None,
            "demo": demo_persona(user)}


def start_session(db: Session, user: User, response: Response, family: str | None = None) -> None:
    token = security.new_refresh_token()
    db.add(RefreshToken(user_id=user.id, family_id=family or new_ulid(), token_hash=security.sha256_hex(token),
                        expires_at=_now() + timedelta(seconds=config.REFRESH_TOKEN_TTL_S)))
    db.commit()
    security.set_session_cookies(response, security.access_token(user), token)


def _revoke_family(db: Session, family_id: str) -> None:
    now = _now()
    for t in db.query(RefreshToken).filter(RefreshToken.family_id == family_id, RefreshToken.revoked_at.is_(None)):
        t.revoked_at = now
    db.commit()


def _limit_logins(request: Request, scope: str) -> None:
    wait = security.login_limiter.hit(f"{scope}:{_client(request)}", config.LOGIN_RATE_PER_MIN)
    if wait:
        raise HTTPException(429, f"Too many attempts; try again in {int(wait) + 1} s",
                            headers={"Retry-After": str(int(wait) + 1)})


# --- endpoints -----------------------------------------------------------------------------
@router.post("/otp", response_model=OtpOut,
             summary="Send a one-time code to a mobile number (mocked in the demo)",
             description="With OTP_MOCK (the default outside production) the code is returned as "
                         "`demo_code` instead of being sent by SMS; without it there is no SMS "
                         "provider configured and this answers 503. Rate-limited per client.",
             responses={422: {"description": "Not an Indian mobile number"}, 429: {"description": "Too many requests"},
                        503: {"description": "No SMS provider (OTP_MOCK off)"}})
def request_otp(req: OtpIn, request: Request):
    _limit_logins(request, "otp")
    mobile = security.normalise_mobile(req.mobile)
    if mobile is None:
        raise HTTPException(422, "Enter a 10-digit Indian mobile number")
    if not config.OTP_MOCK:
        raise HTTPException(503, "One-time codes are not available on this server")
    code = security.otp_store.issue(mobile)
    return {"sent": True, "expires_in": config.OTP_TTL_S, "demo_code": code}


@router.post("/register", response_model=UserOut, status_code=201,
             summary="Create an applicant account (and sign in)",
             description="Applicants only: staff accounts are never self-service. Needs the "
                         "one-time code from POST /api/auth/otp. Passwords: " + security.PASSWORD_RULE + ".",
             responses={409: {"description": "That mobile number already has an account"},
                        422: {"description": "Invalid mobile, password or code"}})
def register(req: RegisterIn, request: Request, response: Response, db: Session = Depends(get_db)):
    _limit_logins(request, "register")
    mobile = security.normalise_mobile(req.mobile)
    if mobile is None:
        raise HTTPException(422, "Enter a 10-digit Indian mobile number")
    problem = security.password_problem(req.password)
    if problem:
        raise HTTPException(422, problem)
    if not security.otp_store.check(mobile, req.otp):
        raise HTTPException(422, "That code is wrong or has expired; ask for a new one")
    if db.query(User.id).filter(User.phone == mobile).first():
        raise HTTPException(409, "This mobile number already has an account; sign in instead")
    user = User(role="applicant", display_name=req.name.strip(), phone=mobile,
                password_hash=security.hash_password(req.password), org_id=default_org(db).id,
                language=(req.language or None), last_login=_now())
    db.add(user)
    db.commit()
    record(db, "register", user, "password")
    start_session(db, user, response)
    return user_out(db, user)


@router.post("/login", response_model=UserOut,
             summary="Sign in (applicants: mobile + password; staff: employee id + password)",
             description=f"Rate-limited per client ({config.LOGIN_RATE_PER_MIN}/minute). After "
                         f"{config.LOGIN_MAX_FAILURES} wrong passwords in a row the account locks for "
                         f"{config.LOGIN_LOCK_S // 60} minutes (423). A wrong identifier and a wrong "
                         "password give the same answer, in the same time.",
             responses={401: {"description": "Wrong mobile / employee id or password"},
                        423: {"description": "Account locked after repeated failures"},
                        429: {"description": "Too many attempts from this client"}})
def login(req: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    _limit_logins(request, "login")
    if bool(req.mobile) == bool(req.employee_id):
        raise HTTPException(422, "Sign in with a mobile number or an employee id")
    if req.mobile:
        identifier = security.normalise_mobile(req.mobile) or req.mobile
        user = db.query(User).filter(User.phone == identifier, User.role == "applicant").first()
    else:
        identifier = security.normalise_employee_id(req.employee_id)
        user = db.query(User).filter(User.employee_id == identifier, User.role.in_(("officer", "researcher"))).first()

    now = _now()
    client = _client(request)
    wait = security.login_backoff.wait(client, identifier)
    if wait:
        security.verify_password(None, req.password)            # same work as any attempt
        raise HTTPException(429, f"Too many wrong passwords from this device; try again in {int(wait) + 1} s",
                            headers={"Retry-After": str(int(wait) + 1)})

    ok = security.verify_password(user.password_hash if user else None, req.password)
    if not ok:
        delay = security.login_backoff.fail(client, identifier, free=config.LOGIN_MAX_FAILURES,
                                            base_s=config.LOGIN_BACKOFF_BASE_S, max_s=config.LOGIN_LOCK_S)
        if user is not None:
            user.failed_logins = (user.failed_logins or 0) + 1          # audit only; never locks the account
            db.commit()
        record(db, "login_failed", None, "password", subject=identifier)
        if delay and user is not None:
            record(db, "locked", user, "password", detail={"scope": "client", "delay_s": round(delay, 1)})
        raise HTTPException(401, "That mobile number or password is wrong" if req.mobile
                            else "That employee ID or password is wrong")

    security.login_backoff.succeed(client, identifier)
    user.failed_logins = 0
    user.locked_until = None
    user.last_login = now
    db.commit()
    record(db, "login", user, "password")
    start_session(db, user, response)
    return user_out(db, user)


@router.post("/demo-login", response_model=UserOut,
             summary="Try demo: sign in as a seeded demo user (Asha, Rohan or Meera)",
             description="For judges on the public demo. Enabled ONLY when DEMO_MODE=1 (DEMO_LOGIN=0 "
                         "switches it off); 404 otherwise, whatever APP_ENV is. The accounts are created by "
                         "scripts/seed_demo.py. Recorded in the ledger as a sign-in with method `demo`.",
             responses={404: {"description": "Demo sign-in is off, or the demo users are not seeded"}})
def demo_login(req: DemoLoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    if not config.demo_login_enabled():
        raise HTTPException(404, "Not found")
    _limit_logins(request, "demo")
    spec = DEMO_ACCOUNTS[req.persona]
    q = db.query(User).filter(User.role == spec["role"])
    user = (q.filter(User.phone == spec["phone"]) if "phone" in spec else q.filter(User.employee_id == spec["employee_id"])).first()
    if user is None:
        raise HTTPException(404, "The demo users are not seeded: run python scripts/seed_demo.py")
    user.last_login = _now()
    db.commit()
    record(db, "login", user, "demo")
    start_session(db, user, response)
    return user_out(db, user)


@router.post("/demo-staff", response_model=UserOut,
             summary="Try demo: sign in as a seeded unified governance role (Admin, Supervisor, Compliance)",
             description="Same rule as /demo-login: enabled ONLY when DEMO_MODE=1; 404 otherwise.",
             responses={404: {"description": "Demo sign-in is off, or the governance staff are not seeded"}})
def demo_staff_login(req: DemoStaffIn, request: Request, response: Response, db: Session = Depends(get_db)):
    if not config.demo_login_enabled():
        raise HTTPException(404, "Not found")
    _limit_logins(request, "demo")
    user = db.query(User).filter(User.role == "officer", User.employee_id == req.employee_id).first()
    if user is None:
        raise HTTPException(404, "Unified governance demo account is not seeded in this database")
    user.last_login = _now()
    db.commit()
    record(db, "login", user, "demo")
    start_session(db, user, response)
    return user_out(db, user)


@router.post("/refresh", response_model=UserOut,
             summary="Rotate the session (new access and refresh tokens)",
             description="Uses the refresh cookie once and issues the next one in the same family. "
                         "A refresh token presented a second time (or after sign-out) is treated as "
                         "stolen: the whole family is revoked and the event recorded (refresh_reuse).",
             responses={401: {"description": "No refresh token, or it is expired, used or revoked"}})
def refresh(request: Request, response: Response, db: Session = Depends(get_db)):
    raw = request.cookies.get(security.REFRESH_COOKIE)
    if not raw:
        raise HTTPException(401, "Sign in to continue")
    token = db.query(RefreshToken).filter(RefreshToken.token_hash == security.sha256_hex(raw)).first()
    if token is None:
        security.clear_session_cookies(response)
        raise HTTPException(401, "Sign in to continue")
    user = db.get(User, token.user_id)
    if token.used_at is not None or token.revoked_at is not None:
        _revoke_family(db, token.family_id)
        record(db, "refresh_reuse", user, detail={"family": token.family_id})
        raise HTTPException(401, "This session was ended; sign in again")
    if _aware(token.expires_at) <= _now():
        raise HTTPException(401, "Your session expired; sign in again")
    token.used_at = _now()
    db.commit()
    start_session(db, user, response, family=token.family_id)
    return user_out(db, user)


@router.post("/logout", status_code=204, summary="Sign out (revokes the refresh token family)")
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    raw = request.cookies.get(security.REFRESH_COOKIE)
    user = None
    if raw:
        token = db.query(RefreshToken).filter(RefreshToken.token_hash == security.sha256_hex(raw)).first()
        if token is not None:
            user = db.get(User, token.user_id)
            _revoke_family(db, token.family_id)
    if user is None:
        try:
            claims = security.decode_jwt(request.cookies.get(security.ACCESS_COOKIE) or "", "access")
            user = db.query(User).filter(User.public_id == claims["sub"]).first()
        except security.TokenError:
            user = None
    if user is not None:
        record(db, "logout", user)
    response.status_code = 204
    security.clear_session_cookies(response)
    return response


@router.get("/me", response_model=UserOut, summary="The signed-in account", responses={401: UNAUTHENTICATED})
def me(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return user_out(db, user)


@router.post("/staff/redeem", response_model=UserOut, status_code=201,
             summary="Create a staff account from a one-time invite code",
             description="Officer and researcher accounts exist only through scripts/create_staff.py: "
                         "directly, or as an invite code redeemed here once before it expires.",
             responses={404: {"description": "Unknown, used or expired invite code"},
                        409: {"description": "That employee id already has an account"}})
def redeem_invite(req: RedeemIn, request: Request, response: Response, db: Session = Depends(get_db)):
    _limit_logins(request, "invite")
    invite = db.query(StaffInvite).filter(StaffInvite.code_hash == security.sha256_hex(req.code.strip())).first()
    if invite is None or invite.used_at is not None or _aware(invite.expires_at) <= _now():
        raise HTTPException(404, "That invite code is not valid")
    problem = security.password_problem(req.password)
    if problem:
        raise HTTPException(422, problem)
    employee_id = security.normalise_employee_id(req.employee_id)
    if db.query(User.id).filter(User.employee_id == employee_id).first():
        raise HTTPException(409, "That employee id already has an account")
    user = User(role=invite.role, display_name=req.display_name.strip(), employee_id=employee_id,
                password_hash=security.hash_password(req.password), org_id=invite.org_id, last_login=_now())
    db.add(user)
    db.commit()
    invite.used_at = _now()
    invite.used_by = user.id
    db.commit()
    record(db, "invite_redeemed", user, "invite")
    start_session(db, user, response)
    return user_out(db, user)
