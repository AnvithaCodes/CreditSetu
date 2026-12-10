#!/bin/sh
# Container entrypoint. Fail before serving on unsafe settings (APP_ENV=demo/production needs
# a SECRET_KEY of 32+ characters and Secure cookies), or if the frozen Platform release or the bundled
# official-document corpus is missing. In DEMO_MODE the demo applicant ledger and the
# integrated Platform demo workspace are seeded (reproducibly) on every start.
set -e
python deploy/configcheck.py
python deploy/selfcheck.py
if [ "${DEMO_MODE:-0}" = "1" ]; then
  python scripts/seed_demo.py --reset
  python scripts/seed_platform_demo.py --reset
fi
exec uvicorn src.api.main:app --host 0.0.0.0 --port "${PORT:-8000}" --proxy-headers --forwarded-allow-ips="${FORWARDED_ALLOW_IPS:-*}"
