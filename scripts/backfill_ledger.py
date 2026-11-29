"""
Chain rows written before the tamper-evident ledger existed, then verify the ledger.

    .venv/Scripts/python scripts/backfill_ledger.py            # DATABASE_URL / creditsetu.db

Adds the prev_hash / row_hash columns if the database predates them, hashes every row
whose row_hash is NULL in id order (Core UPDATE of the two hash columns only), and prints
the verification result. Idempotent; the API also does this on start-up (init_db).
Exit code 1 if the ledger does not verify afterwards.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.db.migrate import ensure_schema  # noqa: E402
from src.db.session import engine  # noqa: E402
from src.ledger import backfill_ledger, verify_ledger  # noqa: E402


def main() -> int:
    ensure_schema(engine)
    written = backfill_ledger(engine)
    with engine.connect() as conn:
        result = verify_ledger(conn)
    print(json.dumps({"backfilled": written, **result}, indent=2))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
