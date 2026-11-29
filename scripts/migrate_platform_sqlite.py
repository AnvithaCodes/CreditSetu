"""Rehearse and finalize a lossless Platform import into a new copy of the Desktop SQLite DB.

Inputs are read-only. Promote the output only after checking the reconciliation.
Expired/old Platform sessions and recovery credentials never become active.
"""
import argparse
from contextlib import closing
import json
from pathlib import Path
import sqlite3


LEGACY = ("applicants", "score_logs")
TRANSIENT = {"platform_sessions", "platform_recovery_codes"}


def identifier(name):
    return '"' + name.replace('"', '""') + '"'


def open_snapshot(path):
    snapshot = sqlite3.connect(":memory:")
    with closing(sqlite3.connect(path.resolve(strict=True).as_uri() + "?mode=ro", uri=True)) as source:
        source.backup(snapshot)
    return snapshot


def catalog(db, kind):
    return db.execute(
        "SELECT name, sql FROM sqlite_master WHERE type = ? AND sql IS NOT NULL "
        "AND name NOT LIKE 'sqlite_%' ORDER BY name", (kind,),
    ).fetchall()


def count(db, name):
    return db.execute(f"SELECT COUNT(*) FROM {identifier(name)}").fetchone()[0]


def copy_rows(source, target, source_name, target_name):
    select = f"SELECT * FROM {identifier(source_name)}"
    cursor = source.execute(select)
    placeholders = ", ".join("?" for _ in cursor.description)
    target.executemany(f"INSERT INTO {identifier(target_name)} VALUES ({placeholders})", cursor)
    ordered = " ORDER BY " + ", ".join(str(i) for i in range(1, len(cursor.description) + 1))
    original = source.execute(select + ordered)
    imported = target.execute(f"SELECT * FROM {identifier(target_name)}" + ordered)
    for left, right in zip(original, imported, strict=True):
        if left != right:
            raise ValueError(f"Row mismatch in {source_name}")


def migrate(desktop, platform, legacy, output):
    if output.exists():
        raise FileExistsError(f"Output already exists: {output}")
    with closing(open_snapshot(desktop)) as base, closing(open_snapshot(platform)) as source, closing(open_snapshot(legacy)) as history:
        source_tables = catalog(source, "table")
        base_tables = dict(catalog(base, "table"))
        collisions = set(dict(source_tables)) & base_tables.keys()
        non_empty = [t for t in sorted(collisions) if count(base, t) > 0]
        if non_empty:
            raise ValueError(f"Populated platform tables already present: {non_empty}")
        extra_empty = [t for t in ("platform_identity_links",) if t in base_tables and count(base, t) == 0]
        drop_empty = sorted(collisions | set(extra_empty))

        report = {
            "desktop_tables_preserved": len(base_tables) - len(drop_empty),
            "empty_schema_replaced": drop_empty,
            "platform_tables": {},
            "legacy_archives": {},
        }
        # Disable FK checks during table drop and bulk table-by-table load (checked explicitly below).
        base.execute("PRAGMA foreign_keys = OFF")
        with base:
            for name in reversed(drop_empty):
                base.execute(f"DROP TABLE IF EXISTS {identifier(name)}")

            for name, ddl in source_tables:
                base.execute(ddl)
            for name, _ in source_tables:
                before = count(source, name)
                if name not in TRANSIENT:
                    copy_rows(source, base, name, name)
                report["platform_tables"][name] = {"source": before, "destination": count(base, name)}

            for kind in ("index", "view", "trigger"):
                for _, ddl in catalog(source, kind):
                    base.execute(ddl)

            for name in LEGACY:
                archived = "platform_legacy_" + name
                columns = [row[1] for row in history.execute(f"PRAGMA table_info({identifier(name)})")]
                if not columns:
                    raise ValueError(f"Legacy table missing: {name}")
                base.execute(f"CREATE TABLE {identifier(archived)} ({', '.join(map(identifier, columns))})")
                copy_rows(history, base, name, archived)
                report["legacy_archives"][archived] = count(base, archived)

        base.execute("PRAGMA foreign_keys = ON")
        with base:
            foreign_keys = base.execute("PRAGMA foreign_key_check").fetchall()
            if foreign_keys:
                raise ValueError(f"Foreign key violations: {foreign_keys[:10]}")
            if base.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                raise ValueError("SQLite integrity check failed")

        output.touch(exist_ok=False)
        with closing(sqlite3.connect(output)) as destination:
            base.backup(destination)
        return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("desktop", "platform", "legacy", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(migrate(args.desktop, args.platform, args.legacy, args.output), indent=2))


if __name__ == "__main__":
    main()
