"""Check the demo pack against the product's own code. Exit code 1 on any failure.

* Every CSV goes through the real import centre (src/platform_app/importer.py) in preview mode on a
  throwaway SQLite database, is then imported, and a second import must be refused.
* The invalid-examples file must fail on exactly its six lines, one reason each.
* The Command centre figures (registry.overview) must equal the totals the sheets quote.
* The three model scenarios are scored again and must give the recorded decisions.
* Every generated file is scanned for real-looking identifiers, and every PDF must say SAMPLE.

    python demo_pack/verify_pack.py
"""
from __future__ import annotations

import csv
import io
import json
import os
import re
import sys
import tempfile
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
TMP = Path(tempfile.mkdtemp(prefix="creditsetu-pack-"))
os.environ["DATABASE_URL"] = f"sqlite:///{(TMP / 'verify.db').as_posix()}"   # never the real database
os.environ.setdefault("DEMO_MODE", "0")
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(HERE))

from fastapi import HTTPException  # noqa: E402
from sqlalchemy import create_engine, select  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

import story  # noqa: E402
from src.platform_app import core, importer, registry  # noqa: E402,F401
from src.platform_app import workflow, workspace_records  # noqa: E402,F401  (register every table)

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, bool(ok), detail))


engine = create_engine(os.environ["DATABASE_URL"])
core.Base.metadata.create_all(engine)
Session = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
db = Session()
owner = core.User(email="owner@example.invalid", password_hash="-", display_name="Pack owner", role="applicant")
db.add(owner)
db.commit()


def new_enterprise(ent: story.Enterprise, suffix="") -> int:
    profile = {**ent.profile, "name": ent.profile["name"] + suffix,
               "established": date.fromisoformat(ent.profile["established"])}
    row = core.Enterprise(owner_id=owner.id, **profile)
    db.add(row)
    db.commit()
    return row.id


def run(enterprise_id: int, text: str, preview: bool, kind: str | None = None) -> dict:
    request = importer.ImportRequest(csv_text=text, record_type=kind, preview=preview)
    return importer.import_records(enterprise_id, request, db, owner)


def read(name: str) -> str:
    return (HERE / "csv" / name).read_text(encoding="utf-8")


ents = story.build()
totals = json.loads((HERE / "totals.json").read_text(encoding="utf-8"))
ids = {}

# ---------------------------------------------------------------- bundles: preview, import, refuse again
for ent in ents:
    name = f"{ent.key}_bundle.csv" if ent.key == "sri_lakshmi" else "kaveri_millets_bundle.csv"
    text = read(name)
    eid = ids[ent.key] = new_enterprise(ent)
    rows = sum(1 for _ in csv.DictReader(io.StringIO(text)))
    preview = run(eid, text, True)
    check(f"{name}: preview has no errors", preview["errors"] == [], json.dumps(preview["errors"][:3]))
    check(f"{name}: every row accepted", preview["accepted"] == rows, f"{preview['accepted']} of {rows}")
    check(f"{name}: under the 500-row and 150,000-character limits", rows <= 500 and len(text) <= 150_000,
          f"{rows} rows, {len(text)} characters")
    saved = run(eid, text, False)
    check(f"{name}: imports in one batch", saved.get("batch_id") is not None, str(saved.get("counts")))
    again = run(eid, text, True)
    check(f"{name}: a second import is refused", len(again["errors"]) > 0, f"{len(again['errors'])} rows flagged")

    over = registry.overview(eid, None, None, db=db, user=owner)
    want = totals[ent.key]
    for key in ("income", "expense", "cash_balance", "invoices_due", "payables_due", "debt_recorded",
                "monthly_debt_commitments", "liquid_assets"):
        check(f"{ent.key}: command centre {key} = sheet", abs(over[key] - want[key]) < 0.005, f"{over[key]} vs {want[key]}")
    check(f"{ent.key}: net cash flow = sheet", abs(over["cash_flow"] - want["net"]) < 0.005, f"{over['cash_flow']} vs {want['net']}")
    debts = db.scalars(select(registry.Debt).where(registry.Debt.enterprise_id == eid)).all()
    scheduled = [d for d in debts if d.monthly_payment > 0]
    check(f"{ent.key}: debts with a payment get a repayment schedule",
          all(d.loan_id for d in scheduled) and all(d.loan_id is None for d in debts if d.monthly_payment == 0),
          f"{len(scheduled)} scheduled of {len(debts)}")

# ---------------------------------------------------------------- invalid examples: six lines, six reasons
bad = run(ids["sri_lakshmi"], read("transactions_invalid_examples.csv"), True, "transactions")
lines = [e["line"] for e in bad["errors"]]
check("transactions_invalid_examples.csv: exactly lines 2-7 fail", lines == [2, 3, 4, 5, 6, 7],
      "; ".join(f"line {e['line']}: {e['detail']}" for e in bad["errors"]))
check("transactions_invalid_examples.csv: nothing would be saved", bad["accepted"] == 0, f"{bad['accepted']} accepted")

# ---------------------------------------------------------------- transactions-only files after the accounts
for ent in ents:
    eid = new_enterprise(ent, " (accounts only)")
    accounts = "record_type,name,institution,category,purpose,opening_balance,opening_date,active\n" + "".join(
        f"accounts,{a.name},{a.institution},{a.category},{a.purpose},{a.opening_balance},{a.opening_date},true\n"
        for a in ent.accounts)
    run(eid, accounts, False)
    name = f"transactions_{ent.key}.csv"
    preview = run(eid, read(name), True, "transactions")
    check(f"{name}: previews clean once the accounts exist", preview["errors"] == [] and
          preview["accepted"] == len(ent.transactions), f"{preview['accepted']} accepted, {len(preview['errors'])} errors")

# ---------------------------------------------------------------- story rules
for ent in ents:
    balance = {a.name: a.opening_balance for a in ent.accounts}
    lowest = 0
    for t in ent.transactions:
        balance[t["account"]] += t["amount"] if t["kind"] == "income" else -t["amount"]
        if t["kind"] == "transfer":
            balance[t["destination_account"]] += t["amount"]
        lowest = min(lowest, min(balance.values()))
    check(f"{ent.key}: no account ever goes negative", lowest >= 0, f"lowest {lowest}")
    dates = [t["posted_on"] for t in ent.transactions] + [i["issued_on"] for i in ent.invoices + ent.payables] + \
            [d["opened_on"] for d in ent.debts] + [a["valued_on"] for a in ent.assets]
    check(f"{ent.key}: no date after 2026-12-15", max(dates) <= "2026-12-15", max(dates))
    rent = [t for t in ent.transactions if t["category"] == "Rent"]
    instalments = [t["amount"] for t in ent.transactions if t["category"] == "Loan instalment"]
    check(f"{ent.key}: monthly rent and instalment present; instalment matches the debt",
          len(rent) >= 8 and set(instalments) == {ent.debts[0]["monthly_payment"]}, f"{len(rent)} rents, {set(instalments)}")

# ---------------------------------------------------------------- model scenarios
try:
    from src.api.service import get_service
    service = get_service()
    for run_ in json.loads((HERE / "scenarios.json").read_text(encoding="utf-8")):
        result = service.score(run_["inputs"])
        check(f"scenario {run_['reference']}: model still says {run_['decision']}",
              result["decision"] == run_["decision"], f"{result['decision']} {float(result['probability']):.4f}")
except Exception as exc:  # the model bundle is missing: say so rather than pass silently
    check("model scenarios re-scored", False, f"{exc.__class__.__name__}: {exc}")

# ---------------------------------------------------------------- screening texts against the real checks
from src.platform_app.document_review import CHECKS  # noqa: E402

expected_missing = {"disclosure_complete.txt": set(),
                    "disclosure_gap_no_apr_no_cooling_off.txt": {"Annual percentage rate", "Cooling-off period"},
                    "disclosure_gap_no_grievance_contact.txt": {"Grievance contact"}}
for name, want in expected_missing.items():
    text = (HERE / "screening" / name).read_text(encoding="utf-8")
    missing = {label for label, marker, *_ in CHECKS if not re.search(marker, text, re.IGNORECASE)}
    check(f"screening/{name}: misses exactly {sorted(want) or 'nothing'}", missing == want and 25 <= len(text) <= 40_000,
          f"missing {sorted(missing)}")

# ---------------------------------------------------------------- forbidden content
PATTERNS = {
    "GSTIN": r"\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b",
    "Udyam number": r"UDYAM-[A-Z]{2}-\d{2}-\d{7}",
    "IFSC": r"\b[A-Z]{4}0[A-Z0-9]{6}\b",
    "PAN": r"\b[A-Z]{5}\d{4}[A-Z]\b",
    "Aadhaar-like": r"\b\d{4}\s\d{4}\s\d{4}\b",
    "account-number-like digit run": r"(?<![\d.])\d{9,18}(?![\d.])",
    "phone number": r"(?:\+91[\s-]?)?\b[6-9]\d{9}\b",
    "email address": r"[\w.+-]+@[\w-]+\.[\w.]+",
}
from pypdf import PdfReader  # noqa: E402

for path in sorted(p for p in HERE.rglob("*") if p.is_file() and p.suffix in {".csv", ".txt", ".pdf", ".json"}):
    if path.suffix == ".pdf":
        text = "\n".join(page.extract_text() or "" for page in PdfReader(path).pages)
        check(f"{path.relative_to(HERE)}: says SAMPLE", "SAMPLE" in text)
    else:
        text = path.read_text(encoding="utf-8")
    hits = [label for label, pattern in PATTERNS.items() if re.search(pattern, text)]
    check(f"{path.relative_to(HERE)}: no real-looking identifiers", not hits, ", ".join(hits))

db.close()
engine.dispose()
width = max(len(n) for n, _, _ in results)
for name, ok, detail in results:
    print(f"{'PASS' if ok else 'FAIL'}  {name.ljust(width)}  {detail if not ok or os.getenv('VERBOSE') else ''}".rstrip())
failed = sum(1 for _, ok, _ in results if not ok)
print(f"\n{len(results) - failed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
