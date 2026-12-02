"""Tamper-evident ledger: verify the hash chains over the append-only tables."""

import json
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import JSON, DateTime, String, func, literal, select, type_coerce
from sqlalchemy.orm import Session

from src.api.schemas import LedgerEntries, LedgerVerifyResponse
from src.db.models import Applicant
from src.db.session import get_db
from src.ledger import (GENESIS, LedgerUnreadable, _canonical_value, _pages, chained_tables,
                        hashed_columns, verify_ledger)

router = APIRouter(tags=["ledger"])


def _description() -> str:
    tables = ", ".join(f"`{t.name}`" for t in chained_tables())
    return (
        f"Re-hashes every row of each chained table ({tables}) in id order. Each row "
        f"stores `prev_hash` (the previous row's `row_hash`; `{GENESIS[:8]}…` for the first) "
        "and `row_hash` = SHA-256 of the table name, `prev_hash` and every other column.\n\n"
        "Returns `ok: true` with each chain's row count and head hash, or `ok: false` with "
        "`first_broken` = {table, index (0-based position in that chain), id, reason}. "
        "Always 200: a broken chain is a finding, not an error; a corrupted cell is reported "
        "as a break, never a 500.\n\n"
        "**What the database alone can and cannot show.** Detected: editing any column of any "
        "row except the newest (its own hash fails, or the next row's link if the attacker "
        "re-hashed it), deleting / inserting / reordering rows before the newest, and removing "
        "hashes after the first hashed row (backfill never refills those). NOT detected without "
        "an outside record: deleting, editing or re-hashing the NEWEST row, or appending forged "
        "rows. Record a head hash somewhere else and pass it back as `anchor`: then `ok` also "
        "requires that exact row to still be in an intact chain. Row ids are not covered, and "
        "anyone who rewrites every later hash is not detected -- this is a hash chain, not a "
        "signature.\n\n"
        "Cost: one hash per row, read in short pages so writers are not held off.")


@router.get(
    "/ledger/verify", response_model=LedgerVerifyResponse,
    summary="Verify the tamper-evident ledger",
    description=_description(),
)
def ledger_verify(
        anchor: Optional[str] = Query(
            None, pattern="^[0-9a-f]{64}$",
            description="A row_hash recorded earlier (e.g. a published head). ok=false unless "
                        "that row is still present in an intact chain."),
        db: Session = Depends(get_db)):
    return verify_ledger(db.connection(), anchor=anchor)


# --- Viewer and export --------------------------------------------------------------------
TIME_COLUMN = {"score_logs": "scored_at"}          # every other chained table: created_at
KINDS = {
    "score_logs": ["decision"],
    "audit_events": ["override", "note", "escalate"],
    "consent_events": ["consent"],
    "case_events": ["review_request", "access"],
    "auth_events": ["register", "login", "login_failed", "locked", "logout", "refresh_reuse",
                    "staff_created", "invite_redeemed"],
}
AUTH_SUMMARY = {
    "register": "Applicant account created", "login": "Signed in", "login_failed": "Failed sign-in",
    "locked": "Sign-in throttled for one device after repeated failures", "logout": "Signed out",
    "refresh_reuse": "Reused session token: session family revoked",
    "staff_created": "Staff account created (admin script)", "invite_redeemed": "Staff invite redeemed",
}


def _table(name: str):
    for t in chained_tables():
        if t.name == name:
            return t
    raise HTTPException(404, f"Unknown chain {name!r}; one of: "
                             + ", ".join(t.name for t in chained_tables()))


def _yn(value) -> str:
    return "on" if value else "off"


def _entry(table, r, index: int, reference) -> dict:
    """One chain row as the audit viewer draws it. Officer-side: decisions keep P(repay)."""
    name = table.name
    kind, decision, actor = name, None, r.get("actor")
    detail = r.get("detail") or {}
    if isinstance(detail, str):
        try:
            detail = json.loads(detail)
        except ValueError:
            detail = {}
    if name == "score_logs":
        kind, decision = "decision", r["decision"]
        summary = f"{r['decision']} · P(repay) {r['calibrated_score'] * 100:.1f}% · {r['model_version']}"
        if r.get("source") == "simulation":
            summary += " · simulation"
    elif name == "audit_events":
        if r["kind"] == "override":
            kind, decision = "override", r["decision"]
            summary = f"Override to {r['decision']}: {r['reason'] or ''}".strip()
        else:
            kind = "escalate" if detail.get("action") == "escalate" else "note"
            summary = f"{'Escalated' if kind == 'escalate' else 'Note'}: {r['reason'] or ''}".strip()
    elif name == "consent_events":
        kind = "consent"
        summary = (f"Consent: decision {_yn(r['decision'])} · human review {_yn(r['human_review'])} · "
                   f"research {_yn(r['research'])}")
    elif name == "auth_events":
        kind = r["kind"]
        summary = AUTH_SUMMARY.get(kind, kind)
        if r.get("method"):
            summary += f" · {r['method']}"
        actor = r.get("user_public_id") or (f"subject:{r['subject_hash'][:12]}" if r.get("subject_hash") else None)
    else:
        kind = r["kind"]
        summary = ("Applicant asked for a human review" if kind == "review_request"
                   else f"Staff viewed the {detail.get('what', 'case')}")
        if kind == "review_request" and detail.get("message"):
            summary += f": {detail['message']}"
    at = r.get(TIME_COLUMN.get(name, "created_at"))
    if isinstance(at, str):
        try:
            at = datetime.fromisoformat(at)
        except ValueError:
            at = None
    return {"table": name, "id": r["id"], "index": index, "at": at,
            "applicant_id": r.get("applicant_id"), "reference": reference, "kind": kind,
            "decision": decision, "summary": summary, "actor": actor,
            "prev_hash": r["prev_hash"], "row_hash": r["row_hash"]}


@router.get(
    "/ledger/entries", response_model=LedgerEntries,
    summary="Rows of one hash chain, newest first (the audit viewer)",
    description="One chained table at a time (a chain links rows of the same table). Filters: "
                "`kind` (see each chain's kinds), `applicant_id`, `reference` (substring) and "
                "`since` / `until` (ISO time). `index` is each row's 0-based position in the whole "
                "chain, so filtered rows show where the gaps are. Page with `before_id`.")
def ledger_entries(
        table: str = Query("score_logs", description="score_logs | audit_events | consent_events | case_events | auth_events"),
        kind: Optional[str] = Query(None, description="decision | override | note | escalate | consent | review_request | access; "
                                                      "auth_events: register | login | login_failed | locked | logout | ..."),
        applicant_id: Optional[str] = Query(None, max_length=26, description="Public applicant id"),
        reference: Optional[str] = Query(None, max_length=64),
        since: Optional[datetime] = Query(None),
        until: Optional[datetime] = Query(None),
        before_id: Optional[int] = Query(None, ge=1),
        limit: int = Query(100, ge=1, le=500),
        db: Session = Depends(get_db)):
    t = _table(table)
    if kind is not None and kind not in KINDS[t.name]:
        raise HTTPException(422, f"kind {kind!r} is not in the {t.name} chain: {', '.join(KINDS[t.name])}")
    applicants = Applicant.__table__
    time_col = t.c[TIME_COLUMN.get(t.name, "created_at")]
    conds = []
    if kind is not None and t.name == "audit_events":
        if kind == "override":
            conds.append(t.c.kind == "override")
        else:
            action = func.coalesce(func.json_extract(t.c.detail, "$.action"), "note") \
                if db.bind.dialect.name == "sqlite" else t.c.detail["action"].as_string()
            conds += [t.c.kind == "note", action == kind]
    elif kind is not None and t.name in ("case_events", "auth_events"):
        conds.append(t.c.kind == kind)
    has_applicant = "applicant_id" in t.c
    if applicant_id is not None:
        conds.append(applicants.c.public_id == applicant_id if has_applicant else False)
    if reference:
        conds.append(applicants.c.reference.ilike(f"%{reference}%") if has_applicant else False)
    if since is not None:
        conds.append(time_col >= since)
    if until is not None:
        conds.append(time_col <= until)

    # JSON / time cells as stored text (like verify), so a tampered cell is shown, not a 500.
    cols = [type_coerce(c, String).label(c.name) if isinstance(c.type, (JSON, DateTime)) else c
            for c in t.columns]
    if has_applicant:
        base = select(*cols, applicants.c.reference.label("_reference"),
                      applicants.c.public_id.label("_public_id")).join(
            applicants, t.c.applicant_id == applicants.c.id, isouter=True).where(*conds)
    else:                                  # auth_events: about accounts, not applications
        base = select(*cols, literal(None).label("_reference"), literal(None).label("_public_id")).where(*conds)
    matched = db.scalar(select(func.count()).select_from(base.subquery())) or 0
    page = base
    if before_id is not None:
        page = page.where(t.c.id < before_id)
    rows = db.execute(page.order_by(t.c.id.desc()).limit(limit + 1)).mappings().all()
    more = len(rows) > limit
    rows = rows[:limit]
    total = db.scalar(select(func.count()).select_from(t)) or 0
    entries = []
    for r in rows:
        index = db.scalar(select(func.count()).select_from(t).where(t.c.id < r["id"])) or 0
        row = dict(r)
        row["applicant_id"] = row.pop("_public_id", None)       # never the sequential id
        entries.append(_entry(t, row, index, r["_reference"]))
    return {"table": t.name, "rows": total, "matched": matched, "entries": entries,
            "next_before_id": rows[-1]["id"] if more and rows else None}


@router.get(
    "/ledger/export.jsonl",
    summary="Export the hash chains as JSON Lines",
    description="One JSON object per line, oldest first, chain by chain (or one chain with "
                "`table`). Each line is exactly the hashed payload -- `table` plus every column "
                "except `id` / `row_hash`, in canonical form -- with `id`, `index` and `row_hash` "
                "added, so anyone can re-derive each hash offline: SHA-256 of the line without "
                "those three keys, as compact JSON with sorted keys. `application/x-ndjson`.",
    response_class=Response,
    responses={200: {"content": {"application/x-ndjson": {}}}},
)
def ledger_export(table: Optional[str] = Query(None, description="One chain only; default all"),
                  db: Session = Depends(get_db)):
    tables = [_table(table)] if table else chained_tables()
    conn = db.connection()
    lines = []
    for t in tables:
        for index, r in enumerate(_pages(conn, t)):
            payload = {"table": t.name}
            for column in hashed_columns(t):
                try:
                    payload[column.name] = _canonical_value(column, r[column.name], raw=True)
                except LedgerUnreadable:
                    payload[column.name] = r[column.name]      # exported as stored; verify reports it
            payload.update({"id": r["id"], "index": index, "row_hash": r["row_hash"]})
            lines.append(json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False))
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    name = f"creditsetu-ledger-{table or 'all'}-{stamp}.jsonl"
    return Response("\n".join(lines) + ("\n" if lines else ""), media_type="application/x-ndjson",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})
