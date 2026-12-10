"""
CreditSetu -- authentication primitives (slice 23)

  * passwords: argon2id (argon2-cffi), verified in constant time; an unknown account still
    pays for one verification against a dummy hash, so timing does not reveal which
    identifiers exist;
  * access tokens: JWT, HS256 only, 15 minutes, signed with SECRET_KEY. Implemented on the
    standard library (hmac + base64): the algorithm is fixed, so the "alg: none" and
    algorithm-confusion attacks of general-purpose JWT libraries do not apply;
  * refresh tokens: 256-bit random strings, stored only as SHA-256, rotated on every use;
  * cookies: httpOnly, Secure, SameSite=Strict; the refresh cookie is sent only to /api/auth;
  * brute force: a per-client login rate limit here, account lockout in routes/auth.py;
  * the ledger never stores a mobile number or employee id: failed attempts carry a keyed
    hash of the identifier (subject_hash).
"""

import base64
import hashlib
import hmac
import json
import logging
import re
import secrets
import threading
import time
from collections import deque

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from src import config

log = logging.getLogger(__name__)

ACCESS_COOKIE = "cs_access"
REFRESH_COOKIE = "cs_refresh"
ACCESS_PATH = "/api"
REFRESH_PATH = "/api/auth"
MIN_SECRET_LEN = 32


class ConfigurationError(RuntimeError):
    """Production started without the configuration security depends on."""


# --- the signing key ---------------------------------------------------------------------
_ephemeral_key = secrets.token_urlsafe(48)


def check_production_config() -> None:
    """Fail fast on a public server without the configuration security depends on.

    APP_ENV=production (a lender's own data): a strong SECRET_KEY, Secure cookies, and never the
    passwordless demo sign-in, because DEMO_MODE also reseeds the database on every start.
    APP_ENV=demo (the hosted public demo or sandbox, synthetic data only): the same key and cookie
    rules, with DEMO_MODE and its "Try demo" sign-in allowed. Anything else is a developer machine.
    """
    env = config.APP_ENV
    if env not in {"production", "demo"}:
        if not config.SECRET_KEY:
            log.warning("SECRET_KEY is not set: using a random per-process key (sessions end on restart)")
        return
    if env == "production" and config.demo_login_enabled():
        raise ConfigurationError(
            "APP_ENV=production refuses to start with passwordless demo sign-in enabled "
            "(DEMO_MODE=1). Run the hosted demo with APP_ENV=demo, or set DEMO_MODE=0.")
    if len(config.SECRET_KEY) < MIN_SECRET_LEN:
        raise ConfigurationError(
            f"APP_ENV={env} needs SECRET_KEY of at least {MIN_SECRET_LEN} characters "
            "(e.g. python -c \"import secrets; print(secrets.token_urlsafe(48))\"; "
            "on Render, render.yaml generates one)")
    if not config.COOKIE_SECURE:
        raise ConfigurationError(f"APP_ENV={env} refuses COOKIE_SECURE=0")


def secret_key() -> bytes:
    return (config.SECRET_KEY or _ephemeral_key).encode("utf-8")


# --- passwords -----------------------------------------------------------------------------
_hasher_lock = threading.Lock()
_hasher: PasswordHasher | None = None
_dummy_hash: str | None = None


def _ph() -> PasswordHasher:
    global _hasher, _dummy_hash
    with _hasher_lock:
        params = (config.ARGON2_TIME_COST, config.ARGON2_MEMORY_KIB, config.ARGON2_PARALLELISM)
        if _hasher is None or (_hasher.time_cost, _hasher.memory_cost, _hasher.parallelism) != params:
            _hasher = PasswordHasher(time_cost=params[0], memory_cost=params[1], parallelism=params[2])
            _dummy_hash = _hasher.hash(secrets.token_urlsafe(16))
        return _hasher


def hash_password(password: str) -> str:
    return _ph().hash(password)


def verify_password(stored_hash: str | None, password: str) -> bool:
    """True when `password` matches. `stored_hash=None` (no such account) still runs one
    verification, so the response time does not tell the caller the account is missing."""
    ph = _ph()
    try:
        return ph.verify(stored_hash or _dummy_hash, password) and stored_hash is not None
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


PASSWORD_RULE = f"at least {config.PASSWORD_MIN_LENGTH} characters, with a letter and a digit"


def password_problem(password: str) -> str | None:
    """The shape rule only (length, a letter, a digit). Sign-up and reset also run the
    breached-password check (src/passwords.problem)."""
    if (len(password) < config.PASSWORD_MIN_LENGTH or not re.search(r"[A-Za-z]", password)
            or not re.search(r"\d", password)):
        return f"Use a password of {PASSWORD_RULE}."
    if len(password) > 128:
        return "Use a password of at most 128 characters."
    return None


# --- access tokens (JWT, HS256 only) --------------------------------------------------------
_HEADER = {"alg": "HS256", "typ": "JWT"}


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def encode_jwt(claims: dict) -> str:
    head = _b64(json.dumps(_HEADER, separators=(",", ":")).encode())
    body = _b64(json.dumps(claims, separators=(",", ":"), sort_keys=True).encode())
    sig = hmac.new(secret_key(), f"{head}.{body}".encode("ascii"), hashlib.sha256).digest()
    return f"{head}.{body}.{_b64(sig)}"


class TokenError(ValueError):
    pass


def decode_jwt(token: str, typ: str = "access", now: float | None = None) -> dict:
    """The verified claims, or TokenError. Only HS256 with our key; `exp` and `typ` enforced."""
    try:
        head, body, sig = token.split(".")
        header = json.loads(_unb64(head))
        if header != _HEADER:
            raise TokenError("unsupported token header")
        expected = hmac.new(secret_key(), f"{head}.{body}".encode("ascii"), hashlib.sha256).digest()
        if not hmac.compare_digest(expected, _unb64(sig)):
            raise TokenError("bad signature")
        claims = json.loads(_unb64(body))
    except TokenError:
        raise
    except Exception as exc:                       # malformed base64 / JSON / shape
        raise TokenError("malformed token") from exc
    if claims.get("typ") != typ:
        raise TokenError("wrong token type")
    if float(claims.get("exp", 0)) <= (time.time() if now is None else now):
        raise TokenError("token expired")
    return claims


def access_token(user, now: float | None = None) -> str:
    t = int(time.time() if now is None else now)
    return encode_jwt({"typ": "access", "sub": user.public_id, "role": user.role, "org": user.org_id,
                       "iat": t, "exp": t + config.ACCESS_TOKEN_TTL_S, "jti": secrets.token_hex(8)})


# --- refresh tokens and keyed hashes -------------------------------------------------------
def new_refresh_token() -> str:
    return secrets.token_urlsafe(32)


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def subject_hash(identifier: str) -> str:
    """Keyed hash of a login identifier for the ledger (no personal data in an append-only log)."""
    return hmac.new(secret_key(), f"login:{identifier.strip().lower()}".encode(), hashlib.sha256).hexdigest()


# --- cookies -------------------------------------------------------------------------------
WS_BEARER_PROTOCOL = "bearer"


def websocket_bearer(connection) -> str | None:
    """A browser WebSocket can't send an Authorization header, so the Android app offers the access
    token as a second subprotocol: `Sec-WebSocket-Protocol: bearer, <token>` (never in the URL,
    which would end up in logs). The server answers with the "bearer" subprotocol only."""
    if connection.scope.get("type") != "websocket":
        return None
    offered = [p.strip() for p in (connection.headers.get("sec-websocket-protocol") or "").split(",")]
    if len(offered) == 2 and offered[0] == WS_BEARER_PROTOCOL and offered[1]:
        return offered[1]
    return None


def bearer_token(connection) -> str | None:
    """The token in an `Authorization: Bearer <token>` header (or, on a WebSocket, the "bearer"
    subprotocol), or None."""
    scheme, _, value = (connection.headers.get("authorization") or "").partition(" ")
    value = value.strip()
    if scheme.lower() == "bearer" and value:
        return value
    return websocket_bearer(connection)


def request_access_token(connection) -> str | None:
    """The access JWT a request (or WebSocket) carries: an `Authorization: Bearer` header (the
    Android app, token mode) or else the httpOnly access cookie (the web app). Both are the same
    signed, 15-minute JWT, checked the same way."""
    return bearer_token(connection) or connection.cookies.get(ACCESS_COOKIE) or None


def set_session_cookies(response, access: str, refresh: str) -> None:
    response.set_cookie(ACCESS_COOKIE, access, max_age=config.ACCESS_TOKEN_TTL_S, path=ACCESS_PATH,
                        httponly=True, secure=config.COOKIE_SECURE, samesite="strict")
    response.set_cookie(REFRESH_COOKIE, refresh, max_age=config.REFRESH_TOKEN_TTL_S, path=REFRESH_PATH,
                        httponly=True, secure=config.COOKIE_SECURE, samesite="strict")


def clear_session_cookies(response) -> None:
    response.delete_cookie(ACCESS_COOKIE, path=ACCESS_PATH, httponly=True, secure=config.COOKIE_SECURE, samesite="strict")
    response.delete_cookie(REFRESH_COOKIE, path=REFRESH_PATH, httponly=True, secure=config.COOKIE_SECURE, samesite="strict")


# --- identifiers ---------------------------------------------------------------------------
def normalise_mobile(raw: str) -> str | None:
    """An Indian mobile number as E.164 (+91 and 10 digits starting 6-9), else None."""
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if len(digits) != 10 or digits[0] not in "6789":
        return None
    return f"+91{digits}"


_EMAIL = re.compile(r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
                    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$")


def normalise_email(raw: str) -> str | None:
    """A plausible address, trimmed and lower-cased (the case-insensitive identifier), else None.
    Deliberately simple: the one-time code is what proves an address works."""
    email = (raw or "").strip().lower()
    if len(email) > 254 or not _EMAIL.match(email) or len(email.partition("@")[0]) > 64:
        return None
    return email


def normalise_employee_id(raw: str) -> str:
    return (raw or "").strip().upper()


# --- per-client login rate limit ------------------------------------------------------------
class SlidingWindow:
    """At most `limit` events per `window_s` per key (in memory, per process)."""

    def __init__(self, window_s: float = 60.0):
        self.window_s = window_s
        self.events: dict[str, deque] = {}
        self.lock = threading.Lock()

    def hit(self, key: str, limit: int, now: float | None = None) -> float:
        """Record an attempt; returns 0 when allowed, else seconds until the next one is."""
        now = time.monotonic() if now is None else now
        with self.lock:
            q = self.events.setdefault(key, deque())
            while q and now - q[0] >= self.window_s:
                q.popleft()
            if len(q) >= limit:
                return self.window_s - (now - q[0])
            q.append(now)
            if len(self.events) > 10_000:
                for k in [k for k, v in self.events.items() if not v or now - v[-1] >= self.window_s]:
                    del self.events[k]
            return 0.0

    def clear(self) -> None:
        with self.lock:
            self.events.clear()


login_limiter = SlidingWindow(60.0)


class LoginBackoff:
    """Wrong-password backoff keyed on (client, identifier), never on the account alone.

    The first `free` failures from one client for one identifier cost nothing; each further one
    makes that client wait base_s * 2**(n - free) seconds (capped at max_s) before it may try that
    identifier again. Another client -- the real user on their own device -- is unaffected, so an
    anonymous attacker who knows a staff employee id can no longer lock the staff member out.
    A successful sign-in clears the client's record. In memory, per process, bounded."""

    def __init__(self):
        self.state: dict[tuple[str, str], tuple[int, float, float]] = {}   # key -> (failures, until, last)
        self.lock = threading.Lock()

    def wait(self, client: str, identifier: str, now: float | None = None) -> float:
        now = time.monotonic() if now is None else now
        with self.lock:
            _, until, _ = self.state.get((client, identifier), (0, 0.0, 0.0))
            return max(0.0, until - now)

    def fail(self, client: str, identifier: str, *, free: int, base_s: float, max_s: float,
             now: float | None = None) -> float:
        """Record a failure; returns the delay now imposed on this client for this identifier."""
        now = time.monotonic() if now is None else now
        with self.lock:
            failures, _, last = self.state.get((client, identifier), (0, 0.0, now))
            if now - last > max_s:                   # a long quiet period forgives old failures
                failures = 0
            failures += 1
            delay = 0.0 if failures <= free else min(max_s, base_s * 2 ** (failures - free - 1))
            self.state[(client, identifier)] = (failures, now + delay, now)
            if len(self.state) > 20_000:
                for k in [k for k, (_, u, l) in self.state.items() if now - l > max_s and u <= now]:
                    del self.state[k]
            return delay

    def succeed(self, client: str, identifier: str) -> None:
        with self.lock:
            self.state.pop((client, identifier), None)

    def clear_identifier(self, identifier: str) -> None:
        """Forget every client's failures for one identifier (after a password reset)."""
        with self.lock:
            for key in [k for k in self.state if k[1] == identifier]:
                del self.state[key]

    def clear(self) -> None:
        with self.lock:
            self.state.clear()


login_backoff = LoginBackoff()
