"""
Seed the 12-applicant demo (reproducible): fixed inputs, fixed timestamps, scored by the
served model. Includes Asha's too-close-to-call refer (DEMO-DASH), a clear approve
(DEMO-APPROVE) and a clear decline (DEMO-DECLINE). See src/demo_seed.py.

    python scripts/seed_demo.py           # seed an empty database (no-op if already seeded)
    python scripts/seed_demo.py --reset   # wipe every application table first, then seed

Two runs with --reset on the same model bundle leave the same ledger (same row hashes).
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.api.service import get_service  # noqa: E402
from src.db.session import SessionLocal, init_db  # noqa: E402
from src.demo_seed import seed  # noqa: E402
from src.ledger import verify_ledger  # noqa: E402


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reset", action="store_true", help="wipe the application tables first")
    a = ap.parse_args(argv)
    init_db()
    db = SessionLocal()
    try:
        out = seed(db, get_service(), reset=a.reset)
        ledger = verify_ledger(db.connection())
        out["ledger_ok"] = ledger["ok"]
        out["heads"] = {k: v["head"][:12] for k, v in ledger["tables"].items()}
        print(json.dumps(out, indent=2))
        return 0 if ledger["ok"] else 1
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
