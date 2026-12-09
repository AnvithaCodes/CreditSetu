"""
The real API for the Playwright integration project (frontend/tests/e2e/integration.spec.ts):
a fresh temporary SQLite database seeded with the 12-applicant demo and the three demo users,
served by FastAPI -- which also serves the built dashboard (frontend/dist) -- on one port.

    python scripts/e2e_server.py [--port 8019] [--wait-for http://localhost:4173]

--wait-for: the Playwright preview server builds frontend/dist first; this waits until it
answers so the dashboard it serves is the finished build. Plain http on localhost, so the
session cookies are not Secure here (COOKIE_SECURE=0); sign-in rate limits are raised so the
suite's repeated sign-ins from one address are not throttled.

Sign-up codes use the demo-only console provider (DEMO_MODE=1, not production): they are never
in an API answer, only in the server log. That logger is mirrored to OTP_LOG
(frontend/test-results/e2e-otp.log), where the integration spec reads the code a person would
find in their inbox.
"""
import logging
import argparse
import os
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OTP_LOG = ROOT / "frontend" / "test-results" / "e2e-otp.log"


def wait_for(url: str, timeout_s: float = 600) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=5):
                return
        except Exception:  # noqa: BLE001 - not up yet
            time.sleep(1)
    raise SystemExit(f"{url} did not answer within {timeout_s:.0f} s")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8019)
    ap.add_argument("--wait-for", default=None)
    a = ap.parse_args(argv)
    if a.wait_for:
        wait_for(a.wait_for)

    tmp = Path(tempfile.mkdtemp(prefix="creditsetu-e2e-"))
    os.environ.update({
        "DATABASE_URL": f"sqlite:///{(tmp / 'e2e.db').as_posix()}",
        # "Try demo" sign-in exists only with DEMO_MODE=1; READ_ONLY=0 keeps registration and the
        # wizard writable for the integration specs.
        "APP_ENV": "development", "COOKIE_SECURE": "0", "OTP_PROVIDER": "console",
        "DEMO_MODE": "1", "READ_ONLY": "0", "RATE_LIMIT_PER_MIN": "0",
        "LOGIN_RATE_PER_MIN": "1000", "ARGON2_TIME_COST": "1", "ARGON2_MEMORY_KIB": "8192",
        # The wrong-password spec signs in as RM-114 too: with the default 5 free tries, its
        # repeats (--repeat-each, a CI retry) throttled the officer sign-in spec on the same
        # account. The backoff itself is covered by tests/test_login_backoff.py.
        "LOGIN_MAX_FAILURES": "1000",
    })
    sys.path.insert(0, str(ROOT))
    os.chdir(ROOT)

    from src.api.service import get_service
    from src.db.session import SessionLocal, init_db
    from src.demo_seed import seed

    init_db()
    db = SessionLocal()
    try:
        seed(db, get_service(), reset=True)
    finally:
        db.close()

    # Build the regulatory index before serving (the app's own background warm-up then hits the
    # cache): a cold build is ~30 s of CPU that otherwise competes with the browser tests.
    from src.platform_app import legal_chat, regulatory_corpus
    legal_chat._index(regulatory_corpus.snapshot_key())

    OTP_LOG.parent.mkdir(parents=True, exist_ok=True)
    OTP_LOG.write_text("", encoding="utf-8")
    mirror = logging.FileHandler(OTP_LOG, encoding="utf-8")
    mirror.setFormatter(logging.Formatter("%(message)s"))
    console = logging.getLogger("creditsetu.otp.console")
    console.addHandler(mirror)
    console.setLevel(logging.INFO)

    import uvicorn
    uvicorn.run("src.api.main:app", host="127.0.0.1", port=a.port, log_level="warning")
    return 0


if __name__ == "__main__":
    sys.exit(main())
