"""Password checks for sign-up and reset: the shape rule plus a breached-password check.

    problem = passwords.problem(password, email=email)   # None when acceptable

  * the shape rule: src/security.password_problem (PASSWORD_MIN_LENGTH, a letter, a digit);
  * the password must not contain the email's local part (sunita.devi -> "sunitadevi2024");
  * breached passwords (BREACHED_PASSWORD_CHECK):
      - "local": a bundled list of the passwords that top public breach corpora and that would
        otherwise pass the shape rule (password1, qwerty123, india@123 ...), case-insensitive;
      - "hibp" (default in production): the local list, then the Pwned Passwords range API with
        k-anonymity. Only the first five hex characters of the password's SHA-1 are sent (with
        response padding); the password and its full hash never leave the server. If the API
        cannot be reached in 3 seconds the local list alone decides and a warning is logged:
        sign-up does not go down with a third-party service.
"""

from __future__ import annotations

import hashlib
import logging

import httpx

from src import config, security

log = logging.getLogger(__name__)

HIBP_RANGE = "https://api.pwnedpasswords.com/range/"
BREACHED = ("This password has appeared in a data breach, so attackers try it first. "
            "Choose a different one.")

# Lower-cased. Common breached passwords that contain a letter and a digit (the shape rule
# already rejects the all-letter and all-digit ones), including India-specific favourites.
COMMON = frozenset("""
password1 password12 password123 password1234 passw0rd p@ssw0rd p@ssword1 pass1234 pass12345
abc12345 abcd1234 abc123456 abcd12345 a1b2c3d4 a1234567 aa123456 aa12345678 1q2w3e4r 1q2w3e4r5t
1qaz2wsx 1qaz2wsx3edc qwerty12 qwerty123 qwerty1234 qwerty12345 q1w2e3r4 q1w2e3r4t5 zaq12wsx
asdf1234 asdfgh123 zxcvbnm1 iloveyou1 iloveyou12 iloveyou123 welcome1 welcome12 welcome123
welcome@123 admin123 admin1234 admin@123 administrator1 root1234 test1234 test12345 test@123
letmein1 letmein123 monkey123 dragon123 master123 sunshine1 princess1 football1 baseball1
superman1 batman123 trustno1 shadow123 michael1 jordan23 charlie1 computer1 internet1 secret123
changeme1 changeme123 default1 hello123 hello1234 hello@123 india123 india@123 india1234
bharat123 hindustan1 mumbai123 delhi123 chennai123 bangalore1 pune1234 kolkata123 hyderabad1
krishna123 krishna@123 ganesh123 ganesh@123 shivam123 jaishriram1 jaishreeram1 omsairam1
saibaba123 jaihind123 sachin123 sachin10 dhoni007 cricket123 cricket1 virat18 love1234
loveyou123 mylove123 ilovemom1 iloveindia1 qwer1234 zxcv1234 asd12345 user1234 guest1234
creditsetu1 creditsetu123 creditsetu2026 password2024 password2025 password2026 summer2024
winter2024 welcome2024 welcome2025 welcome2026 india2024 india2025 india2026 abc@1234 abc@12345
""".split())


def _hibp_breached(password: str) -> bool | None:
    digest = hashlib.sha1(password.encode("utf-8"), usedforsecurity=False).hexdigest().upper()
    prefix, suffix = digest[:5], digest[5:]
    try:
        response = httpx.get(HIBP_RANGE + prefix, timeout=3.0,
                             headers={"Add-Padding": "true", "User-Agent": "CreditSetu-password-check"})
        response.raise_for_status()
    except httpx.HTTPError as exc:
        log.warning("breached-password API unavailable (%s); using the local list only", type(exc).__name__)
        return None
    for line in response.text.splitlines():
        candidate, _, count = line.strip().partition(":")
        if candidate == suffix and count.strip().isdigit() and int(count) > 0:   # padding rows have 0
            return True
    return False


def breached(password: str) -> bool:
    if password.lower() in COMMON:
        return True
    if config.breached_password_check() == "hibp":
        return bool(_hibp_breached(password))
    return False


def problem(password: str, email: str | None = None) -> str | None:
    """Why this password is not acceptable for a new or reset password, else None."""
    shape = security.password_problem(password)
    if shape:
        return shape
    local = (email or "").partition("@")[0]
    squashed = "".join(ch for ch in local.lower() if ch.isalnum())
    if len(squashed) >= 4 and (squashed in "".join(ch for ch in password.lower() if ch.isalnum())):
        return "Do not use your email address in your password."
    if breached(password):
        return BREACHED
    return None
