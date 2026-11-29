"""
CreditSetu -- Additive schema evolution (no migration framework)

    from src.db.migrate import ensure_schema
    ensure_schema(engine)

`Base.metadata.create_all` creates missing TABLES but never adds a column to a table that
already exists, so a database created before a model gained a column would fail on the
first SELECT. ensure_schema closes exactly that gap and nothing more:

  1. create_all (new tables get their full DDL, CHECK constraints included);
  2. for every mapped table that already existed, `ALTER TABLE ... ADD COLUMN` for each
     model column the database lacks.

Only columns that are safe to add to a table with existing rows are added: NULLABLE, not
part of the primary key, no server default / computed / identity, not UNIQUE; a single
FOREIGN KEY is added as a REFERENCES clause. Existing
rows read back NULL. Anything else (a NOT NULL column, a renamed or dropped column, a
type change) raises SchemaMigrationError -- that needs a real migration, not this helper.
Column types are compiled with the engine's own dialect, so the same call works on SQLite
and PostgreSQL. Constraints declared on an added column (e.g. a CHECK) are NOT retrofitted
onto the old table (SQLite cannot add constraints); they apply to newly created tables,
and the application layer writes only allowed values.
"""

import logging

from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.schema import MetaData

from src.db.models import Base

log = logging.getLogger(__name__)


class SchemaMigrationError(RuntimeError):
    pass


def _unsafe_reason(column) -> str | None:
    if column.primary_key:
        return "it is part of the primary key"
    if not column.nullable:
        return "it is NOT NULL (existing rows would have no value)"
    if column.server_default is not None or column.computed is not None or column.identity is not None:
        return "it has a server-side default / computed / identity requirement"
    if column.unique:
        return "it is UNIQUE"
    if len(column.foreign_keys) > 1:
        return "it has more than one FOREIGN KEY"
    return None


def add_column_ddl(table, column, dialect) -> str:
    """`ALTER TABLE <t> ADD COLUMN <c> <type>` with the type compiled for `dialect`
    (String(16) -> VARCHAR(16), DateTime(timezone=True) -> DATETIME on SQLite but
    TIMESTAMP WITH TIME ZONE on PostgreSQL, ...)."""
    preparer = dialect.identifier_preparer
    ddl = (f"ALTER TABLE {preparer.format_table(table)} "
           f"ADD COLUMN {preparer.quote(column.name)} {column.type.compile(dialect=dialect)}")
    for fk in column.foreign_keys:
        # A nullable column may carry its REFERENCES clause (SQLite allows it with a NULL
        # default; PostgreSQL always does).
        ref = fk.column
        ddl += f" REFERENCES {preparer.format_table(ref.table)} ({preparer.quote(ref.name)})"
    return ddl


def ensure_schema(engine: Engine, metadata: MetaData = Base.metadata) -> list[str]:
    """Create missing tables, then add missing nullable columns to existing ones.

    Returns the list of "table.column" names that were added (empty when the schema was
    already current). Idempotent: safe to call on every start-up."""
    metadata.create_all(bind=engine)
    inspector = inspect(engine)          # fresh inspector: sees the tables just created
    existing = set(inspector.get_table_names())

    plan = []
    for table in metadata.sorted_tables:
        if table.name not in existing:
            continue
        have = {c["name"] for c in inspector.get_columns(table.name)}
        for column in table.columns:
            if column.name in have:
                continue
            reason = _unsafe_reason(column)
            if reason:
                raise SchemaMigrationError(
                    f"Cannot add column {table.name}.{column.name} to an existing table: "
                    f"{reason}. Write an explicit migration for it.")
            plan.append((table.name, column.name, add_column_ddl(table, column, engine.dialect)))

    if plan:
        added = {(t, c) for t, c, _ in plan}
        with engine.begin() as conn:
            for _, _, ddl in plan:
                conn.execute(text(ddl))
            # Indexes over an added column (index=True or an explicit Index) are created too,
            # so an upgraded database ends up with the same indexes as a fresh one.
            for table in metadata.sorted_tables:
                for index in table.indexes:
                    if any((table.name, c.name) in added for c in index.columns):
                        index.create(bind=conn, checkfirst=True)
        for table_name, column_name, _ in plan:
            log.info("schema: added nullable column %s.%s", table_name, column_name)
    return [f"{t}.{c}" for t, c, _ in plan]
