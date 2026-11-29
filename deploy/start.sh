#!/bin/sh
# Container entrypoint. In DEMO_MODE the twelve demo applicants are seeded (reproducibly) on
# every start, so a fresh container is always the documented demo state.
set -e
if [ "${DEMO_MODE:-0}" = "1" ]; then
  python scripts/seed_demo.py --reset
fi
exec uvicorn src.api.main:app --host 0.0.0.0 --port "${PORT:-8000}" --proxy-headers --forwarded-allow-ips="${FORWARDED_ALLOW_IPS:-*}"
