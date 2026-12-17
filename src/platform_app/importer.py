"""Import centre: bring an enterprise's records in from a CSV file, or from the text layer of a
PDF or Word file, with a review step before anything is saved.

* One CSV may hold several kinds of record. A ``record_type`` column names each row's kind
  (accounts, transactions, invoices, payables, debts, assets); a file for a single kind can leave it
  out and pick the kind instead.
* Transactions may name their account ("Cash on hand") instead of its numeric ID, including an
  account that is created by the same file.
* Every row is validated with the same rules as manual entry. Nothing is saved unless the whole file
  is valid, and the save is a single database transaction.
* PDF and Word files are not interpreted: their embedded text and tables are extracted into CSV text
  for the person to correct and then preview like any other CSV. Scanned images are not read.
* The SHA-256 of the submitted source is returned and recorded in the audit trail.
"""
import base64
import binascii
import csv
import hashlib
import io
import re
import zipfile
from datetime import date, datetime
from decimal import Decimal
from xml.etree import ElementTree

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field
from sqlalchemy import select

from .core import audit, current_user, get_db
from .registry import (
    Account, AccountInput, Asset, AssetInput, Debt, DebtInput, ImportBatch, Input, Invoice,
    ObligationInput, Payable, Transaction, TransactionInput, _commit, _link_debt_to_loan, _owner,
    _transaction_values,
)

router = APIRouter()

MAX_ROWS = 500
MAX_CSV_CHARS = 150_000
MAX_FILE_BYTES = 2_000_000
VIRTUAL_ACCOUNT_BASE = 1_000_000_000          # stands in for accounts a file is about to create

# Order matters: accounts first so that later rows can refer to them.
TYPES = {
    "accounts": (Account, AccountInput),
    "debts": (Debt, DebtInput),
    "assets": (Asset, AssetInput),
    "invoices": (Invoice, ObligationInput),
    "payables": (Payable, ObligationInput),
    "transactions": (Transaction, TransactionInput),
}
SINGULAR = {"account": "accounts", "transaction": "transactions", "invoice": "invoices",
            "payable": "payables", "debt": "debts", "loan": "debts", "asset": "assets"}

COLUMNS = {
    "accounts": ["name", "institution", "category", "purpose", "opening_balance", "opening_date", "active"],
    "transactions": ["posted_on", "account", "kind", "category", "amount", "counterparty", "method",
                     "description", "destination_account", "recurring", "reconciled"],
    "invoices": ["reference", "counterparty", "issued_on", "due_on", "amount", "paid_amount", "description"],
    "payables": ["reference", "counterparty", "issued_on", "due_on", "amount", "paid_amount", "description"],
    "debts": ["name", "principal", "annual_rate", "monthly_payment", "opened_on"],
    "assets": ["name", "category", "value", "valued_on", "liquid"],
}
REQUIRED = {
    "accounts": ["name", "category", "opening_balance", "opening_date"],
    "transactions": ["posted_on", "account_id", "kind", "category", "amount"],
    "invoices": ["reference", "counterparty", "issued_on", "due_on", "amount"],
    "payables": ["reference", "counterparty", "issued_on", "due_on", "amount"],
    "debts": ["name", "principal", "annual_rate", "monthly_payment", "opened_on"],
    "assets": ["name", "category", "value", "valued_on"],
}
ALIASES = {
    "account": "account_id", "account_name": "account_id", "from_account": "account_id",
    "destination_account": "destination_account_id", "to_account": "destination_account_id",
    "destination_account_name": "destination_account_id",
}
DATE_FIELDS = {"posted_on", "opening_date", "issued_on", "due_on", "opened_on", "valued_on"}
MONEY_FIELDS = {"amount", "opening_balance", "paid_amount", "principal", "monthly_payment", "value"}


class ImportRequest(Input):
    csv_text: str = Field(min_length=10, max_length=MAX_CSV_CHARS)
    record_type: str | None = None
    preview: bool = True
    source_sha256: str | None = Field(None, pattern=r"^[0-9a-f]{64}$")


class ExtractRequest(Input):
    filename: str = Field(min_length=1, max_length=200)
    content_base64: str = Field(min_length=4, max_length=int(MAX_FILE_BYTES * 1.4))


# ----------------------------------------------------------------------------- helpers

def _header(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", (name or "").strip().lower()).strip("_")


def _clean(field: str, value: str) -> str:
    value = (value or "").strip()
    if field in MONEY_FIELDS:
        value = re.sub(r"(?i)(₹|rs\.?|inr)", "", value).replace(",", "").strip()
    elif field == "annual_rate":
        value = value.replace("%", "").strip()
    elif field in DATE_FIELDS:
        match = re.fullmatch(r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})", value)
        if match:                                    # Indian day-first dates
            day, month, year = (int(g) for g in match.groups())
            try:
                value = date(year, month, day).isoformat()
            except ValueError:
                pass
    return value


def _problems(exc: HTTPException) -> list[str]:
    detail = exc.detail
    if isinstance(detail, str):
        return [detail]
    out = []
    for item in detail if isinstance(detail, list) else [detail]:
        if not isinstance(item, dict):
            out.append(str(item))
            continue
        loc = [str(p) for p in item.get("loc", []) if p != "body"]
        field = loc[-1] if loc else ""
        kind = str(item.get("type", ""))
        msg = str(item.get("msg", "Invalid value")).removeprefix("Value error, ")
        if kind == "missing":
            msg = "is required"
        elif kind.startswith("date"):
            msg = "is not a valid date. Use YYYY-MM-DD or DD-MM-YYYY"
        elif kind in {"decimal_parsing", "decimal_type", "int_parsing", "float_parsing"}:
            msg = "must be a number"
        elif kind == "extra_forbidden":
            msg = "is not a column this record type uses"
        sentence = kind in {"missing", "extra_forbidden"} or kind.startswith("date") or kind.endswith("parsing") \
            or kind.endswith("_type")
        out.append(f"{field} {msg}" if field and sentence else (f"{field}: {msg}" if field else msg))
    return out


def _validate(schema, values: dict):
    from pydantic import ValidationError
    try:
        return schema.model_validate(values)
    except ValidationError as exc:
        raise HTTPException(422, [{"loc": ["body", *e["loc"]], "msg": e["msg"], "type": e["type"]}
                                  for e in exc.errors(include_input=False)]) from exc


def read_csv(text: str, default_type: str | None):
    """Rows as ``(line, record_type, {field: value})`` plus file-level problems."""
    if "\x00" in text:
        raise HTTPException(422, "This does not look like a text CSV file")
    text = text.lstrip("\ufeff")
    try:
        sample = text[:2000]
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t") if sample.count(",") < 1 else csv.excel
    except csv.Error:
        dialect = csv.excel
    reader = csv.reader(io.StringIO(text), dialect)
    try:
        table = [row for row in reader if any(cell.strip() for cell in row)]
    except csv.Error as exc:
        raise HTTPException(422, f"The CSV could not be read: {exc}") from exc
    if len(table) < 2:
        raise HTTPException(422, "The CSV needs a header row and at least one data row")
    if len(table) - 1 > MAX_ROWS:
        raise HTTPException(422, f"At most {MAX_ROWS} rows can be imported at a time")
    headers = [_header(h) for h in table[0]]
    if len(set(headers)) != len(headers) or "" in headers:
        raise HTTPException(422, "The header row has a blank or repeated column name")
    kind = default_type if default_type in TYPES else None
    if "record_type" not in headers and kind is None:
        if {"posted_on", "kind"} <= set(headers) or {"posted_on", "account"} <= set(headers) \
                or {"posted_on", "account_id"} <= set(headers):
            kind = "transactions"
        else:
            raise HTTPException(
                422, "Add a record_type column (accounts, transactions, invoices, payables, debts, "
                     "assets) or choose which kind of record this file holds")
    if "record_type" not in headers:
        wanted = {ALIASES.get(h, h) for h in headers}
        missing = [c for c in REQUIRED[kind] if c not in wanted]
        if missing:
            raise HTTPException(422, f"Required columns for {kind}: {', '.join(REQUIRED[kind])}. "
                                     f"Missing: {', '.join(m.replace('_id', '') for m in missing)}")
    rows = []
    for line, cells in enumerate(table[1:], 2):
        row = dict(zip(headers, cells))
        extra = [c for c in cells[len(headers):] if c.strip()]
        rtype = _header(row.pop("record_type", "") or "") or kind
        rtype = SINGULAR.get(rtype, rtype)
        rows.append((line, rtype, row, bool(extra)))
    return rows


def _shape(rtype: str, row: dict) -> dict:
    out = {}
    for key, value in row.items():
        if key == "":
            continue
        field = ALIASES.get(key, key)
        if key == "date" and rtype == "transactions":
            field = "posted_on"
        value = _clean(field, value)
        if value != "":
            out[field] = value
    return out


def _account_maps(db, enterprise_id: int):
    rows = db.scalars(select(Account).where(Account.enterprise_id == enterprise_id)).all()
    by_name: dict[str, list[Account]] = {}
    for row in rows:
        by_name.setdefault(row.name.strip().lower(), []).append(row)
    return {row.id for row in rows}, by_name, rows


def _resolve(value, ids: set, by_name: dict, pending: dict, label: str):
    """Account numbers and names to an ID; ``pending`` maps names the file itself creates."""
    text = str(value).strip()
    if text.isdigit() and int(text) in ids:
        return int(text)
    key = text.lower()
    matches = by_name.get(key, [])
    if len(matches) > 1:
        raise HTTPException(422, f"{label}: more than one account is called '{text}'. Use its ID")
    if matches:
        return matches[0].id
    if key in pending:
        return pending[key]
    if text.isdigit():
        raise HTTPException(422, f"{label}: there is no account with ID {text} in this enterprise")
    known = sorted({r.name for rows in by_name.values() for r in rows} | {n for n in pending})
    hint = f" Existing accounts: {', '.join(known[:6])}." if known else " Add the account first (record_type accounts)."
    raise HTTPException(422, f"{label}: no account named '{text}'.{hint}")


def _collect(db, enterprise_id: int, rows, include_accounts: bool):
    """Validate every row. Returns (entries, errors, new_accounts); never writes."""
    ids, by_name, existing = _account_maps(db, enterprise_id)
    errors, entries, new_accounts, pending, opening = [], [], [], {}, {}
    seen_refs = {"invoices": {r.reference.lower() for r in db.scalars(
                     select(Invoice).where(Invoice.enterprise_id == enterprise_id))},
                 "payables": {r.reference.lower() for r in db.scalars(
                     select(Payable).where(Payable.enterprise_id == enterprise_id))}}
    fingerprints = set()

    def fail(line, rtype, exc):
        problems = _problems(exc)
        errors.append({"line": line, "record_type": rtype, "problems": problems,
                       "detail": "; ".join(problems)})

    ordered = sorted(rows, key=lambda r: list(TYPES).index(r[1]) if r[1] in TYPES else 99)
    for line, rtype, raw, extra in ordered:
        try:
            if rtype not in TYPES:
                raise HTTPException(422, f"record_type '{rtype}' is not one of: {', '.join(TYPES)}")
            if extra:
                raise HTTPException(422, "This row has more values than the header has columns")
            values = _shape(rtype, raw)
            if rtype == "accounts":
                if not include_accounts:
                    continue
                item = _validate(AccountInput, values)
                key = item.name.strip().lower()
                if key in by_name or key in pending:
                    raise HTTPException(422, f"name: an account called '{item.name}' already exists")
                pending[key] = VIRTUAL_ACCOUNT_BASE + len(pending)
                opening[pending[key]] = item
                new_accounts.append((line, item))
                entries.append({"line": line, "type": rtype, "values": item.model_dump(),
                                "summary": f"{item.name} · opening {item.opening_balance}"})
                continue
            if rtype == "transactions":
                for field in ("account_id", "destination_account_id"):
                    if field in values:
                        values[field] = _resolve(values[field], ids, by_name, pending, field.replace("_id", ""))
                    elif field == "account_id":
                        raise HTTPException(422, "account: name the account (or its ID) for this row")
                item = _validate(TransactionInput, values)
                virtual = [a for a in (item.account_id, item.destination_account_id)
                           if a is not None and a >= VIRTUAL_ACCOUNT_BASE]
                if virtual:
                    for a in virtual:
                        if item.posted_on < opening[a].opening_date:
                            raise HTTPException(422, "posted_on: the date is before the account's opening date")
                    data = item.model_dump()
                    data["fingerprint"] = "|".join(str(data[k]) for k in (
                        "posted_on", "account_id", "destination_account_id", "kind", "amount",
                        "counterparty", "method", "description"))
                else:
                    data = _transaction_values(db, enterprise_id, item)
                if data["fingerprint"] in fingerprints:
                    raise HTTPException(409, "This row repeats an earlier row in the file")
                fingerprints.add(data["fingerprint"])
                entries.append({"line": line, "type": rtype, "values": data,
                                "summary": f"{item.posted_on} · {item.kind} · {item.category} · {item.amount}"})
                continue
            item = _validate(TYPES[rtype][1], values)
            data = item.model_dump()
            if rtype in seen_refs:
                key = item.reference.lower()
                if key in seen_refs[rtype]:
                    raise HTTPException(409, f"reference: '{item.reference}' is already recorded")
                seen_refs[rtype].add(key)
                summary = f"{item.reference} · {item.counterparty} · {item.amount}"
            elif rtype == "debts":
                summary = f"{item.name} · principal {item.principal}"
            else:
                summary = f"{item.name} · {item.value}"
            entries.append({"line": line, "type": rtype, "values": data, "summary": summary})
        except HTTPException as exc:
            fail(line, rtype, exc)
    errors.sort(key=lambda e: e["line"])
    return entries, errors, new_accounts


def _counts(entries):
    counts = {name: 0 for name in TYPES}
    for entry in entries:
        counts[entry["type"]] += 1
    return {k: v for k, v in counts.items() if v}


# ----------------------------------------------------------------------------- endpoints

@router.get("/import/templates")
def templates():
    """Header rows and fictional sample rows for each record type, for download."""
    sample = {
        "accounts": ["Cash on hand", "", "cash", "business", "15000", "2026-04-01", "true"],
        "transactions": ["2026-11-05", "Cash on hand", "income", "Sales", "4200", "Walk-in customers", "cash", "", "", "false", "false"],
        "invoices": ["INV-1001", "Sri Lakshmi Traders", "2026-11-01", "2026-12-01", "25000", "0", "Festival order"],
        "payables": ["BILL-2001", "Karnataka Packaging", "2026-11-03", "2026-12-03", "9000", "0", "Cartons"],
        "debts": ["Working capital loan", "150000", "12.5", "6000", "2026-06-01"],
        "assets": ["Stitching machine", "Equipment", "42000", "2026-10-01", "false"],
    }
    def line(parts):
        return ",".join(f'"{c}"' if "," in c else c for c in parts)
    return {"record_types": [{"type": t, "columns": cols, "example": sample[t],
                              "csv": line(["record_type", *cols]) + "\n" + line([t, *sample[t]])}
                             for t, cols in COLUMNS.items()],
            "notes": ["Dates: YYYY-MM-DD or DD-MM-YYYY.", "Amounts: numbers; ₹ and thousands separators are accepted.",
                      "Transactions name their account (or give its ID). An account may be created by the same file.",
                      "Nothing is saved until every row is valid and you confirm."]}


@router.post("/enterprises/{enterprise_id}/import")
def import_records(enterprise_id: int, payload: ImportRequest, db=Depends(get_db), user=Depends(current_user)):
    _owner(db, user, enterprise_id)
    digest = hashlib.sha256(payload.csv_text.encode()).hexdigest()
    rows = read_csv(payload.csv_text, payload.record_type)
    entries, errors, new_accounts = _collect(db, enterprise_id, rows, include_accounts=True)
    result = {"preview": payload.preview, "accepted": len(entries), "counts": _counts(entries),
              "errors": errors, "sha256": digest, "rows": [
                  {"line": e["line"], "record_type": e["type"], "summary": e["summary"]} for e in entries[:60]]}
    if payload.preview:
        return result
    if errors:
        raise HTTPException(422, {"message": f"{len(errors)} row(s) need attention; nothing was saved", "errors": errors})
    if not entries:
        raise HTTPException(422, "There is nothing to import")

    # One transaction: accounts first, then every other row against the real account IDs.
    try:
        for _, item in new_accounts:
            db.add(Account(enterprise_id=enterprise_id, provenance="imported", **item.model_dump()))
        db.flush()
        final, errors2, _ = _collect(db, enterprise_id, rows, include_accounts=False)
        if errors2:
            db.rollback()
            raise HTTPException(422, {"message": "A row failed on the final check; nothing was saved", "errors": errors2})
        batch = ImportBatch(enterprise_id=enterprise_id, row_count=len(entries), provenance="imported")
        db.add(batch)
        db.flush()
        for entry in final:
            model = TYPES[entry["type"]][0]
            values = entry["values"]
            if model is Transaction:
                db.add(Transaction(enterprise_id=enterprise_id, import_id=batch.id, provenance="imported", **values))
            elif model is Debt:
                debt = Debt(enterprise_id=enterprise_id, provenance="imported", **values)
                db.add(debt)
                db.flush()
                audit(db, user, "created", Debt.__tablename__, debt.id, enterprise_id)
                _link_debt_to_loan(db, user, debt)
            else:
                db.add(model(enterprise_id=enterprise_id, provenance="imported", **values))
        audit(db, user, f"imported {len(entries)} rows (source sha256 {digest[:16]})", "import_batch", batch.id, enterprise_id)
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        raise
    _commit(db, "A record in the file conflicts with one already saved. Nothing was imported")
    return {**result, "preview": False, "batch_id": batch.id}


# ----------------------------------------------------------------------------- PDF and Word

def _docx_tables(data: bytes):
    """Paragraphs and table cells of a .docx, using only the standard library."""
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        info = archive.getinfo("word/document.xml")
        if info.file_size > 20_000_000:
            raise HTTPException(422, "This Word file is too large to read")
        xml = archive.read("word/document.xml")
    except (zipfile.BadZipFile, KeyError) as exc:
        raise HTTPException(422, "This is not a valid .docx file") from exc
    if b"<!DOCTYPE" in xml[:2000].upper() or b"<!ENTITY" in xml.upper():
        raise HTTPException(422, "This Word file contains unsupported markup")
    root = ElementTree.fromstring(xml)

    def text(node):
        return "".join(t.text or "" for t in node.iter(f"{{{ns['w']}}}t")).strip()

    tables = [[[text(c) for c in row.findall("w:tc", ns)] for row in tbl.findall("w:tr", ns)]
              for tbl in root.iter(f"{{{ns['w']}}}tbl")]
    paragraphs = [text(p) for p in root.iter(f"{{{ns['w']}}}p")]
    return [t for t in tables if t], [p for p in paragraphs if p]


def _pdf_tables(data: bytes):
    from pypdf import PdfReader
    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            raise HTTPException(422, "This PDF is password protected")
        # Layout mode keeps the gaps between columns, which is what separates the cells.
        pages = [(page.extract_text(extraction_mode="layout") or "") for page in reader.pages[:30]]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(422, "This PDF could not be read") from exc
    lines = [line.strip() for page in pages for line in page.splitlines() if line.strip()]
    return lines


@router.post("/enterprises/{enterprise_id}/import/extract")
def extract_file(enterprise_id: int, payload: ExtractRequest, db=Depends(get_db), user=Depends(current_user)):
    """Pull the text and tables out of a PDF or Word file into CSV for review. Nothing is saved."""
    _owner(db, user, enterprise_id)
    try:
        data = base64.b64decode(payload.content_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(422, "The file could not be decoded") from exc
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(422, "Files up to 2 MB are supported")
    name = payload.filename.lower()
    digest = hashlib.sha256(data).hexdigest()
    out = io.StringIO()
    writer = csv.writer(out)
    if name.endswith(".docx") and data[:2] == b"PK":
        tables, paragraphs = _docx_tables(data)
        kind = "docx"
        for table in tables:
            for row in table:
                writer.writerow(row)
            writer.writerow([])
        preview_text = "\n".join(paragraphs[:40])
        found = sum(len(t) for t in tables)
    elif name.endswith(".pdf") and data[:5] == b"%PDF-":
        lines = _pdf_tables(data)
        kind = "pdf"
        # A text-layer PDF yields lines, not cells: split on runs of 2+ spaces or tabs, and let the
        # person fix the columns before previewing.
        found = 0
        for line in lines:
            cells = [c.strip() for c in re.split(r"\t| {2,}", line) if c.strip()]
            if len(cells) >= 2:
                writer.writerow(cells)
                found += 1
        preview_text = "\n".join(lines[:40])
        if not lines:
            raise HTTPException(422, "This PDF has no text layer (it may be a scan). Scanned pages are not read. "
                                     "Use a CSV, or type the records in")
    else:
        raise HTTPException(422, "Upload a .csv, .pdf or .docx file")
    audit(db, user, f"extracted {kind} (sha256 {digest[:16]})", "import_source", digest[:12], enterprise_id)
    _commit(db)
    return {"kind": kind, "sha256": digest, "csv_text": out.getvalue(), "rows_found": found,
            "text_preview": preview_text[:3000],
            "note": "Review and correct these rows. The first row must be the column names, "
                    "and nothing is saved until you preview and confirm."}
