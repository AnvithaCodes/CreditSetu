"""
CreditSetu -- Central Configuration

Loads from .env (or environment variables). All modules import from here.
Never hardcode paths, thresholds, or DB URLs in module files.
"""

import os
from pathlib import Path
from dotenv import load_dotenv

# Load .env from project root (works from any working directory)
_PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(_PROJECT_ROOT / ".env")

# --- Paths ---
PROJECT_ROOT = _PROJECT_ROOT
SRC_DIR      = _PROJECT_ROOT / "src"
DATA_DIR     = _PROJECT_ROOT / "data"
MODELS_DIR   = _PROJECT_ROOT / "models"
OUTPUTS_DIR  = _PROJECT_ROOT / "outputs"         # results.json, audit reports
PLOTS_DIR    = _PROJECT_ROOT / "research_plots"  # figures for the report/paper
FRONTEND_DIST = _PROJECT_ROOT / "frontend" / "dist"

# Ensure output directories exist at import time
for _d in (MODELS_DIR, OUTPUTS_DIR, DATA_DIR, PLOTS_DIR):
    _d.mkdir(exist_ok=True)

# --- Database ---
DATABASE_URL: str = os.getenv("DATABASE_URL", f"sqlite:///{_PROJECT_ROOT / 'creditsetu.db'}")

# --- Model ---
MODEL_PATH: Path = _PROJECT_ROOT / os.getenv("MODEL_PATH", "models/creditsetu_model.joblib")
RESULTS_PATH: Path = OUTPUTS_DIR / "results.json"

# --- Synthetic world used for the served model and the headline experiments ---
# Locked before the final experiments were run (deep-dive Section 12). "medium" is the
# primary signal setting; weak/strong are reported as the RQ2 sensitivity analysis.
SIGNAL_STRENGTH: str = os.getenv("SIGNAL_STRENGTH", "medium")
GENERATOR_PRESET = dict(
    window_days=1460,       # 48-month application window (see generator docstring for why)
    temporal_drift=0.125,   # log-odds/year worsening (~2 pts of default rate per year)
    seasonality=0.15,       # annual cycle amplitude (log-odds), peak repayment mid-November
    covariate_drift=0.075,  # digital engagement / transaction frequency rise 7.5% of range/year
)
# --- Monitoring (stated before it is shown; README "Research lab") ---
# Calibration-by-quarter alert: a quarter whose mean predicted P(repay) differs from the
# observed repayment rate by more than this (absolute, in probability) raises a drift alert.
# 0.03 is about 2.5 standard errors of a quarter's observed rate at ~1,200 applicants, so a
# quarter over the line is unlikely to be sampling noise alone.
DRIFT_ALERT_GAP: float = float(os.getenv("DRIFT_ALERT_GAP", "0.03"))
TRAIN_N: int = int(os.getenv("TRAIN_N", "20000"))
TRAIN_SEED: int = int(os.getenv("TRAIN_SEED", "42"))

# --- Decision policy ---
# Thresholds are ILLUSTRATIVE (deep-dive Section 10.4): by default they are derived from
# the training out-of-fold score distribution as quantiles (see decision.py) and stored in
# the model bundle. Set these env vars only to override them for a sensitivity run.
APPROVE_QUANTILE: float = float(os.getenv("APPROVE_QUANTILE", "0.40"))   # bottom 40% not approved
REFER_QUANTILE:   float = float(os.getenv("REFER_QUANTILE", "0.20"))     # bottom 20% rejected
APPROVE_THRESHOLD_OVERRIDE = os.getenv("APPROVE_THRESHOLD")
REFER_THRESHOLD_OVERRIDE   = os.getenv("REFER_THRESHOLD")

# --- API ---
API_HOST:  str  = os.getenv("API_HOST", "0.0.0.0")
API_PORT:  int  = int(os.getenv("API_PORT", "8000"))
DEBUG:     bool = os.getenv("DEBUG", "true").lower() == "true"
# https://localhost is the Android app (Capacitor serves its WebView from that origin; it calls
# the API with Authorization: Bearer, never cookies). An env CORS_ORIGINS replaces the whole list.
APP_ORIGIN = "https://localhost"
CORS_ORIGINS = [o.strip() for o in os.getenv(
    "CORS_ORIGINS", f"http://localhost:5173,http://127.0.0.1:5173,{APP_ORIGIN}").split(",") if o.strip()]

# --- Live stream simulator (src/simulator.py) ---
# LIVE_SIM=1 enables POST /api/sim/start|stop, which feed seeded synthetic applicants through
# the real scoring path into the OPERATIONAL database, tagged source='simulation'. Off by
# default; GET /api/sim/status always answers. Read at call time (not frozen at import) so a
# deployment can flip it without code changes and tests can monkeypatch it. Simulated rows
# never feed experiments or research claims (those read outputs/results.json only).
LIVE_SIM_ENV = "LIVE_SIM"


def live_sim_enabled() -> bool:
    return os.getenv(LIVE_SIM_ENV, "0").strip() == "1"


# --- Accounts and sessions (slice 23) ---
# APP_ENV: "development" (default), "demo" (the hosted public demo or sandbox: synthetic data,
# DEMO_MODE allowed) or "production" (a lender's own data). Both public settings refuse to start
# without a strong SECRET_KEY and Secure cookies (src/security.check_production_config, at
# start-up); production also refuses DEMO_MODE and hides the API docs. In development a missing
# key is replaced by a random one per process (sessions end on restart) and a warning is logged.
APP_ENV: str = os.getenv("APP_ENV", "development").strip().lower()
SECRET_KEY: str = os.getenv("SECRET_KEY", "")
ACCESS_TOKEN_TTL_S = int(os.getenv("ACCESS_TOKEN_TTL_S", str(15 * 60)))          # 15 minutes
REFRESH_TOKEN_TTL_S = int(os.getenv("REFRESH_TOKEN_TTL_S", str(7 * 24 * 3600)))  # 7 days
# Cookies are Secure (HTTPS only; browsers also accept them on http://localhost). Set 0 only
# for a plain-HTTP test client.
COOKIE_SECURE: bool = os.getenv("COOKIE_SECURE", "1").strip() != "0"
# Brute force: lock an account after this many failures in a row, for this long; and limit
# login attempts per client address per minute.
# Wrong passwords are throttled per (client, identifier): LOGIN_MAX_FAILURES free tries, then that
# client waits LOGIN_BACKOFF_BASE_S, 2x, 4x ... seconds (at most LOGIN_LOCK_S) before trying that
# identifier again. Accounts are never locked for everyone (src/security.LoginBackoff).
LOGIN_MAX_FAILURES = int(os.getenv("LOGIN_MAX_FAILURES", "5"))
LOGIN_LOCK_S = int(os.getenv("LOGIN_LOCK_S", str(15 * 60)))
LOGIN_BACKOFF_BASE_S = float(os.getenv("LOGIN_BACKOFF_BASE_S", "2"))
LOGIN_RATE_PER_MIN = int(os.getenv("LOGIN_RATE_PER_MIN", "10"))
def app_env() -> str:
    """APP_ENV read at call time (tests and the OTP provider check flip it)."""
    return os.getenv("APP_ENV", "development").strip().lower()


# --- One-time codes for sign-up and password reset (src/otp/) ---
# OTP_PROVIDER picks how codes travel: "email" (SMTP, below), "console" (printed to the server
# log; only when DEMO_MODE=1 and APP_ENV is not production), or the documented, not yet
# implemented "msg91" / "firebase" SMS stubs. Unset: "console" on a non-production demo,
# otherwise "email". A provider that is not configured makes sign-up answer 503 ("Sign-up is
# unavailable on this server") and logs a warning at start-up; it never fails silently.
def otp_provider_name() -> str:
    default = "console" if demo_mode() and app_env() != "production" else "email"
    return os.getenv("OTP_PROVIDER", default).strip().lower() or default


OTP_TTL_S = int(os.getenv("OTP_TTL_S", "300"))                       # a code lives 5 minutes
OTP_MAX_ATTEMPTS = int(os.getenv("OTP_MAX_ATTEMPTS", "5"))           # wrong tries before it is dead
OTP_RESEND_COOLDOWN_S = int(os.getenv("OTP_RESEND_COOLDOWN_S", "60"))
OTP_MAX_PER_EMAIL_PER_HOUR = int(os.getenv("OTP_MAX_PER_EMAIL_PER_HOUR", "5"))
OTP_MAX_PER_IP_PER_HOUR = int(os.getenv("OTP_MAX_PER_IP_PER_HOUR", "20"))


# SMTP for OTP_PROVIDER=email. Port 465 uses implicit TLS (SMTP_SSL); any other port uses
# STARTTLS (587 is the norm). SMTP_TLS=off sends in clear text and is refused in production;
# it exists for a local test server (tests/test_onboarding.py, MailHog). 10-second timeout.
def smtp_settings() -> dict:
    port = int(os.getenv("SMTP_PORT", "587") or "587")
    tls = os.getenv("SMTP_TLS", "").strip().lower() or ("ssl" if port == 465 else "starttls")
    return {"host": os.getenv("SMTP_HOST", "").strip(), "port": port,
            "user": os.getenv("SMTP_USER", "").strip(), "password": os.getenv("SMTP_PASSWORD", ""),
            "sender": os.getenv("SMTP_FROM", "").strip(), "tls": tls, "timeout": 10.0}


# Passwords: minimum length, and a breached-password check. "local" checks a bundled list of
# the most common leaked passwords; "hibp" also asks the Pwned Passwords range API
# (k-anonymity: only the first 5 hex characters of the password's SHA-1 leave the server) and
# falls back to the local list if it cannot be reached. Default: hibp in production.
PASSWORD_MIN_LENGTH = int(os.getenv("PASSWORD_MIN_LENGTH", "8"))


def breached_password_check() -> str:
    mode = os.getenv("BREACHED_PASSWORD_CHECK", "hibp" if app_env() == "production" else "local").strip().lower()
    return mode if mode in {"hibp", "local"} else "local"
# "Try demo": POST /api/auth/demo-login signs in the seeded demo users (Asha, Rohan, Meera) for
# judges. On by default outside production and in DEMO_MODE.
def demo_login_enabled() -> bool:
    """Passwordless "Try demo" sign-in exists ONLY on the public demo (DEMO_MODE=1). It is not
    enabled merely because APP_ENV is not production; DEMO_LOGIN=0 can still switch it off on a
    demo, but no setting switches it on without DEMO_MODE. Production refuses to start with it on
    (security.check_production_config)."""
    return os.getenv("DEMO_MODE", "0").strip() == "1" and os.getenv("DEMO_LOGIN", "1").strip() != "0"


# argon2id cost (OWASP 2024 floor is m=19 MiB, t=2; these defaults are stronger). Tests lower it.
ARGON2_TIME_COST = int(os.getenv("ARGON2_TIME_COST", "3"))
ARGON2_MEMORY_KIB = int(os.getenv("ARGON2_MEMORY_KIB", str(64 * 1024)))
ARGON2_PARALLELISM = int(os.getenv("ARGON2_PARALLELISM", "2"))
# The organisation new applicants apply to (and the demo staff work for).
DEFAULT_ORG_NAME = os.getenv("DEFAULT_ORG_NAME", "CreditSetu Demo Lender")


# --- Public demo (slice 20) ---
# DEMO_MODE=1: the deployment is a public demo. POST /api/demo/reset exists (re-seeds the 12
# demo applicants), every request is rate-limited per client, and the API is READ-ONLY by
# default: writes answer 403 except the side-effect-free ones in READ_ONLY_ALLOWED. Read at
# call time (tests flip them).
def demo_mode() -> bool:
    return os.getenv("DEMO_MODE", "0").strip() == "1"


def read_only() -> bool:
    return os.getenv("READ_ONLY", "1" if demo_mode() else "0").strip() == "1"


def rate_limit_per_min() -> int:
    return int(os.getenv("RATE_LIMIT_PER_MIN", "120" if demo_mode() else "0"))


DEMO_RESET_COOLDOWN_S = float(os.getenv("DEMO_RESET_COOLDOWN_S", "30"))
# Writes that change nothing stored: a what-if re-score, speech synthesis / recognition,
# and the demo reset itself (which only restores the seeded state).
READ_ONLY_ALLOWED = ("/api/whatif", "/api/voice/tts", "/api/voice/asr", "/api/platform/translation", "/api/demo/reset",
                     # Stateless research exploration: the 3-D surface and feature-space projections
                     # read the frozen model and save nothing.
                     "/api/platform/observatory/explore", "/api/platform/feature-space",
                     # Regulatory chat is evidence retrieval. In read-only mode src/platform_app/
                     # legal_chat.ask never persists a conversation (it returns conversation_id null).
                     "/api/platform/legal/chat/ask",
                     # Setu Copilot answers about the signed-in applicant's own result. In read-only
                     # mode src/assistant/router.chat_stream stores no conversation or message, and
                     # the one writing tool (request human review) declines.
                     "/api/assistant/chat",
                     # Sessions are not data changes: signing in, rotating and signing out stay
                     # possible on the read-only public demo ("Try demo"). Registering, staff
                     # invites and starting an application do not.
                     "/api/auth/login", "/api/auth/demo-login", "/api/auth/demo-staff", "/api/auth/refresh", "/api/auth/logout",
                     # The same for the Android app's token mode (bearer tokens instead of cookies).
                     "/api/auth/token", "/api/auth/token/revoke",
                     # Browser CSP violation reports are logged, never stored.
                     "/api/csp-report",
                     # Re-checking a data source reads and writes nothing (src/api/routes/me.py).
                     "/api/me/data-sources/sync")


# --- Security headers (src/api/security_headers.py) ---
# CSP_MODE: "enforce" (Content-Security-Policy), "report-only" (Content-Security-Policy-Report-Only,
# for a staged rollout) or "off". The other headers are always sent.
def csp_mode() -> str:
    mode = os.getenv("CSP_MODE", "enforce").strip().lower()
    return mode if mode in {"enforce", "report-only", "off"} else "enforce"


# --- API docs and the deployed release ---
def api_docs_enabled() -> bool:
    """/docs, /redoc and /openapi.json: off when APP_ENV=production (a lender's deployment does not
    publish its API map), on elsewhere. API_DOCS=0 or 1 overrides."""
    override = os.getenv("API_DOCS", "").strip()
    if override in {"0", "1"}:
        return override == "1"
    return app_env() != "production"


def release_commit() -> str | None:
    """The git commit this server runs: RENDER_GIT_COMMIT on Render, else GIT_COMMIT (any host can
    pass it). The deploy smoke check (scripts/smoke_check.py --expect-commit) waits for it."""
    commit = (os.getenv("RENDER_GIT_COMMIT") or os.getenv("GIT_COMMIT") or "").strip()
    return commit[:40] or None


# --- security.txt (RFC 9116; src/api/security_endpoints.py) ---
# SECURITY_CONTACT: where to report a vulnerability, as https: or mailto: URIs (comma separated).
# Unset, /.well-known/security.txt is not served. Expires is renewed here, by hand, before it
# lapses; RFC 9116 asks for less than a year ahead (tests/test_security_endpoints.py checks both).
SECURITY_TXT_EXPIRES = "2027-11-30T00:00:00.000Z"


def security_contact() -> str:
    return os.getenv("SECURITY_CONTACT", "").strip()


def public_origin() -> str:
    """CREDITSETU_PUBLIC_ORIGIN: this server's public origin behind a proxy (https://...), or ""."""
    return os.getenv("CREDITSETU_PUBLIC_ORIGIN", "").strip().rstrip("/")


# --- Applicant data sources (GET /api/me/data-sources) ---
# Where each model input comes from, and how long it is kept. Retention is this demo's
# stated policy (shown to applicants as such), not a legal statement.
DATA_SOURCES = (
    {"id": "upi", "features": ("transaction_frequency", "transaction_amount_stability",
                               "digital_engagement_score"), "retention_days": 730},
    {"id": "recharge", "features": ("recharge_interval_cv",), "retention_days": 365},
    {"id": "gst", "features": ("inventory_turnover_sim", "business_vintage_months"),
     "retention_days": 2555},
)

# --- Sanity check ---
assert REFER_QUANTILE < APPROVE_QUANTILE, (
    f"REFER_QUANTILE ({REFER_QUANTILE}) must be < APPROVE_QUANTILE ({APPROVE_QUANTILE})"
)
