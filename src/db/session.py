"""
CreditSetu -- Database Session & Initialization

    from src.db.session import get_db, init_db

PostgreSQL is the committed database (docker-compose.yml); SQLite is the zero-setup
default for local development and the test suite. Both go through the same models.
"""

import inspect as _inspect
from contextlib import contextmanager

from sqlalchemy import create_engine, inspect
from sqlalchemy.orm import sessionmaker, Session

from src.config import DATABASE_URL
from src.db.migrate import ensure_schema


def make_engine(url: str = DATABASE_URL):
    # connect_args only needed for SQLite (disables same-thread check for FastAPI)
    connect_args = {"check_same_thread": False} if url.startswith("sqlite") else {}
    return create_engine(url, connect_args=connect_args, pool_pre_ping=True)


engine = make_engine()
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def init_db(bind=None) -> None:
    """Creates missing tables and adds missing nullable columns to existing ones
    (src/db/migrate.py -- create_all alone never alters an existing table). Safe to call
    repeatedly."""
    target = bind or engine
    ensure_schema(target)
    # Chain any rows written before the ledger columns existed (idempotent; a no-op once
    # every row is hashed). Imported here: models -> ledger, and ledger needs no session.
    from src.ledger import backfill_ledger
    backfill_ledger(target)
    from src.db.accounts import upgrade_accounts
    upgrade_accounts(target)


def get_db():
    """FastAPI dependency: yields a Session and always closes it."""
    db: Session = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@contextmanager
def session_from_dependency(dependency=None):
    """A Session from a get_db-style dependency (default get_db) outside a request.

    Background work (the simulator) and long-lived responses (the SSE stream) resolve
    `app.dependency_overrides.get(get_db, get_db)` and open short sessions through this,
    so tests that point get_db at a temp database never touch creditsetu.db, and a stream
    never pins a pooled connection for its whole lifetime."""
    produced = (dependency or get_db)()
    if _inspect.isgenerator(produced):
        db = next(produced)
        try:
            yield db
        finally:
            produced.close()
    else:
        try:
            yield produced
        finally:
            produced.close()


if __name__ == "__main__":
    init_db()
    print(f"[db] Tables initialized -- {DATABASE_URL}")
    for table in inspect(engine).get_table_names():
        cols = [c["name"] for c in inspect(engine).get_columns(table)]
        print(f"  {table}: {cols}")
