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
CORS_ORIGINS = [o.strip() for o in os.getenv(
    "CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if o.strip()]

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
# APP_ENV=production refuses to start without a strong SECRET_KEY (src/security.py checks it
# at import). Outside production a missing key is replaced by a random one per process
# (sessions then end when the server restarts) and a warning is logged.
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
# Registration OTP is a mock for the demo: the code is returned by POST /api/auth/otp instead of
# being sent by SMS. Off in production unless OTP_MOCK=1 is set explicitly.
OTP_MOCK: bool = os.getenv("OTP_MOCK", "0" if APP_ENV == "production" else "1").strip() == "1"
OTP_TTL_S = int(os.getenv("OTP_TTL_S", "300"))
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
