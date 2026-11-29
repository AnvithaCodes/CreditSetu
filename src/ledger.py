"""
CreditSetu -- Tamper-evident ledger (hash chains over the append-only tables)

Every row of a chained table carries:

    prev_hash  the row_hash of the previous row in the same table (GENESIS for the first)
    row_hash   SHA-256 over the table name, prev_hash and a canonical rendering of every
               other column of the row (id excluded: the database assigns it after hashing)

`verify_ledger` walks each chain in id order and reports the first break.

What it detects, and what it does not (README "Tamper-evident ledger"):
  * editing any column of any row except the newest -> that row's row_hash fails, or
    (if the attacker also recomputed it) the NEXT row's prev_hash fails;
  * deleting, inserting or reordering rows before the newest -> the next link fails;
  * NULLing hashes after the first hashed row -> reported as "missing hash" for good:
    backfill only ever chains the leading legacy rows, never a gap;
  * NOT detected from the database alone: deleting / editing / re-hashing the NEWEST row,
    or appending forged rows on top. Those need a head recorded elsewhere -- pass it as
    `anchor` to verify_ledger (GET /api/ledger/verify?anchor=<hash>) and the check fails
    unless that exact row is still in the chain;
  * NOT covered: the id column (renumbering rows without reordering them), and anyone who
    rewrites every hash from the broken row onward. It is a hash chain, not a signature.

How rows get their hashes
  * New rows: an ORM `before_insert` listener (registered below for every chained model)
    fills Python-side column defaults, reads the chain tail and sets both hashes. Every
    insert path -- the API, the simulator, seed scripts -- is covered without opt-in.
  * Legacy rows (written before these columns existed): `backfill_ledger` chains the
    leading run of unhashed rows with Core UPDATEs. `init_db` runs it; it never touches a
    NULL row that comes after a hashed one (that is evidence, not legacy).

Concurrency
  * In-process writers serialise "read tail -> insert -> commit" with `ledger_lock`.
  * Across processes: on SQLite the listener takes the database write lock BEFORE reading
    the tail (pysqlite only issues BEGIN at the first write, so a plain SELECT would read a
    tail another process is about to extend); on PostgreSQL it takes a per-table advisory
    transaction lock.
"""

import hashlib
import json
import math
import threading
import zlib
from datetime import datetime, timezone

from sqlalchemy import (Boolean, DateTime, Float, Integer, JSON, String, Text, event, select, text,
                        type_coerce, update)
from sqlalchemy.orm import Session, object_session

GENESIS = "0" * 64
PAGE = 500                   # rows per read when walking a chain (short reads, see verify)

# One lock for every in-process ledger write (re-entrant).
ledger_lock = threading.RLock()

_CHAINED: dict = {}          # table name -> mapped class
_TAIL_KEY = "ledger_tail"    # session.info cache: table -> hash of the last row this flush


class LedgerUnreadable(ValueError):
    """A stored cell cannot be decoded (corrupted or tampered with)."""


def _ts(value):
    """Datetimes are hashed as naive UTC with microseconds: SQLite hands timezone-aware
    columns back naive (and stores the UTC instant we give it), PostgreSQL hands them back
    aware -- both mean the same instant. Naive input is taken to be UTC."""
    if value is None:
        return None
    if isinstance(value, str):
        value = datetime.fromisoformat(value)
    if value.tzinfo is not None:
        value = value.astimezone(timezone.utc).replace(tzinfo=None)
    return value.isoformat(timespec="microseconds")


def _canonical_value(column, value, raw=False):
    """Canonical JSON-safe form of one cell. `raw=True` means `value` came straight from the
    database driver (JSON as text on SQLite, datetimes as text), not from the ORM object."""
    if value is None:
        return None
    t = column.type
    try:
        if isinstance(t, DateTime):
            return _ts(value)
        if isinstance(t, Boolean):
            return bool(value)
        if isinstance(t, Integer):
            f = float(value)
            return int(f) if f.is_integer() else f       # 5.9 stays 5.9: never truncate
        if isinstance(t, Float):
            f = float(value)
            return None if math.isnan(f) else f          # SQLite stores NaN as NULL
        if isinstance(t, JSON):
            if raw and isinstance(value, str):           # SQLite: JSON arrives as text
                value = json.loads(value)
            return json.loads(json.dumps(value, default=float))
        if isinstance(t, (String, Text)):
            return str(value)                            # what a text column stores
    except (TypeError, ValueError) as exc:
        raise LedgerUnreadable(f"unreadable value in {column.name}: {exc}") from exc
    return value


def hashed_columns(table):
    return [c for c in table.columns if c.name not in ("id", "row_hash")]


def row_hash(table, values: dict, raw: bool = False) -> str:
    """SHA-256 of the canonical row. `values` maps column name -> value (prev_hash included)."""
    payload = {"table": table.name}
    for column in hashed_columns(table):
        payload[column.name] = _canonical_value(column, values.get(column.name), raw=raw)
    blob = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def _raw_select(table):
    """SELECT every column, with JSON / DateTime coerced to plain strings, so a corrupted
    cell reaches row_hash (and becomes a reported break) instead of crashing the driver's
    result processing. On PostgreSQL the driver still returns datetime / parsed JSON, which
    _canonical_value handles the same way."""
    cols = [type_coerce(c, String).label(c.name) if isinstance(c.type, (JSON, DateTime)) else c
            for c in table.columns]
    return select(*cols)


def _take_write_lock(connection, table) -> None:
    if connection.dialect.name == "sqlite":
        # A no-op write makes pysqlite BEGIN and SQLite take the RESERVED lock now, so another
        # PROCESS cannot extend the chain between our tail read and our insert.
        connection.execute(text(f'UPDATE "{table.name}" SET id = id WHERE 0'))
    elif connection.dialect.name == "postgresql":
        connection.execute(text("SELECT pg_advisory_xact_lock(:k)"),
                           {"k": zlib.crc32(f"ledger:{table.name}".encode())})


def _tail(connection, table, cache: dict) -> str:
    """row_hash of the newest row: GENESIS for an empty table. When the newest row is
    unhashed, the leading legacy run is chained first; if a NULL gap remains AFTER hashed
    rows (tampering), new rows chain onto the last hashed row and verify keeps reporting
    the gap -- the listener never "heals" evidence."""
    if table.name in cache:
        return cache[table.name]
    last = connection.execute(
        select(table.c.id, table.c.row_hash).order_by(table.c.id.desc()).limit(1)).first()
    if last is None:
        return GENESIS
    if last.row_hash is not None:
        return last.row_hash
    backfill_table(connection, table)
    hashed = connection.execute(select(table.c.row_hash).where(table.c.row_hash.is_not(None))
                                .order_by(table.c.id.desc()).limit(1)).scalar()
    return hashed or GENESIS


def _apply_python_defaults(table, target) -> None:
    """Column defaults (timestamps, actor='officer', ...) normally fire during the INSERT,
    i.e. AFTER this listener; fill them now so the hash covers what is actually stored.
    (Only scalar / Python-callable defaults exist on chained tables; SQL-expression or
    server defaults would be hashed as None -- don't add one without handling it here.)"""
    for column in table.columns:
        if column.name in ("id", "prev_hash", "row_hash") or column.default is None:
            continue
        if getattr(target, column.key, None) is not None:
            continue
        default = column.default
        if default.is_scalar:
            setattr(target, column.key, default.arg)
        elif default.is_callable:
            setattr(target, column.key, default.arg(None))


def _before_insert(mapper, connection, target):
    table = mapper.local_table
    session = object_session(target)
    cache = session.info.setdefault(_TAIL_KEY, {}) if session is not None else {}
    if table.name not in cache:            # first row of this table in this flush
        _take_write_lock(connection, table)
    _apply_python_defaults(table, target)
    for column in table.columns:           # store timestamps as the UTC instant we hash
        if isinstance(column.type, DateTime):
            value = getattr(target, column.key, None)
            if isinstance(value, datetime):
                aware = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value
                setattr(target, column.key, aware.astimezone(timezone.utc))
    for column in table.columns:           # NaN is stored as NULL by SQLite: store what we hash
        if isinstance(column.type, Float):
            value = getattr(target, column.key, None)
            if isinstance(value, float) and math.isnan(value):
                setattr(target, column.key, None)
    target.prev_hash = _tail(connection, table, cache)
    target.row_hash = row_hash(table, {c.name: getattr(target, c.key, None) for c in table.columns})
    cache[table.name] = target.row_hash


@event.listens_for(Session, "before_flush")
def _forget_tail(session, flush_context, instances):
    """The tail cache only bridges rows inserted in ONE flush (SQLAlchemy runs before_insert
    for a whole batch before executing it). Clearing it when each flush STARTS means a flush
    that failed -- even inside a savepoint, where no after_flush or transaction-level
    rollback fires -- can never leave a stale tail for the next one."""
    session.info.pop(_TAIL_KEY, None)


def register(model) -> None:
    """Chain `model`'s table: its rows get prev_hash / row_hash on insert."""
    table = model.__table__
    _CHAINED[table.name] = model
    event.listen(model, "before_insert", _before_insert)


def chained_tables():
    return [model.__table__ for model in _CHAINED.values()]


# --- backfill & verification -----------------------------------------------------------
def _pages(connection, table):
    """Rows in id order, PAGE at a time (keyset pagination), each page fully fetched so no
    cursor stays open between pages: on SQLite a long-running read would otherwise hold
    the shared lock and stall writers for the whole walk."""
    last_id = None
    query = _raw_select(table).order_by(table.c.id)
    while True:
        q = query if last_id is None else query.where(table.c.id > last_id)
        rows = connection.execute(q.limit(PAGE)).mappings().all()
        if not rows:
            return
        yield from rows
        last_id = rows[-1]["id"]


def backfill_table(connection, table) -> int:
    """Chain the LEADING run of unhashed rows (legacy rows from before the ledger), in id
    order. Stops at the first hashed row -- a NULL hash after it is evidence of tampering
    and is left for verify to report -- and at the first unreadable row. Core UPDATE:
    bypasses the ORM append-only guard and only ever fills NULL hash columns."""
    prev, written = GENESIS, 0
    for r in _pages(connection, table):
        if r["row_hash"] is not None:
            break
        values = dict(r)
        values["prev_hash"] = prev
        try:
            h = row_hash(table, values, raw=True)
        except LedgerUnreadable:
            break
        connection.execute(update(table).where(table.c.id == r["id"], table.c.row_hash.is_(None))
                           .values(prev_hash=prev, row_hash=h))
        prev, written = h, written + 1
    return written


def backfill_ledger(engine) -> dict:
    """Chain the legacy prefix of every chained table. Idempotent."""
    with ledger_lock, engine.begin() as conn:
        return {t.name: backfill_table(conn, t) for t in chained_tables()}


def verify_table(connection, table, anchor: str | None = None):
    """(verified_rows, head_hash, first_break_or_None, anchor_index_or_None) for one chain.
    On a break, verified_rows is the number of rows before it and head the last good hash."""
    prev, verified, anchor_at = GENESIS, 0, None
    for index, r in enumerate(_pages(connection, table)):
        def broken(reason):
            return {"table": table.name, "index": index, "id": r["id"], "reason": reason}
        if r["row_hash"] is None:
            return verified, prev, broken("missing hash: rows after the first hashed row are never "
                                          "backfilled, so this is a removed hash, not a legacy row"
                                          if prev != GENESIS else
                                          "missing hash (legacy row: run scripts/backfill_ledger.py)"), anchor_at
        if r["prev_hash"] != prev:
            return verified, prev, broken("prev_hash does not match the previous row "
                                          "(a row was deleted, inserted or reordered)"), anchor_at
        try:
            ok = row_hash(table, dict(r), raw=True) == r["row_hash"]
        except LedgerUnreadable as exc:
            return verified, prev, broken(f"{exc} (the row was edited)"), anchor_at
        if not ok:
            return verified, prev, broken("row_hash does not match the row's contents "
                                          "(the row was edited)"), anchor_at
        if anchor is not None and r["row_hash"] == anchor:
            anchor_at = index
        prev, verified = r["row_hash"], verified + 1
    return verified, prev, None, anchor_at


def verify_ledger(connection, anchor: str | None = None) -> dict:
    """{ok, tables: {name: {rows, head}}, first_broken, anchor}. Chains are checked in a
    fixed order; first_broken is the first break of the first broken chain. With `anchor`
    (a row_hash recorded earlier, e.g. a published head), ok also requires that exact row
    to still be present in an intact chain -- this is what catches truncating, editing or
    re-hashing the newest rows, which the database alone cannot reveal."""
    out, first, found = {}, None, None
    for table in chained_tables():
        rows, head, broken, anchor_at = verify_table(connection, table, anchor)
        out[table.name] = {"rows": rows, "head": head}
        if broken and first is None:
            first = broken
        if anchor_at is not None and found is None:
            found = {"table": table.name, "index": anchor_at}
    anchor_report = None
    if anchor is not None:
        anchor_report = {"hash": anchor, "found": found is not None,
                         "table": found and found["table"], "index": found and found["index"]}
    ok = first is None and (anchor is None or found is not None)
    return {"ok": ok, "tables": out, "first_broken": first, "anchor": anchor_report}
