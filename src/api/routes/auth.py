"""
Accounts and sessions (slice 23): register (applicants only), sign in, refresh, sign out, me,
and "Forgot password".

Applicants register themselves with an EMAIL address: POST /otp sends a one-time code (src/otp),
then POST /register takes the email, the code, a name and a password (a mobile number is
optional, unverified, and validated only when given). Sign-in is email + password; accounts
made before email sign-up still sign in with their verified mobile. POST /password/reset sets a
new password with a code from the same /otp endpoint (purpose "reset").

Nothing here reveals whether an address is registered: /otp answers the same for every
well-formed address (a registered one gets an "you already have an account" email instead of a
code; an unknown one asking for a reset gets nothing), the work is the same, and delivery happens
after the response. A code is never in an answer or a log (the demo-only console provider is the
one exception, and it only writes to the server log). Officers and
researchers are created ONLY by scripts/create_staff.py, directly or through a one-time
invite code redeemed at POST /api/auth/staff/redeem; there is no self-service staff sign-up.

Sessions are two httpOnly, Secure, SameSite=Strict cookies: a 15-minute access JWT (sent to
/api) and a 7-day refresh token (sent only to /api/auth), rotated on every refresh. Every
registration, sign-in, failed sign-in, lock, sign-out and refresh-token reuse is an event in
the hash-chained ledger (auth_events).
"""

import logging
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from src import config, passwords, security
from src.api.deps import UNAUTHENTICATED, current_user
from src.db.models import Applicant, AuthEvent, Organization, RefreshToken, StaffInvite, User
from src.db.session import get_db
from src.ids import new_ulid
from src.ledger import ledger_lock
from src.otp import providers as otp_providers
from src.otp import store as otp_store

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
    email: str = Field(..., max_length=254)
    purpose: Literal["register", "reset"] = "register"
    language: Optional[str] = Field(None, max_length=8, description="Language of the email (app locale code)")


class OtpOut(BaseModel):
    sent: Literal[True] = Field(True, description="Always true for a well-formed address, registered or not")
    expires_in: int = Field(..., description="Seconds a code lives")
    resend_after: int = Field(..., description="Seconds before another code may be requested")


class OtpStatusOut(BaseModel):
    available: bool = Field(..., description="False: sign-up and password reset are unavailable on this server")
    channel: Literal["email", "sms", "console"]
    read_only: bool = Field(..., description="The public demo is read-only: no sign-ups even when codes work")


class RegisterIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(..., max_length=254)
    otp: str = Field(..., min_length=6, max_length=6)
    name: str = Field(..., min_length=2, max_length=128)
    password: str = Field(..., max_length=128)
    mobile: Optional[str] = Field(None, max_length=20, description="Optional and unverified")
    language: Optional[str] = Field(None, max_length=8)


class ResetIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(..., max_length=254)
    otp: str = Field(..., min_length=6, max_length=6)
    password: str = Field(..., max_length=128)


class LoginIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Optional[str] = Field(None, max_length=254, description="Applicants")
    mobile: Optional[str] = Field(None, max_length=20, description="Applicants registered before email sign-up")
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
    email: Optional[str] = Field(None, description="Applicants: masked (first letter and domain)")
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
            "mobile": f"••••••{(user.phone or user.contact_mobile)[-4:]}" if (user.phone or user.contact_mobile) else None,
            "email": otp_providers.mask_email(user.email) if user.email and user.role == "applicant" else None,
            "employee_id": user.employee_id, "application_id": app[0] if app else None,
            "demo": demo_persona(user)}


def issue_tokens(db: Session, user: User, family: str | None = None) -> tuple[str, str]:
    """A new (access JWT, refresh token) pair; the refresh token is stored only as a hash."""
    token = security.new_refresh_token()
    db.add(RefreshToken(user_id=user.id, family_id=family or new_ulid(), token_hash=security.sha256_hex(token),
                        expires_at=_now() + timedelta(seconds=config.REFRESH_TOKEN_TTL_S)))
    db.commit()
    return security.access_token(user), token


def start_session(db: Session, user: User, response: Response, family: str | None = None) -> None:
    security.set_session_cookies(response, *issue_tokens(db, user, family))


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
UNAVAILABLE = {"register": "Sign-up is unavailable on this server",
               "reset": "Password reset is unavailable on this server"}
WRONG_CODE = "That code is wrong or has expired; ask for a new one"
DEAD_CODE = "Too many wrong codes; ask for a new one"
log = logging.getLogger(__name__)


def _deliver(provider, delivery: otp_providers.Delivery) -> None:
    """Runs after the response (BackgroundTasks), so every request takes the same time whatever
    was sent. A failure is logged for operators without the code and with a masked address."""
    try:
        provider.send(delivery)
    except Exception as exc:                                   # noqa: BLE001 - logged, never raised
        log.warning("one-time code email to %s failed (%s): %s", otp_providers.mask_email(delivery.to),
                    delivery.kind, type(exc).__name__)


def _email_or_422(raw: str) -> str:
    email = security.normalise_email(raw)
    if email is None:
        raise HTTPException(422, "Enter a valid email address")
    return email


def _account_for(db: Session, email: str) -> User | None:
    return db.query(User).filter(User.email == email).first()


def _code_problem(check: otp_store.Check) -> str:
    return DEAD_CODE if check.reason == "locked" else WRONG_CODE


@router.get("/otp/status", response_model=OtpStatusOut,
            summary="Can this server send sign-up and reset codes?",
            description="The sign-up and forgot-password pages ask first, so an unconfigured server shows "
                        "\"Sign-up is unavailable on this server\" instead of failing on submit.")
def otp_status():
    provider = otp_providers.active()
    return {"available": provider.status().available, "channel": provider.channel, "read_only": config.read_only()}


@router.post("/otp", response_model=OtpOut,
             summary="Email a one-time code (sign-up or password reset)",
             description="Answers the same for every well-formed address: whether it is registered is never "
                         f"revealed. Codes are 6 digits, live {config.OTP_TTL_S // 60} minutes, allow "
                         f"{config.OTP_MAX_ATTEMPTS} wrong tries, and can be re-sent after "
                         f"{config.OTP_RESEND_COOLDOWN_S} s (at most {config.OTP_MAX_PER_EMAIL_PER_HOUR} an hour "
                         "per address). The code is never in the answer.",
             responses={422: {"description": "Not an email address"}, 429: {"description": "Too many requests (Retry-After)"},
                        503: {"description": "No code provider configured on this server"}})
def request_otp(req: OtpIn, request: Request, background: BackgroundTasks, db: Session = Depends(get_db)):
    _limit_logins(request, "otp")
    provider = otp_providers.active()
    if not provider.status().available:
        raise HTTPException(503, UNAVAILABLE[req.purpose])
    email = _email_or_422(req.email)
    try:
        otp_store.limit_client(_client(request))
        code = otp_store.issue(db, req.purpose, email)       # for every address: identical throttles
    except otp_store.Throttled as wait:
        raise HTTPException(429, f"Wait {wait.retry_after} s before asking for another code",
                            headers={"Retry-After": str(wait.retry_after)})
    account = _account_for(db, email)
    language = req.language or (account.language if account else None)
    if req.purpose == "register":
        delivery = (otp_providers.Delivery(email, "exists", language=language) if account is not None
                    else otp_providers.Delivery(email, "register", code, language))
    else:
        delivery = (otp_providers.Delivery(email, "reset", code, language)
                    if account is not None and account.role == "applicant" else None)
    if delivery is not None:
        background.add_task(_deliver, provider, delivery)
    return {"sent": True, "expires_in": config.OTP_TTL_S, "resend_after": config.OTP_RESEND_COOLDOWN_S}


@router.post("/register", response_model=UserOut, status_code=201,
             summary="Create an applicant account (and sign in)",
             description="Applicants only: staff accounts are never self-service. Needs the email code from "
                         "POST /api/auth/otp. Passwords: " + security.PASSWORD_RULE + ", not a known breached "
                         "password. The mobile number is optional and unverified.",
             responses={409: {"description": "That email already has an account"},
                        422: {"description": "Invalid email, mobile, password or code"},
                        503: {"description": "Sign-up is unavailable on this server"}})
def register(req: RegisterIn, request: Request, response: Response, db: Session = Depends(get_db)):
    _limit_logins(request, "register")
    if not otp_providers.active().status().available:
        raise HTTPException(503, UNAVAILABLE["register"])
    email = _email_or_422(req.email)
    mobile = None
    if req.mobile and req.mobile.strip():
        mobile = security.normalise_mobile(req.mobile)
        if mobile is None:
            raise HTTPException(422, "Enter a 10-digit Indian mobile number, or leave it empty")
    problem = passwords.problem(req.password, email=email)        # before the code: a typo keeps it
    if problem:
        raise HTTPException(422, problem)
    check = otp_store.verify(db, "register", email, req.otp)
    if not check.ok:
        raise HTTPException(422, _code_problem(check))
    if _account_for(db, email) is not None:      # only reachable with a real code (a race)
        raise HTTPException(409, "This email already has an account; sign in instead")
    user = User(role="applicant", display_name=req.name.strip(), email=email, contact_mobile=mobile,
                password_hash=security.hash_password(req.password), org_id=default_org(db).id,
                language=(req.language or None), last_login=_now())
    db.add(user)
    db.commit()
    record(db, "register", user, "email_otp")
    start_session(db, user, response)
    return user_out(db, user)


@router.post("/password/reset", response_model=UserOut,
             summary="Forgot password: set a new one with an email code (and sign in)",
             description="Needs a code from POST /api/auth/otp with purpose \"reset\". Applicant accounts "
                         "only (staff passwords are reset by an administrator). Ends every other session "
                         "of the account.",
             responses={422: {"description": "Wrong or expired code, or a weak password"},
                        503: {"description": "Password reset is unavailable on this server"}})
def reset_password(req: ResetIn, request: Request, response: Response, db: Session = Depends(get_db)):
    _limit_logins(request, "reset")
    if not otp_providers.active().status().available:
        raise HTTPException(503, UNAVAILABLE["reset"])
    email = _email_or_422(req.email)
    problem = passwords.problem(req.password, email=email)
    if problem:
        raise HTTPException(422, problem)
    check = otp_store.verify(db, "reset", email, req.otp)
    user = _account_for(db, email)
    if not check.ok or user is None or user.role != "applicant":
        raise HTTPException(422, _code_problem(check))
    user.password_hash = security.hash_password(req.password)
    user.failed_logins = 0
    user.locked_until = None
    user.last_login = _now()
    now = _now()
    for token in db.query(RefreshToken).filter(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None)):
        token.revoked_at = now                    # sign out everywhere else
    db.commit()
    security.login_backoff.clear_identifier(email)
    record(db, "login", user, "reset", detail={"password_reset": True})
    start_session(db, user, response)
    return user_out(db, user)


@router.post("/login", response_model=UserOut,
             summary="Sign in (applicants: email + password; staff: employee id + password)",
             description=f"Rate-limited per client ({config.LOGIN_RATE_PER_MIN}/minute). After "
                         f"{config.LOGIN_MAX_FAILURES} wrong passwords in a row the account locks for "
                         f"{config.LOGIN_LOCK_S // 60} minutes (423). A wrong identifier and a wrong "
                         "password give the same answer, in the same time.",
             responses={401: {"description": "Wrong email / mobile / employee id or password"},
                        423: {"description": "Account locked after repeated failures"},
                        429: {"description": "Too many attempts from this client"}})
def login(req: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    user = _password_user(req, request, db)
    start_session(db, user, response)
    return user_out(db, user)


def _password_user(req: LoginIn, request: Request, db: Session) -> User:
    """Check an email/mobile/employee id + password (rate limit, backoff, ledger): the account
    on success, 401/422/429 otherwise. Shared by the cookie sign-in and the token grant."""
    _limit_logins(request, "login")
    if sum(bool(x) for x in (req.email, req.mobile, req.employee_id)) != 1:
        raise HTTPException(422, "Sign in with an email address, a mobile number or an employee id")
    if req.email:
        identifier = security.normalise_email(req.email) or req.email.strip().lower()
        user = db.query(User).filter(User.email == identifier, User.role == "applicant").first()
    elif req.mobile:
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
        raise HTTPException(401, "That email or password is wrong" if req.email
                            else "That mobile number or password is wrong" if req.mobile
                            else "That employee ID or password is wrong")

    security.login_backoff.succeed(client, identifier)
    user.failed_logins = 0
    user.locked_until = None
    user.last_login = now
    db.commit()
    record(db, "login", user, "password")
    return user


@router.post("/demo-login", response_model=UserOut,
             summary="Try demo: sign in as a seeded demo user (Asha, Rohan or Meera)",
             description="For judges on the public demo. Enabled ONLY when DEMO_MODE=1 (DEMO_LOGIN=0 "
                         "switches it off); 404 otherwise, whatever APP_ENV is. The accounts are created by "
                         "scripts/seed_demo.py. Recorded in the ledger as a sign-in with method `demo`.",
             responses={404: {"description": "Demo sign-in is off, or the demo users are not seeded"}})
def demo_login(req: DemoLoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    if not config.demo_login_enabled():
        raise HTTPException(404, "Not found")
    user = _demo_user(req.persona, request, db)
    start_session(db, user, response)
    return user_out(db, user)


def _demo_user(persona: str, request: Request, db: Session) -> User:
    _limit_logins(request, "demo")
    spec = DEMO_ACCOUNTS[persona]
    q = db.query(User).filter(User.role == spec["role"])
    user = (q.filter(User.phone == spec["phone"]) if "phone" in spec else q.filter(User.employee_id == spec["employee_id"])).first()
    if user is None:
        raise HTTPException(404, "The demo users are not seeded: run python scripts/seed_demo.py")
    user.last_login = _now()
    db.commit()
    record(db, "login", user, "demo")
    return user


@router.post("/demo-staff", response_model=UserOut,
             summary="Try demo: sign in as a seeded unified governance role (Admin, Supervisor, Compliance)",
             description="Same rule as /demo-login: enabled ONLY when DEMO_MODE=1; 404 otherwise.",
             responses={404: {"description": "Demo sign-in is off, or the governance staff are not seeded"}})
def demo_staff_login(req: DemoStaffIn, request: Request, response: Response, db: Session = Depends(get_db)):
    if not config.demo_login_enabled():
        raise HTTPException(404, "Not found")
    _limit_logins(request, "demo")
    user = _demo_staff_user(req.employee_id, db)
    start_session(db, user, response)
    return user_out(db, user)


def _demo_staff_user(employee_id: str, db: Session) -> User:
    user = db.query(User).filter(User.role == "officer", User.employee_id == employee_id).first()
    if user is None:
        raise HTTPException(404, "Unified governance demo account is not seeded in this database")
    user.last_login = _now()
    db.commit()
    record(db, "login", user, "demo")
    return user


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
    if db.query(RefreshToken.id).filter(RefreshToken.token_hash == security.sha256_hex(raw)).first() is None:
        security.clear_session_cookies(response)
    user, family = _use_refresh(db, raw)
    start_session(db, user, response, family=family)
    return user_out(db, user)


def _use_refresh(db: Session, raw: str) -> tuple[User, str]:
    """Spend one refresh token (once only): its account and family, or 401. A token presented
    again, or after sign-out, revokes its whole family and is recorded as refresh_reuse."""
    token = db.query(RefreshToken).filter(RefreshToken.token_hash == security.sha256_hex(raw)).first()
    if token is None:
        raise HTTPException(401, "Sign in to continue")
    user = db.get(User, token.user_id)
    if token.used_at is not None or token.revoked_at is not None:
        _revoke_family(db, token.family_id)
        record(db, "refresh_reuse", user, detail={"family": token.family_id})
        raise HTTPException(401, "This session was ended; sign in again")
    if _aware(token.expires_at) <= _now():
        raise HTTPException(401, "Your session expired; sign in again")
    if user is None:
        raise HTTPException(401, "Sign in to continue")
    token.used_at = _now()
    db.commit()
    return user, token.family_id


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


# --- token mode (the Android app) ------------------------------------------------------------
class TokenIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    grant_type: Literal["password", "refresh_token", "demo", "demo_staff"]
    email: Optional[str] = Field(None, max_length=254)
    mobile: Optional[str] = Field(None, max_length=20)
    employee_id: Optional[str] = Field(None, max_length=32,
                                       description="grant_type=password for staff; grant_type=demo_staff: "
                                                   "AD-100, SP-101 or CM-102")
    password: Optional[str] = Field(None, max_length=128)
    refresh_token: Optional[str] = Field(None, max_length=256)
    persona: Optional[Literal["asha", "rohan", "meera"]] = Field(None, description="grant_type=demo")


class TokenOut(BaseModel):
    access_token: str
    refresh_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int = Field(..., description="Seconds until the access token expires")
    refresh_expires_in: int = Field(..., description="Seconds until the refresh token expires")
    user: UserOut


class RevokeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    refresh_token: str = Field(..., max_length=256)


def _token_answer(db: Session, user: User, family: str | None = None) -> dict:
    access, refresh_token = issue_tokens(db, user, family)
    return {"access_token": access, "refresh_token": refresh_token, "token_type": "bearer",
            "expires_in": config.ACCESS_TOKEN_TTL_S, "refresh_expires_in": config.REFRESH_TOKEN_TTL_S,
            "user": user_out(db, user)}


NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}


@router.post("/token", response_model=TokenOut,
             summary="Token mode: sign in or refresh without cookies (the Android app)",
             description="For clients that cannot use the SameSite=Strict session cookies (the Capacitor "
                         "WebView runs on another origin). Returns a 15-minute access JWT, sent as "
                         "`Authorization: Bearer`, and a single-use refresh token (stored by the app in the "
                         "Android Keystore), rotated with grant_type=refresh_token exactly like the cookie "
                         "session (reuse revokes the family). Every role can use it: applicants (email or "
                         "mobile), staff (employee_id), the demo personas (grant_type=demo) and the "
                         "governance demo accounts (grant_type=demo_staff). Same rate limits, backoff and "
                         "ledger as /login, and the same role and IDOR checks on every route afterwards.",
             responses={401: {"description": "Wrong credentials, or the refresh token is expired, used or revoked"},
                        404: {"description": "grant_type=demo or demo_staff while demo sign-in is off"},
                        422: {"description": "Fields missing for this grant_type"},
                        429: {"description": "Too many attempts from this client"}})
def token(req: TokenIn, request: Request, response: Response, db: Session = Depends(get_db)):
    response.headers.update(NO_STORE)
    family = None
    if req.grant_type == "password":
        if not req.password or req.refresh_token or req.persona:
            raise HTTPException(422, "grant_type=password takes an email, mobile or employee id and a password")
        user = _password_user(LoginIn(email=req.email, mobile=req.mobile, employee_id=req.employee_id,
                                      password=req.password), request, db)
    elif req.grant_type in ("demo", "demo_staff"):
        if not config.demo_login_enabled():
            raise HTTPException(404, "Not found")
        if req.email or req.mobile or req.password or req.refresh_token:
            raise HTTPException(422, f"grant_type={req.grant_type} takes only a "
                                     f"{'persona' if req.grant_type == 'demo' else 'employee_id'}")
        if req.grant_type == "demo":
            if req.persona is None or req.employee_id:
                raise HTTPException(422, "grant_type=demo takes only a persona")
            user = _demo_user(req.persona, request, db)
        else:
            if req.persona or req.employee_id not in ("AD-100", "SP-101", "CM-102"):
                raise HTTPException(422, "grant_type=demo_staff takes an employee_id: AD-100, SP-101 or CM-102")
            _limit_logins(request, "demo")
            user = _demo_staff_user(req.employee_id, db)
    else:
        if not req.refresh_token or req.email or req.mobile or req.password or req.persona or req.employee_id:
            raise HTTPException(422, "grant_type=refresh_token takes only a refresh_token")
        user, family = _use_refresh(db, req.refresh_token)
    return _token_answer(db, user, family)


@router.post("/token/revoke", status_code=204,
             summary="Token mode: sign out (revokes the refresh token's family)",
             description="Always 204, whether or not the token was known (RFC 7009), so tokens cannot be probed.")
def revoke_token(req: RevokeIn, request: Request, db: Session = Depends(get_db)):
    token = db.query(RefreshToken).filter(RefreshToken.token_hash == security.sha256_hex(req.refresh_token)).first()
    if token is not None:
        user = db.get(User, token.user_id)
        _revoke_family(db, token.family_id)
        if user is not None:
            record(db, "logout", user, "token")
    return Response(status_code=204)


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
    problem = passwords.problem(req.password)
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
