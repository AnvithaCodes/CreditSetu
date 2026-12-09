"""How one-time codes reach a person (OTP_PROVIDER).

    provider = active()
    if not provider.status().available: ...answer 503 "Sign-up is unavailable on this server"
    provider.send(Delivery(to="a@b.in", kind="register", code="123456", language="hi"))

Providers:
  * console  -- prints the code to the server log. Allowed ONLY when DEMO_MODE=1 and APP_ENV is
                not production; anywhere else it reports itself unavailable. This is the only
                place a code is ever written to a log, and codes never appear in an API answer.
  * email    -- SMTP (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM). Port 465 uses
                implicit TLS, every other port STARTTLS; SMTP_TLS=off (plain text) is refused in
                production. Ten-second timeout. The message is rendered in the person's language
                (src/otp/templates.py).
  * msg91    -- documented stub for SMS through MSG91 (not implemented; always unavailable).
  * firebase -- documented stub for Firebase phone auth (not implemented; always unavailable).

A provider that is not usable says why in status().reason (an operator message for the log; the
API and the UI only ever say "Sign-up is unavailable on this server"). log_startup_status()
writes that reason as a warning when the server starts, so a misconfigured deployment is loud.
"""

from __future__ import annotations

import logging
import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from typing import Protocol

from src import config
from src.otp import templates

log = logging.getLogger("creditsetu.otp")
console_log = logging.getLogger("creditsetu.otp.console")


class DeliveryError(RuntimeError):
    """The provider could not hand the message over (network, authentication, refusal)."""


@dataclass(frozen=True)
class Delivery:
    to: str                     # the email address (lower-cased)
    kind: str                   # "register" | "reset" | "exists" (src/otp/templates.KINDS)
    code: str = ""              # empty for "exists"
    language: str | None = None


@dataclass(frozen=True)
class Status:
    available: bool
    reason: str = ""            # for operators (logs); never shown to users


class OtpProvider(Protocol):
    name: str
    channel: str                # "email" | "sms" | "console"

    def status(self) -> Status: ...

    def send(self, delivery: Delivery) -> None:
        """Hand the message over or raise DeliveryError. Never logs the code (except console)."""


def mask_email(address: str) -> str:
    """a•••@example.in -- enough for an operator to recognise a ticket, not to harvest addresses."""
    local, _, domain = (address or "").partition("@")
    return f"{local[:1]}•••@{domain}" if domain else "•••"


class ConsoleProvider:
    """Demo only: the code goes to the server log (logger creditsetu.otp.console)."""

    name = "console"
    channel = "console"

    def status(self) -> Status:
        if config.app_env() == "production":
            return Status(False, "OTP_PROVIDER=console is refused when APP_ENV=production: codes would "
                                 "be written to the log. Configure OTP_PROVIDER=email with SMTP_* settings.")
        if not config.demo_mode():
            return Status(False, "OTP_PROVIDER=console works only on a demo (DEMO_MODE=1). Configure "
                                 "OTP_PROVIDER=email with SMTP_* settings.")
        return Status(True)

    def send(self, delivery: Delivery) -> None:
        if not self.status().available:          # belt and braces: never print a code in production
            raise DeliveryError("console provider is not allowed here")
        subject, _ = templates.render(delivery.kind, delivery.language)
        if delivery.code:
            console_log.warning("[demo OTP] %s for %s: %s (expires in %d min)", delivery.kind,
                                mask_email(delivery.to), delivery.code, max(1, config.OTP_TTL_S // 60))
        else:
            console_log.warning("[demo OTP] %s for %s: %s (no code)", delivery.kind,
                                mask_email(delivery.to), subject)


class EmailProvider:
    """SMTP with STARTTLS (587 and other ports) or implicit TLS (465)."""

    name = "email"
    channel = "email"

    def __init__(self, smtp=smtplib.SMTP, smtp_ssl=smtplib.SMTP_SSL):
        self._smtp, self._smtp_ssl = smtp, smtp_ssl          # injectable for tests

    def status(self) -> Status:
        s = config.smtp_settings()
        missing = [name for name, value in (("SMTP_HOST", s["host"]), ("SMTP_FROM", s["sender"])) if not value]
        if missing:
            return Status(False, f"OTP_PROVIDER=email needs {' and '.join(missing)} (and usually SMTP_USER / "
                                 "SMTP_PASSWORD) in the environment.")
        if bool(s["user"]) != bool(s["password"]):
            return Status(False, "Set both SMTP_USER and SMTP_PASSWORD, or neither.")
        if s["tls"] not in {"starttls", "ssl", "off"}:
            return Status(False, f"SMTP_TLS must be starttls, ssl or off (got {s['tls']!r}).")
        if s["tls"] == "off" and config.app_env() == "production":
            return Status(False, "SMTP_TLS=off (plain-text SMTP) is refused when APP_ENV=production.")
        return Status(True)

    def message(self, delivery: Delivery) -> EmailMessage:
        s = config.smtp_settings()
        subject, body = templates.render(delivery.kind, delivery.language, code=delivery.code,
                                         minutes=max(1, config.OTP_TTL_S // 60))
        msg = EmailMessage()
        msg["From"] = s["sender"]
        msg["To"] = delivery.to
        msg["Subject"] = subject
        msg["Date"] = formatdate(localtime=False)
        msg["Message-ID"] = make_msgid(domain=s["sender"].rpartition("@")[2].strip("> ") or None)
        msg["Auto-Submitted"] = "auto-generated"
        msg.set_content(body)
        return msg

    def send(self, delivery: Delivery) -> None:
        status = self.status()
        if not status.available:
            raise DeliveryError(status.reason)
        s = config.smtp_settings()
        msg = self.message(delivery)
        try:
            if s["tls"] == "ssl":
                server = self._smtp_ssl(s["host"], s["port"], timeout=s["timeout"],
                                        context=ssl.create_default_context())
            else:
                server = self._smtp(s["host"], s["port"], timeout=s["timeout"])
            with server:
                if s["tls"] == "starttls":
                    server.starttls(context=ssl.create_default_context())
                if s["user"]:
                    server.login(s["user"], s["password"])
                server.send_message(msg)
        except (smtplib.SMTPException, OSError) as exc:
            # The exception text can echo the recipient but never the code (it is only in the body).
            raise DeliveryError(f"{type(exc).__name__}: {exc}") from exc


class Msg91Provider:
    """STUB -- SMS through MSG91 (https://docs.msg91.com). Not implemented.

    To implement: send POST https://control.msg91.com/api/v5/otp with an `authkey` header
    (MSG91_AUTH_KEY) and a DLT-approved template (MSG91_TEMPLATE_ID), to a VERIFIED mobile
    number. CreditSetu's identifier is the email address, so SMS would be a second channel:
    the mobile collected at sign-up is unverified and must not receive codes until it is."""

    name = "msg91"
    channel = "sms"

    def status(self) -> Status:
        return Status(False, "OTP_PROVIDER=msg91 is a documented stub and is not implemented. "
                             "Use OTP_PROVIDER=email.")

    def send(self, delivery: Delivery) -> None:
        raise DeliveryError("msg91 provider is not implemented")


class FirebaseProvider:
    """STUB -- Firebase Authentication phone sign-in. Not implemented.

    Firebase sends the SMS from the BROWSER (reCAPTCHA + signInWithPhoneNumber) and the server
    verifies the resulting ID token with the Admin SDK (FIREBASE_PROJECT_ID and a service account
    in GOOGLE_APPLICATION_CREDENTIALS). That is a different flow from "server sends a code", so it
    needs its own endpoints; this stub only reserves the name."""

    name = "firebase"
    channel = "sms"

    def status(self) -> Status:
        return Status(False, "OTP_PROVIDER=firebase is a documented stub and is not implemented. "
                             "Use OTP_PROVIDER=email.")

    def send(self, delivery: Delivery) -> None:
        raise DeliveryError("firebase provider is not implemented")


PROVIDERS = {"console": ConsoleProvider, "email": EmailProvider, "msg91": Msg91Provider,
             "firebase": FirebaseProvider}


class _Unknown:
    channel = "email"

    def __init__(self, name: str):
        self.name = name

    def status(self) -> Status:
        return Status(False, f"OTP_PROVIDER={self.name!r} is not one of {', '.join(PROVIDERS)}.")

    def send(self, delivery: Delivery) -> None:
        raise DeliveryError("unknown provider")


_override: OtpProvider | None = None


def active() -> OtpProvider:
    """The provider OTP_PROVIDER names (tests may install one with use())."""
    if _override is not None:
        return _override
    name = config.otp_provider_name()
    cls = PROVIDERS.get(name)
    return cls() if cls else _Unknown(name)


def use(provider: OtpProvider | None) -> None:
    """Install a provider instance (tests), or None to go back to OTP_PROVIDER."""
    global _override
    _override = provider


def log_startup_status() -> Status:
    """One clear line at start-up: which provider delivers codes, or why sign-up is unavailable."""
    provider = active()
    status = provider.status()
    if not status.available:
        log.warning("Sign-up and password reset are UNAVAILABLE on this server: %s", status.reason)
    elif provider.name == "console":
        log.warning("OTP_PROVIDER=console: sign-up codes are printed to this log (demo only).")
    else:
        log.info("One-time codes are sent by %s.", provider.name)
    return status
