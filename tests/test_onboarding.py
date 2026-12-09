"""Email onboarding: one-time codes over a real SMTP conversation (a local aiosmtpd server),
the code rules (6 digits, hashed, 5 minutes, 5 tries, resend cooldown, per-address and
per-client limits), no code in any answer or log, no reveal of which addresses are registered,
"Forgot password", the providers (console refused in production, SMTP TLS modes), the
email-identity migration, and the breached-password check."""
from __future__ import annotations

import email as email_lib
import email.policy
import logging
import re
import socket
import threading
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine, inspect, text

from src import config, passwords
from src.db.models import OtpCode, RefreshToken, User
from src.otp import providers as otp_providers
from src.otp import store as otp_store
from src.otp import templates

aiosmtpd = pytest.importorskip("aiosmtpd")
from aiosmtpd.controller import Controller  # noqa: E402

PW = "Kite-river-42"


# --- a local SMTP server ------------------------------------------------------------------------
class _Inbox:
    def __init__(self):
        self.messages: list[email_lib.message.Message] = []
        self.event = threading.Event()

    async def handle_DATA(self, server, session, envelope):
        self.messages.append(email_lib.message_from_bytes(envelope.content, policy=email.policy.default))
        self.event.set()
        return "250 Message accepted for delivery"

    def to(self, address):
        return [m for m in self.messages if m["To"] == address]

    def code_in(self, message) -> str | None:
        found = re.search(r"\b(\d{6})\b", _body(message))
        return found.group(1) if found else None


def _body(message) -> str:
    return message.get_body(("plain",)).get_content()


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture()
def smtp(client, monkeypatch):
    """The real email provider talking to a local SMTP server (plain text: SMTP_TLS=off is
    allowed outside production precisely for this)."""
    inbox = _Inbox()
    port = _free_port()
    controller = Controller(inbox, hostname="127.0.0.1", port=port)
    controller.start()
    monkeypatch.setenv("OTP_PROVIDER", "email")
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("SMTP_HOST", "127.0.0.1")
    monkeypatch.setenv("SMTP_PORT", str(port))
    monkeypatch.setenv("SMTP_FROM", "CreditSetu <no-reply@creditsetu.test>")
    monkeypatch.setenv("SMTP_TLS", "off")
    monkeypatch.delenv("SMTP_USER", raising=False)
    monkeypatch.delenv("SMTP_PASSWORD", raising=False)
    otp_providers.use(None)                       # use OTP_PROVIDER, not the in-memory outbox
    yield inbox
    controller.stop()


def _ask(client, address, purpose="register", language=None):
    body = {"email": address, "purpose": purpose}
    if language:
        body["language"] = language
    return client.post("/api/auth/otp", json=body)


def _sign_up(client, address, code, password=PW, **extra):
    return client.post("/api/auth/register", json={"email": address, "otp": code, "name": "Kavya Rao",
                                                  "password": password, **extra})


# --- sending -------------------------------------------------------------------------------------
def test_the_code_arrives_by_smtp_and_is_never_in_the_answer_or_a_log(client, smtp, caplog):
    caplog.set_level(logging.DEBUG)
    client.cookies.clear()
    r = _ask(client, "Kavya.Rao@Example.IN", language="ta")
    assert r.status_code == 200
    assert r.json() == {"sent": True, "expires_in": 300, "resend_after": config.OTP_RESEND_COOLDOWN_S}
    [message] = smtp.to("kavya.rao@example.in")                  # normalised address
    assert message["Subject"] == templates.TEMPLATES["ta"]["register"][0]
    assert "no-reply@creditsetu.test" in message["From"]
    code = smtp.code_in(message)
    assert code and code not in r.text
    assert code not in caplog.text                                # the email provider never logs it
    # The code proves the address; the account signs in with any letter case.
    made = _sign_up(client, "kavya.rao@example.in", code, mobile="")
    assert made.status_code == 201 and made.json()["email"] == "k•••@example.in" and made.json()["mobile"] is None
    client.cookies.clear()
    assert client.post("/api/auth/login", json={"email": "KAVYA.RAO@example.in", "password": PW}).status_code == 200
    db = client.session_factory()
    try:
        stored = db.query(OtpCode).one()
        assert stored.code_hash is None                           # single use
        assert "kavya" not in stored.subject_hash                 # the address is not stored
    finally:
        db.close()


def test_every_locale_has_the_code_the_expiry_and_ignore_if_not_you():
    assert set(templates.LOCALES) == {"en", "hi", "hing", "kn", "mr", "ta", "te"}
    for locale, kinds in templates.TEMPLATES.items():
        assert set(kinds) == set(templates.KINDS), locale
        for kind in ("register", "reset"):
            subject, body = templates.render(kind, locale, code="482913", minutes=5)
            assert subject.strip() and "482913" in body and "5" in body, (locale, kind)
        _, notice = templates.render("exists", locale)
        assert "{" not in notice and not re.search(r"\d{6}", notice), locale
    assert templates.render("register", "xx", code="1")[0] == templates.TEMPLATES["en"]["register"][0]


# --- the code rules ------------------------------------------------------------------------------
def test_a_wrong_code_fails_and_the_right_one_still_works(client, smtp):
    client.cookies.clear()
    _ask(client, "wrong@example.in")
    code = smtp.code_in(smtp.to("wrong@example.in")[0])
    wrong = f"{(int(code) + 1) % 1_000_000:06d}"
    r = _sign_up(client, "wrong@example.in", wrong)
    assert r.status_code == 422 and r.json()["detail"] == "That code is wrong or has expired; ask for a new one"
    assert _sign_up(client, "wrong@example.in", code).status_code == 201
    assert _sign_up(client, "wrong@example.in", code).status_code == 422          # used once only


def test_a_code_expires_after_five_minutes(client, smtp, monkeypatch):
    client.cookies.clear()
    _ask(client, "late@example.in")
    code = smtp.code_in(smtp.to("late@example.in")[0])
    later = datetime.now(timezone.utc) + timedelta(seconds=config.OTP_TTL_S + 1)
    monkeypatch.setattr(otp_store, "_now", lambda: later)
    r = _sign_up(client, "late@example.in", code)
    assert r.status_code == 422 and "expired" in r.json()["detail"]


def test_five_wrong_codes_lock_the_code_until_a_new_one(client, smtp, monkeypatch):
    client.cookies.clear()
    monkeypatch.setattr(config, "LOGIN_RATE_PER_MIN", 1000)
    _ask(client, "guess@example.in")
    code = smtp.code_in(smtp.to("guess@example.in")[0])
    wrong = f"{(int(code) + 1) % 1_000_000:06d}"
    details = [_sign_up(client, "guess@example.in", wrong).json()["detail"] for _ in range(config.OTP_MAX_ATTEMPTS)]
    assert details[-1] == "Too many wrong codes; ask for a new one"
    r = _sign_up(client, "guess@example.in", code)                 # the right code is dead now
    assert r.status_code == 422 and r.json()["detail"] == "Too many wrong codes; ask for a new one"
    monkeypatch.setattr(config, "OTP_RESEND_COOLDOWN_S", 0)
    assert _ask(client, "guess@example.in").status_code == 200
    fresh = smtp.code_in(smtp.to("guess@example.in")[-1])
    assert _sign_up(client, "guess@example.in", fresh).status_code == 201


def test_resend_cooldown_and_hourly_caps_per_address_and_per_client(client, smtp, monkeypatch):
    client.cookies.clear()
    monkeypatch.setattr(config, "LOGIN_RATE_PER_MIN", 1000)
    assert _ask(client, "again@example.in").status_code == 200
    again = _ask(client, "again@example.in")
    assert again.status_code == 429 and 1 <= int(again.headers["Retry-After"]) <= config.OTP_RESEND_COOLDOWN_S
    assert len(smtp.to("again@example.in")) == 1

    monkeypatch.setattr(config, "OTP_RESEND_COOLDOWN_S", 0)
    statuses = [_ask(client, "cap@example.in").status_code for _ in range(config.OTP_MAX_PER_EMAIL_PER_HOUR + 1)]
    assert statuses[:-1] == [200] * config.OTP_MAX_PER_EMAIL_PER_HOUR and statuses[-1] == 429

    otp_store.ip_limiter.clear()
    monkeypatch.setattr(config, "OTP_MAX_PER_IP_PER_HOUR", 3)
    statuses = [_ask(client, f"ip{i}@example.in").status_code for i in range(4)]
    assert statuses == [200, 200, 200, 429]


# --- no reveal -----------------------------------------------------------------------------------
def test_answers_do_not_reveal_whether_an_address_is_registered(client, smtp, monkeypatch):
    client.cookies.clear()
    monkeypatch.setattr(config, "LOGIN_RATE_PER_MIN", 1000)
    _ask(client, "taken@example.in")
    assert _sign_up(client, "taken@example.in", smtp.code_in(smtp.to("taken@example.in")[0])).status_code == 201
    client.cookies.clear()
    monkeypatch.setattr(config, "OTP_RESEND_COOLDOWN_S", 0)

    known, unknown = _ask(client, "taken@example.in"), _ask(client, "free@example.in")
    assert (known.status_code, known.json()) == (unknown.status_code, unknown.json())
    notice = smtp.to("taken@example.in")[-1]                     # the owner learns, nobody else
    assert notice["Subject"] == templates.TEMPLATES["en"]["exists"][0] and smtp.code_in(notice) is None
    guess = _sign_up(client, "taken@example.in", "123456")
    assert guess.status_code == 422 and guess.json()["detail"] == "That code is wrong or has expired; ask for a new one"

    count = len(smtp.messages)
    known, unknown = _ask(client, "taken@example.in", "reset"), _ask(client, "nobody@example.in", "reset")
    assert (known.status_code, known.json()) == (unknown.status_code, unknown.json())
    assert len(smtp.messages) == count + 1 and smtp.messages[-1]["To"] == "taken@example.in"
    bad = client.post("/api/auth/password/reset", json={"email": "nobody@example.in", "otp": "123456", "password": PW})
    assert bad.status_code == 422 and bad.json()["detail"] == "That code is wrong or has expired; ask for a new one"


# --- forgot password -----------------------------------------------------------------------------
def test_forgot_password_sets_a_new_password_and_ends_other_sessions(client, smtp, monkeypatch):
    client.cookies.clear()
    monkeypatch.setattr(config, "LOGIN_RATE_PER_MIN", 1000)
    _ask(client, "forgot@example.in")
    made = _sign_up(client, "forgot@example.in", smtp.code_in(smtp.to("forgot@example.in")[0]))
    assert made.status_code == 201
    client.cookies.clear()

    assert _ask(client, "Forgot@Example.in", "reset", language="hi").status_code == 200
    message = smtp.to("forgot@example.in")[-1]
    assert message["Subject"] == templates.TEMPLATES["hi"]["reset"][0]
    code = smtp.code_in(message)
    weak = client.post("/api/auth/password/reset", json={"email": "forgot@example.in", "otp": code,
                                                         "password": "qwerty123"})
    assert weak.status_code == 422 and "breach" in weak.json()["detail"]          # the code survives a typo
    done = client.post("/api/auth/password/reset", json={"email": "forgot@example.in", "otp": code,
                                                         "password": "New-lantern-77"})
    assert done.status_code == 200 and done.json()["email"] == "f•••@example.in"
    client.cookies.clear()
    assert client.post("/api/auth/login", json={"email": "forgot@example.in", "password": PW}).status_code == 401
    assert client.post("/api/auth/login", json={"email": "forgot@example.in",
                                                "password": "New-lantern-77"}).status_code == 200
    db = client.session_factory()
    try:
        user = db.query(User).filter(User.email == "forgot@example.in").one()
        tokens = db.query(RefreshToken).filter(RefreshToken.user_id == user.id).all()
        assert sum(t.revoked_at is None for t in tokens) == 2     # the reset session and the new sign-in
    finally:
        db.close()


def test_staff_accounts_cannot_be_reset_by_email(client, smtp):
    client.cookies.clear()
    db = client.session_factory()
    try:
        staff = db.query(User).filter(User.role == "officer").first()
        staff.email = "Officer.One@Bank.example"
        db.commit()
        address = staff.email
    finally:
        db.close()
    assert address == "officer.one@bank.example"                 # stored lower-cased
    assert _ask(client, address, "reset").status_code == 200
    assert smtp.to(address) == []
    r = client.post("/api/auth/password/reset", json={"email": address, "otp": "123456", "password": PW})
    assert r.status_code == 422


# --- providers -----------------------------------------------------------------------------------
def test_the_console_provider_prints_the_code_on_a_demo_only(client, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    client.cookies.clear()
    otp_providers.use(None)
    monkeypatch.setenv("OTP_PROVIDER", "console")
    monkeypatch.setenv("DEMO_MODE", "1")
    monkeypatch.setenv("READ_ONLY", "0")
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "0")
    monkeypatch.setenv("APP_ENV", "development")
    r = _ask(client, "demo@example.in")
    assert r.status_code == 200 and not re.search(r"\d{6}", r.text)
    [line] = [rec.getMessage() for rec in caplog.records if rec.name == "creditsetu.otp.console"]
    assert "d•••@example.in" in line and "demo@example.in" not in line
    assert _sign_up(client, "demo@example.in", re.search(r": (\d{6}) ", line).group(1)).status_code == 201


def test_the_console_provider_is_refused_in_production(client, monkeypatch, caplog):
    client.cookies.clear()
    otp_providers.use(None)
    monkeypatch.setenv("OTP_PROVIDER", "console")
    monkeypatch.setenv("DEMO_MODE", "1")
    monkeypatch.setenv("READ_ONLY", "0")
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "0")
    monkeypatch.setenv("APP_ENV", "production")
    status = client.get("/api/auth/otp/status").json()
    assert status["available"] is False
    r = _ask(client, "prod@example.in")
    assert r.status_code == 503 and r.json()["detail"] == "Sign-up is unavailable on this server"
    with pytest.raises(otp_providers.DeliveryError):
        otp_providers.ConsoleProvider().send(otp_providers.Delivery("prod@example.in", "register", "123456"))
    caplog.set_level(logging.WARNING)
    assert otp_providers.log_startup_status().available is False
    assert "UNAVAILABLE" in caplog.text and "APP_ENV=production" in caplog.text


def test_an_unconfigured_server_says_sign_up_is_unavailable(client, monkeypatch, caplog):
    client.cookies.clear()
    otp_providers.use(None)
    monkeypatch.setenv("OTP_PROVIDER", "email")
    for name in ("SMTP_HOST", "SMTP_FROM", "SMTP_USER", "SMTP_PASSWORD"):
        monkeypatch.delenv(name, raising=False)
    assert client.get("/api/auth/otp/status").json() == {"available": False, "channel": "email",
                                                          "read_only": config.read_only()}
    assert _ask(client, "x@example.in").json()["detail"] == "Sign-up is unavailable on this server"
    assert _ask(client, "x@example.in", "reset").json()["detail"] == "Password reset is unavailable on this server"
    assert _sign_up(client, "x@example.in", "123456").status_code == 503
    caplog.set_level(logging.WARNING)
    otp_providers.log_startup_status()
    assert "SMTP_HOST" in caplog.text and "SMTP_FROM" in caplog.text
    for stub in ("msg91", "firebase"):
        monkeypatch.setenv("OTP_PROVIDER", stub)
        assert otp_providers.active().status().available is False


def test_a_failed_delivery_is_logged_without_the_code(client, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    client.cookies.clear()
    otp_providers.use(None)
    monkeypatch.setenv("OTP_PROVIDER", "email")
    monkeypatch.setenv("SMTP_HOST", "127.0.0.1")
    monkeypatch.setenv("SMTP_PORT", str(_free_port()))          # nothing listens there
    monkeypatch.setenv("SMTP_FROM", "no-reply@creditsetu.test")
    monkeypatch.setenv("SMTP_TLS", "off")
    issued = []
    real_issue = otp_store.issue
    monkeypatch.setattr(otp_store, "issue", lambda *a, **k: issued.append(real_issue(*a, **k)) or issued[-1])
    r = _ask(client, "down@example.in")
    assert r.status_code == 200                                   # same answer: delivery is after it
    assert "failed" in caplog.text and "d•••@example.in" in caplog.text
    assert issued and issued[0] not in caplog.text and "down@example.in" not in caplog.text


class _FakeSMTP:
    calls: list = []

    def __init__(self, host, port, timeout=None, context=None):
        _FakeSMTP.calls.append(("connect", type(self).__name__, port, timeout))

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def starttls(self, context=None):
        _FakeSMTP.calls.append(("starttls",))

    def login(self, user, password):
        _FakeSMTP.calls.append(("login", user))

    def send_message(self, message):
        _FakeSMTP.calls.append(("send", message["To"]))


class _FakeSSL(_FakeSMTP):
    pass


@pytest.mark.parametrize("port,expected", [(587, ["connect", "starttls", "login", "send"]),
                                           (465, ["connect", "login", "send"])])
def test_smtp_uses_starttls_on_587_and_ssl_on_465(monkeypatch, port, expected):
    monkeypatch.setenv("SMTP_HOST", "smtp.example.in")
    monkeypatch.setenv("SMTP_PORT", str(port))
    monkeypatch.setenv("SMTP_USER", "mailer")
    monkeypatch.setenv("SMTP_PASSWORD", "app-password")
    monkeypatch.setenv("SMTP_FROM", "no-reply@example.in")
    monkeypatch.delenv("SMTP_TLS", raising=False)
    _FakeSMTP.calls = []
    otp_providers.EmailProvider(smtp=_FakeSMTP, smtp_ssl=_FakeSSL).send(
        otp_providers.Delivery("a@example.in", "register", "123456", "en"))
    assert [c[0] for c in _FakeSMTP.calls] == expected
    assert _FakeSMTP.calls[0][1] == ("_FakeSSL" if port == 465 else "_FakeSMTP") and _FakeSMTP.calls[0][3] == 10.0


def test_plain_text_smtp_is_refused_in_production(monkeypatch):
    monkeypatch.setenv("SMTP_HOST", "smtp.example.in")
    monkeypatch.setenv("SMTP_FROM", "no-reply@example.in")
    monkeypatch.setenv("SMTP_TLS", "off")
    monkeypatch.setenv("APP_ENV", "production")
    assert otp_providers.EmailProvider().status().available is False


# --- the email-identity migration ----------------------------------------------------------------
def _legacy_users_db(path):
    engine = create_engine(f"sqlite:///{path}")
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE users (id INTEGER PRIMARY KEY, public_id VARCHAR(26) UNIQUE NOT NULL, "
                          "role VARCHAR(16) NOT NULL, display_name VARCHAR(128) NOT NULL, email VARCHAR(254) UNIQUE, "
                          "phone VARCHAR(16) UNIQUE, employee_id VARCHAR(32) UNIQUE, password_hash VARCHAR(255) NOT NULL, "
                          "org_id VARCHAR(26), language VARCHAR(8), assistant_opt_in BOOLEAN, created_at DATETIME NOT NULL, "
                          "last_login DATETIME, failed_logins INTEGER NOT NULL, locked_until DATETIME)"))
    return engine


def _add_user(engine, uid, email):
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO users (id, public_id, role, display_name, email, password_hash, created_at, "
                          "failed_logins) VALUES (:id, :pid, 'applicant', 'X', :email, 'h', '2026-01-01', 0)"),
                     {"id": uid, "pid": f"{uid:026d}", "email": email})


def test_the_migration_lowercases_emails_adds_the_index_and_is_idempotent(tmp_path):
    from src.db.session import init_db
    engine = _legacy_users_db(tmp_path / "old.db")
    _add_user(engine, 1, "  Asha@Example.IN ")
    _add_user(engine, 2, None)
    init_db(engine)
    init_db(engine)                                            # a second start changes nothing
    columns = {c["name"] for c in inspect(engine).get_columns("users")}
    assert "contact_mobile" in columns
    with engine.begin() as conn:                               # expression indexes do not reflect
        sql = conn.execute(text("SELECT sql FROM sqlite_master WHERE name = 'ux_users_email_lower'")).scalar()
        assert sql and "unique" in sql.lower() and "lower(email)" in sql.replace(" ", "").lower()
        assert conn.execute(text("SELECT email FROM users WHERE id = 1")).scalar() == "asha@example.in"
    with pytest.raises(Exception):                             # a case variant cannot slip in, even raw
        _add_user(engine, 3, "ASHA@example.in")


def test_the_migration_stops_on_emails_that_differ_only_in_case(tmp_path):
    from src.db.accounts import EmailCollisionError, ensure_email_identity
    engine = _legacy_users_db(tmp_path / "clash.db")
    _add_user(engine, 1, "ravi@example.in")
    _add_user(engine, 2, "Ravi@Example.in")
    with pytest.raises(EmailCollisionError):
        ensure_email_identity(engine)
    with engine.begin() as conn:                               # nothing was rewritten
        assert conn.execute(text("SELECT email FROM users WHERE id = 2")).scalar() == "Ravi@Example.in"


# --- passwords -----------------------------------------------------------------------------------
def test_breached_passwords_are_refused(monkeypatch):
    assert passwords.problem("Password123") == passwords.BREACHED
    assert passwords.problem("sunita2024x", email="sunita@example.in") == "Do not use your email address in your password."
    assert passwords.problem("Kite-river-42") is None

    import hashlib
    leaked = "Monsoon-ledger-9"
    suffix = hashlib.sha1(leaked.encode()).hexdigest().upper()[5:]
    seen = {}

    class _Answer:
        text = f"0000000000000000000000000000000000A:0\r\n{suffix}:17\r\n"

        def raise_for_status(self):
            return None

    def fake_get(url, **kwargs):
        seen["url"], seen["headers"] = url, kwargs.get("headers", {})
        return _Answer()

    monkeypatch.setenv("BREACHED_PASSWORD_CHECK", "hibp")
    monkeypatch.setattr(passwords.httpx, "get", fake_get)
    assert passwords.problem(leaked) == passwords.BREACHED
    assert seen["url"].endswith("/range/" + hashlib.sha1(leaked.encode()).hexdigest().upper()[:5])
    assert leaked not in seen["url"] and seen["headers"].get("Add-Padding") == "true"

    def unreachable(url, **kwargs):
        raise passwords.httpx.ConnectError("offline")

    monkeypatch.setattr(passwords.httpx, "get", unreachable)
    assert passwords.problem("Kite-river-42") is None           # the local list alone decides
