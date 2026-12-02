"""
Seed the integrated Platform demo workspace: governance staff, a published policy, six
enterprises with ledger data, an assessment, a loan and one review workflow.

    python scripts/seed_platform_demo.py           # seed an empty workspace (no-op if seeded)
    python scripts/seed_platform_demo.py --reset   # recreate the Platform tables first
                                                    # (the desktop applicant ledger is kept)

The container entrypoint runs this with --reset when DEMO_MODE=1.
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.db.session import SessionLocal, init_db  # noqa: E402
from src.platform_app import core  # noqa: E402
from src.platform_seed import seed  # noqa: E402


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--reset", action="store_true", help="recreate the Platform tables first")
    a = ap.parse_args(argv)
    init_db()
    core.init_platform_db()
    db = SessionLocal()
    try:
        print(json.dumps(seed(db, reset=a.reset), indent=2))
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
