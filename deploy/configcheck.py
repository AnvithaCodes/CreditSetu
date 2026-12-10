"""Check the server settings before the container seeds the demo and starts the API.

The API runs the same check at startup (src/security.check_production_config), but there the
error sits under a long FastAPI traceback that hosting dashboards cut off. This prints one
line and stops the container before the minute of demo seeding.

    python deploy/configcheck.py
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src import config, security  # noqa: E402


def main() -> int:
    try:
        security.check_production_config()
    except security.ConfigurationError as exc:
        print(f"configcheck: FAIL: {exc}", file=sys.stderr)
        print("configcheck: fix the service's environment variables (docs/DEPLOY.md, checklist), "
              "then redeploy.", file=sys.stderr)
        return 1
    print(f"configcheck: OK (APP_ENV={config.app_env()})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
