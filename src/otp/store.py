"""One-time codes: issue, verify, throttle. Database-backed (otp_codes), so the limits hold
across restarts and across worker processes.

  * 6 digits from `secrets`, OTP_TTL_S to live (5 minutes), OTP_MAX_ATTEMPTS wrong tries (5),
    then the code is dead even if the right one is typed next (lockout until a new code);
  * the code is stored only as HMAC-SHA256 under SECRET_KEY: a leaked table cannot be brute-
    forced offline (a plain hash of a 6-digit code could, in a millisecond);
  * the email is stored only as a keyed hash (subject), never in clear;
  * a new code for the same address waits OTP_RESEND_COOLDOWN_S, and one address gets at most
    OTP_MAX_PER_EMAIL_PER_HOUR codes an hour; one client address at most OTP_MAX_PER_IP_PER_HOUR
    (in memory, per process, on top of the per-minute auth limit);
  * a used code is cleared at once (single use).

Callers issue a row for EVERY address asked about, registered or not, so cooldowns and
attempt counters behave identically and reveal nothing (src/api/routes/auth.py decides what,
if anything, is actually sent).
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from src import config, security
from src.db.models import OtpCode

PURPOSES = ("register", "reset")
HOUR = timedelta(hours=1)

ip_limiter = security.SlidingWindow(3600.0)


class Throttled(Exception):
    def __init__(self, retry_after: float):
        super().__init__(f"retry after {retry_after:.0f} s")
        self.retry_after = max(1, int(retry_after + 0.999))


@dataclass(frozen=True)
class Check:
    ok: bool
    reason: str = ""            # "" | "wrong" | "expired" | "locked" | "missing"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt: datetime) -> datetime:
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


def subject(email: str) -> str:
    """Keyed hash of the (normalised) address: the row key, never the address itself."""
    return hmac.new(security.secret_key(), f"otp-subject:{email}".encode(), hashlib.sha256).hexdigest()


def _code_hash(purpose: str, subj: str, code: str) -> str:
    return hmac.new(security.secret_key(), f"otp:{purpose}:{subj}:{code}".encode(), hashlib.sha256).hexdigest()


def limit_client(client: str) -> None:
    """Per-IP hourly cap on code requests (raises Throttled)."""
    wait = ip_limiter.hit(f"otp-ip:{client}", config.OTP_MAX_PER_IP_PER_HOUR)
    if wait:
        raise Throttled(wait)


def issue(db: Session, purpose: str, email: str, now: datetime | None = None) -> str:
    """A fresh code for (purpose, email), replacing any earlier one. Raises Throttled inside the
    resend cooldown or past the hourly cap for this address."""
    if purpose not in PURPOSES:
        raise ValueError(purpose)
    now = now or _now()
    subj = subject(email)
    row = db.query(OtpCode).filter(OtpCode.purpose == purpose, OtpCode.subject_hash == subj).first()
    if row is not None:
        since = (now - _aware(row.issued_at)).total_seconds()
        if since < config.OTP_RESEND_COOLDOWN_S:
            raise Throttled(config.OTP_RESEND_COOLDOWN_S - since)
        window_end = _aware(row.window_start) + HOUR
        if now < window_end and row.sends_in_window >= config.OTP_MAX_PER_EMAIL_PER_HOUR:
            raise Throttled((window_end - now).total_seconds())
        if now >= window_end:
            row.window_start, row.sends_in_window = now, 0
    else:
        row = OtpCode(purpose=purpose, subject_hash=subj, window_start=now, sends_in_window=0)
        db.add(row)
    code = f"{secrets.randbelow(1_000_000):06d}"
    row.code_hash = _code_hash(purpose, subj, code)
    row.issued_at = now
    row.expires_at = now + timedelta(seconds=config.OTP_TTL_S)
    row.attempts = 0
    row.sends_in_window += 1
    db.commit()
    return code


def verify(db: Session, purpose: str, email: str, code: str, now: datetime | None = None) -> Check:
    """Check (and on success consume) the code. Every wrong try counts; after OTP_MAX_ATTEMPTS
    the code is dead until a new one is issued."""
    now = now or _now()
    subj = subject(email)
    row = db.query(OtpCode).filter(OtpCode.purpose == purpose, OtpCode.subject_hash == subj).first()
    if row is None or row.code_hash is None:
        return Check(False, "missing")
    if row.attempts >= config.OTP_MAX_ATTEMPTS:
        return Check(False, "locked")
    if now > _aware(row.expires_at):
        return Check(False, "expired")
    candidate = (code or "").strip()
    if len(candidate) == 6 and candidate.isdigit() and hmac.compare_digest(
            row.code_hash, _code_hash(purpose, subj, candidate)):
        row.code_hash = None                 # single use
        row.attempts = 0
        db.commit()
        return Check(True)
    row.attempts += 1
    db.commit()
    return Check(False, "locked" if row.attempts >= config.OTP_MAX_ATTEMPTS else "wrong")
