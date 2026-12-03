"""
Seed a rich, reproducible SHOWCASE world on top of the standard demo seed, so every screen
has something real to show (a mentor walk-through, a viva, a recorded demo).

    python scripts/seed_showcase.py             # after seed_demo, seed_platform_demo, bind
    python scripts/seed_showcase.py --report out.json

Everything goes through the product's own code paths, never raw SQL:
  * applicant history: synthetic applicants (the project's generator) scored by the served
    model and written with persist_score, spread over the last 13 weeks, plus a block of
    simulator rows (source='simulation') so the live-stream KPIs have history;
  * every other action goes through the HTTP API as the role that is allowed to do it
    (officer overrides/notes/escalations, applicant consent/review/teach-back, enterprise
    records, assessments, simulations, improvement plans, passports, grievances, workflows
    worked stage by stage by officer, compliance and supervisor, peer reviews, cohorts,
    field visits, financing options, newsroom watchlists, policies, staff invites ...).

Each step is a feature check: the script prints PASS/FAIL per feature and exits non-zero if
any check fails, so it doubles as an end-to-end smoke test of the whole product.

All data is synthetic. Nothing here is a real person, business or loan.
Requires DEMO_MODE=1 with READ_ONLY=0 (set below when unset) and COOKIE_SECURE=0 (in-process
client over plain HTTP).
"""
from __future__ import annotations

import argparse
import json
import os
import random
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

os.environ.setdefault("DEMO_MODE", "1")
os.environ.setdefault("READ_ONLY", "0")
os.environ.setdefault("RATE_LIMIT_PER_MIN", "0")
os.environ.setdefault("COOKIE_SECURE", "0")
os.environ.setdefault("LOGIN_RATE_PER_MIN", "1000")
os.environ.setdefault("CREDITSETU_WARM_LEGAL", "0")

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

import warnings  # noqa: E402

warnings.filterwarnings("ignore", message=".*httpx2.*")  # starlette's TestClient notice
from fastapi.testclient import TestClient  # noqa: E402

from src import config  # noqa: E402

config.COOKIE_SECURE = False  # read at import time in some modules; the client speaks plain HTTP

from src.api.main import app  # noqa: E402
from src.api.service import get_service, persist_score  # noqa: E402
from src.db.models import Applicant, ConsentEvent  # noqa: E402
from src.db.session import SessionLocal  # noqa: E402
from src.ids import stable_ulid  # noqa: E402
from src.synthetic_generator import MODEL_FEATURES, generate_synthetic_applicants  # noqa: E402

TODAY = date.today()
NOW = datetime.now(timezone.utc).replace(microsecond=0)
RNG = random.Random(2026)

# ----------------------------------------------------------------------------- reporting
RESULTS: list[dict] = []


def check(feature: str, ok: bool, detail: str = "") -> bool:
    RESULTS.append({"feature": feature, "ok": bool(ok), "detail": detail[:300]})
    print(f"{'PASS' if ok else 'FAIL'}  {feature}{'  - ' + detail[:160] if detail and not ok else ''}")
    return ok


class Client:
    """One signed-in persona (its own cookie jar)."""

    def __init__(self, name: str):
        self.name = name
        self.http = TestClient(app, base_url="http://127.0.0.1")
        self.http.headers["Origin"] = "http://127.0.0.1"

    def call(self, method: str, path: str, body=None, expect=(200, 201, 202, 204)):
        r = self.http.request(method, path, json=body)
        if r.status_code not in expect:
            raise RuntimeError(f"{self.name} {method} {path} -> {r.status_code}: {r.text[:300]}")
        if not r.content:
            return None
        try:
            return r.json()
        except ValueError:
            return r.text

    def get(self, path):
        return self.call("GET", path)

    def post(self, path, body=None, expect=(200, 201, 202, 204)):
        return self.call("POST", path, body, expect)

    def put(self, path, body=None):
        return self.call("PUT", path, body)

    def patch(self, path, body=None):
        return self.call("PATCH", path, body)


def try_step(feature: str, fn, *args, **kwargs):
    try:
        out = fn(*args, **kwargs)
        check(feature, True)
        return out
    except Exception as exc:  # noqa: BLE001 - a failed feature is reported, not fatal
        check(feature, False, str(exc))
        return None


def persona(name: str, persona_key: str | None = None, employee_id: str | None = None) -> Client:
    c = Client(name)
    if persona_key:
        c.post("/api/auth/demo-login", {"persona": persona_key})
    else:
        c.post("/api/auth/demo-staff", {"employee_id": employee_id})
    return c


# ----------------------------------------------------------------------------- applicants
FIRST = ["Aarav", "Diya", "Kabir", "Meena", "Ravi", "Sunita", "Imran", "Lakshmi", "Gurpreet", "Fatima",
         "Arjun", "Pooja", "Suresh", "Anjali", "Mohan", "Kavya", "Rahul", "Nisha", "Vijay", "Rekha"]


def seed_applicant_history(n_live: int = 220, n_sim: int = 60) -> dict:
    """Synthetic applicants scored by the served model, spread over the last 13 weeks."""
    service = get_service()
    df = generate_synthetic_applicants(n_live + n_sim, seed=2027)
    cols = [c for c in MODEL_FEATURES] + (["age"] if "age" in df.columns else [])
    rows = df[cols].to_dict("records")
    db = SessionLocal()
    out = {"live": 0, "simulation": 0, "decisions": {"APPROVE": 0, "REFER": 0, "REJECT": 0}}
    try:
        start = NOW - timedelta(days=91)
        span_s = int((NOW - timedelta(hours=3) - start).total_seconds())
        stamps = sorted(start + timedelta(seconds=RNG.randrange(span_s)) for _ in range(n_live + n_sim))
        # Busier recent weeks: more volume as the pilot grows.
        for i, (inputs, at) in enumerate(zip(rows, stamps)):
            inputs = {k: (round(float(v), 4) if isinstance(v, float) else float(v)) for k, v in inputs.items()}
            inputs["loan_amount_requested"] = float(round(inputs["loan_amount_requested"], -2))
            simulated = i % ((n_live + n_sim) // max(n_sim, 1)) == 0 and out["simulation"] < n_sim
            source = "simulation" if simulated else "live"
            ref = f"SIM-2026-{out['simulation'] + 1}" if simulated else f"CS-{at:%y%m}-{out['live'] + 1:04d}"
            result = service.score(inputs, with_stability=False)
            applicant = Applicant(reference=ref, source=source, created_at=at,
                                  public_id=stable_ulid(f"applicant:{ref}", int(at.timestamp() * 1000)),
                                  **inputs)
            db.add(applicant)
            db.flush()
            persist_score(db, applicant, result, source=source, scored_at=at + timedelta(minutes=RNG.randint(1, 4)))
            if not simulated:
                db.add(ConsentEvent(applicant=applicant, actor=f"applicant:{applicant.public_id}",
                                    decision=True, human_review=True, research=RNG.random() < 0.55,
                                    created_at=at + timedelta(seconds=30)))
                db.commit()
            out[source] += 1
            out["decisions"][result["decision"]] += 1
        return out
    finally:
        db.close()


OVERRIDE_REASONS = {
    "APPROVE": [
        "Verified six months of UPI statements in person; collections are steadier than the model's inputs show.",
        "Supplier confirmed a standing order book for the festive quarter; repayment source documented.",
        "Business vintage under-reported at intake; Udyam certificate shows the shop opened earlier.",
    ],
    "REJECT": [
        "Existing informal debt disclosed at interview; monthly obligations exceed free cash flow.",
        "Requested amount is four times monthly turnover; asked the applicant to reapply for a smaller ticket.",
        "Could not verify the stated business address on the field visit.",
    ],
}
NOTES = [
    "Called the applicant; documents promised by Friday.",
    "Recharge pattern looks seasonal (harvest months); asked for last year's statements.",
    "Applicant prefers Hindi; explained the range and the review process on the phone.",
    "GST returns filed late twice; not a decline reason on its own.",
]


def officer_work(rohan: Client) -> dict:
    rows = rohan.get("/api/applicants?limit=500")
    refers = [r for r in rows if r.get("latest") and r["latest"]["decision"] == "REFER"
              and not r["reference"].startswith("DEMO-")]
    refers.sort(key=lambda r: r["latest"]["scored_at"])
    counts = {"override": 0, "note": 0, "escalate": 0, "access": 0, "consent": 0, "rescore": 0}
    keep_pending = max(14, len(refers) // 4)          # the newest refers stay in the queue
    worked = refers[:-keep_pending] if len(refers) > keep_pending else []
    for i, row in enumerate(worked):
        aid = row["applicant_id"]
        rohan.post(f"/api/applicants/{aid}/access", {"what": "reasons"})
        counts["access"] += 1
        if i % 3 == 0:
            rohan.post(f"/api/applicants/{aid}/note", {"reason": RNG.choice(NOTES), "action": "note"})
            counts["note"] += 1
        decision = "APPROVE" if RNG.random() < 0.62 else "REJECT"
        rohan.post(f"/api/applicants/{aid}/override", {"decision": decision, "reason": RNG.choice(OVERRIDE_REASONS[decision])})
        counts["override"] += 1
    pending = refers[-keep_pending:]
    for row in pending[:3]:
        rohan.post(f"/api/applicants/{row['applicant_id']}/note",
                   {"reason": "Large ticket for a new business; needs a second pair of eyes.", "action": "escalate"})
        counts["escalate"] += 1
    for row in pending[3:7]:
        rohan.post(f"/api/applicants/{row['applicant_id']}/access", {"what": "application"})
        counts["access"] += 1
    # A couple of rescores (same inputs, current model) show the rescore path in the ledger.
    for row in [r for r in rows if r["reference"].startswith("CS-")][:2]:
        rohan.post(f"/api/applicants/{row['applicant_id']}/rescore")
        counts["rescore"] += 1
    return counts


def _find_inputs(obj):
    """The feature dict inside /api/me/applicant, wherever the response nests it."""
    if isinstance(obj, dict):
        if all(k in obj for k in MODEL_FEATURES):
            return {k: obj[k] for k in MODEL_FEATURES}
        for v in obj.values():
            found = _find_inputs(v)
            if found:
                return found
    return None


def asha_actions(asha: Client) -> None:
    me = try_step("applicant: read my application", asha.get, "/api/me/applicant")
    try_step("applicant: data-source sync (UPI)", asha.post, "/api/me/data-sources/sync", {"source": "upi"})
    try_step("applicant: teach-back comprehension check", asha.post, "/api/me/teachback",
             {"language": "hi", "q1_choice": "review", "q2_choice": "estimate_only"})
    try_step("applicant: request a human review", asha.post, "/api/me/review-request",
             {"message": "My GST returns for March were late because of a festival closure. Please look again."})
    inputs = _find_inputs(me) if me else None
    if inputs:
        try_step("applicant: what-if (one change)", asha.post, "/api/whatif", {**inputs, "transaction_frequency": 12.0})
    for path in ("/api/me/timeline", "/api/me/data-sources", "/api/me/passport"):
        try_step(f"applicant: GET {path}", asha.get, path)


# ----------------------------------------------------------------------------- platform
NEW_ENTERPRISES = (
    {"name": "Patel Mobile Repairs", "category": "Services", "sector": "Electronics repair", "structure": "Proprietorship",
     "established": "2022-02-14", "employee_count": 2, "state": "Gujarat", "district": "Ahmedabad", "pin": "380009",
     "gst_status": "registered", "operating_model": "physical", "description": "Phone and appliance repair counter near the bus stand."},
    {"name": "Sharma Bakery", "category": "Manufacturing", "sector": "Food processing", "structure": "Proprietorship",
     "established": "2016-09-01", "employee_count": 8, "state": "Rajasthan", "district": "Jaipur", "pin": "302001",
     "gst_status": "registered", "operating_model": "hybrid", "seasonal": True, "description": "Bread, rusks and festival sweets for local shops."},
    {"name": "Das Fish Traders", "category": "Retail", "sector": "Fisheries", "structure": "Proprietorship",
     "established": "2018-05-20", "employee_count": 4, "state": "West Bengal", "district": "Howrah", "pin": "711101",
     "gst_status": "not_registered", "operating_model": "physical", "seasonal": True, "description": "Wholesale fresh fish to market vendors."},
    {"name": "Gill Agro Equipment", "category": "Services", "sector": "Farm equipment rental", "structure": "Partnership",
     "established": "2014-03-10", "employee_count": 11, "state": "Punjab", "district": "Ludhiana", "pin": "141001",
     "gst_status": "registered", "operating_model": "physical", "seasonal": True, "description": "Tractor and harvester rental by the hour."},
    {"name": "Gowda Silk Weavers", "category": "Manufacturing", "sector": "Textiles", "structure": "Cooperative",
     "established": "2012-07-07", "employee_count": 15, "state": "Karnataka", "district": "Ramanagara", "pin": "562159",
     "gst_status": "registered", "operating_model": "hybrid", "description": "Handloom silk sarees sold to retailers and online."},
    {"name": "Bora Tea Stall", "category": "Retail", "sector": "Food & beverage", "structure": "Proprietorship",
     "established": "2023-01-26", "employee_count": 1, "state": "Assam", "district": "Kamrup Metropolitan", "pin": "781001",
     "gst_status": "not_declared", "operating_model": "physical", "description": "Tea and snacks stall next to a college gate."},
)

# Approximate district centres (public geography), used only for the demo map pins.
LOCATIONS = {
    "Mumbai Suburban": (19.12, 72.85), "Coimbatore": (11.02, 76.96), "Ernakulam": (9.98, 76.28), "Pune": (18.52, 73.86),
    "Lucknow": (26.85, 80.95), "Rangareddy": (17.39, 78.33), "Ahmedabad": (23.03, 72.58), "Jaipur": (26.91, 75.79),
    "Howrah": (22.59, 88.31), "Ludhiana": (30.90, 75.86), "Ramanagara": (12.72, 77.28), "Kamrup Metropolitan": (26.14, 91.74),
}

# Monthly scale (rupees of counter sales) and a seasonal shape per sector, so charts differ.
SCALE = {"Food & grocery": 190000, "Textiles": 420000, "Electrical services": 140000, "Dairy": 260000,
         "Handicrafts": 160000, "Poultry": 230000, "Electronics repair": 90000, "Food processing": 310000,
         "Fisheries": 280000, "Farm equipment rental": 520000, "Food & beverage": 45000}
FESTIVE = {9: 1.25, 10: 1.45, 11: 1.3, 3: 1.1}             # Navratri/Diwali/wedding season, March close
HARVEST = {4: 1.5, 5: 1.3, 10: 1.6, 11: 1.4, 6: 0.7, 7: 0.6}  # rabi and kharif harvests


def months_back(n: int) -> list[date]:
    first = TODAY.replace(day=1)
    out = []
    for i in range(n, 0, -1):
        y, m = first.year, first.month - i
        while m <= 0:
            m += 12
            y -= 1
        out.append(date(y, m, 1))
    return out


def ledger_csv(account_id: int, sector: str, seasonal: bool, rng: random.Random) -> tuple[str, int]:
    scale = SCALE.get(sector, 150000)
    shape = HARVEST if sector in {"Farm equipment rental", "Dairy", "Poultry"} else FESTIVE
    lines = ["posted_on,account_id,kind,amount,category,counterparty,method,description,recurring,reconciled"]
    growth = 1.0
    for month in months_back(12):
        growth *= 1 + rng.uniform(-0.01, 0.035)
        factor = growth * (shape.get(month.month, 1.0) if seasonal or rng.random() < 0.5 else 1.0)
        sales = scale * factor
        upi_share = rng.uniform(0.35, 0.7)
        rows = [
            (5, "income", round(sales * (1 - upi_share) * 0.5, -2), "Counter sales", "Walk-in customers", "cash", "Cash sales (first half)"),
            (12, "income", round(sales * upi_share, -2), "UPI collections", "UPI customers", "upi", "Digital collections"),
            (20, "income", round(sales * (1 - upi_share) * 0.5, -2), "Counter sales", "Walk-in customers", "cash", "Cash sales (second half)"),
            (8, "expense", round(sales * rng.uniform(0.45, 0.55), -2), "Supplier payment", "Regular supplier", "bank_transfer", "Stock and raw material"),
            (3, "expense", round(scale * 0.12, -2), "Rent and utilities", "Landlord", "bank_transfer", "Rent power and water"),
            (28, "expense", round(scale * rng.uniform(0.14, 0.18), -2), "Wages", "Staff", "cash", "Monthly wages"),
        ]
        if rng.random() < 0.35:
            rows.append((15, "expense", round(scale * rng.uniform(0.03, 0.09), -2), "Equipment and repairs", "Local workshop", "upi", "Maintenance"))
        for day, kind, amount, category, counterparty, method, description in rows:
            posted = month.replace(day=min(day, 28))
            if posted > TODAY:
                continue
            recurring = category in {"Rent and utilities", "Wages"}
            lines.append(f"{posted.isoformat()},{account_id},{kind},{amount:.2f},{category},{counterparty},{method},{description},"
                         f"{'true' if recurring else 'false'},{'true' if rng.random() < 0.7 else 'false'}")
    return "\n".join(lines) + "\n", len(lines) - 1


def enterprise_books(owner: Client, ent: dict, rng: random.Random) -> dict:
    eid = ent["id"]
    base = f"/api/platform/enterprises/{eid}"
    opened = months_back(13)[0]
    accounts = _items(owner.get(f"{base}/accounts"))
    main = next((a for a in accounts if a.get("name") == "Main business account"), None)
    if main is None:
        main = owner.post(f"{base}/accounts", {"name": "Main business account", "institution": "CreditSetu Demo Bank",
                                               "category": "bank", "opening_balance": "50000.00",
                                               "opening_date": opened.isoformat()})
        accounts = _items(owner.get(f"{base}/accounts"))
    acc = main["id"]
    if not any(a.get("category") == "wallet" for a in accounts):
        owner.post(f"{base}/accounts", {"name": "UPI wallet", "institution": "Demo Payments", "category": "wallet",
                                        "opening_balance": "5000.00", "opening_date": (TODAY - timedelta(days=380)).isoformat()})
    csv_text, n = ledger_csv(acc, ent["sector"], bool(ent.get("seasonal")), rng)
    owner.post(f"{base}/transactions/import", {"csv_text": csv_text, "preview": False})
    scale = SCALE.get(ent["sector"], 150000)
    buyers = ["Metro Wholesale", "Shree Ganesh Traders", "City Hospital Canteen", "Online marketplace", "School canteen", "Hotel Annapurna"]
    for k in range(6):
        issued = TODAY - timedelta(days=15 + k * 22)
        amount = round(scale * rng.uniform(0.08, 0.25), -2)
        paid = amount if k >= 3 else (round(amount * 0.4, -2) if k == 2 else 0)
        owner.post(f"{base}/invoices", {"reference": f"INV-{eid:02d}-{k + 1:03d}", "counterparty": buyers[k],
                                        "issued_on": issued.isoformat(), "due_on": (issued + timedelta(days=30)).isoformat(),
                                        "amount": f"{amount:.2f}", "paid_amount": f"{paid:.2f}", "description": "Goods supplied on credit"})
    for k in range(4):
        issued = TODAY - timedelta(days=10 + k * 25)
        amount = round(scale * rng.uniform(0.1, 0.3), -2)
        owner.post(f"{base}/payables", {"reference": f"PO-{eid:02d}-{k + 1:03d}", "counterparty": ["Regular supplier", "Packaging Co", "Transporter", "Power utility"][k],
                                        "issued_on": issued.isoformat(), "due_on": (issued + timedelta(days=21)).isoformat(),
                                        "amount": f"{amount:.2f}", "paid_amount": f"{amount if k >= 2 else 0:.2f}"})
    owner.post(f"{base}/debts", {"name": "Gold loan (family)", "principal": f"{round(scale * 0.4, -3):.2f}", "annual_rate": "14.500",
                                 "monthly_payment": f"{round(scale * 0.03, -2):.2f}", "opened_on": (TODAY - timedelta(days=300)).isoformat()})
    owner.post(f"{base}/assets", {"name": "Shop fittings and equipment", "category": "Equipment", "value": f"{round(scale * 1.2, -3):.2f}",
                                  "valued_on": (TODAY - timedelta(days=60)).isoformat(), "liquid": False})
    owner.post(f"{base}/assets", {"name": "Stock on hand", "category": "Inventory", "value": f"{round(scale * 0.6, -3):.2f}",
                                  "valued_on": (TODAY - timedelta(days=5)).isoformat(), "liquid": True})
    return {"transactions": n, "account_id": acc}


def loan_with_repayments(owner: Client, eid: int, principal: float, months_ago: int) -> None:
    base = f"/api/platform/enterprises/{eid}"
    first_due = months_back(months_ago)[0] + timedelta(days=4)
    loan = owner.post(f"{base}/loans", {"name": "Working capital loan", "principal": f"{principal:.2f}", "annual_rate": "12.000",
                                        "months": 18, "first_due": first_due.isoformat()})
    loan_id = loan.get("id") if isinstance(loan, dict) else None
    emi = round(principal / 18 * 1.1, -2)
    for k, month in enumerate(months_back(months_ago)):
        paid_on = month + timedelta(days=4 + (k % 3))
        if paid_on >= TODAY:
            break
        owner.post(f"{base}/repayments", {"loan_id": loan_id, "amount": f"{emi:.2f}", "paid_on": paid_on.isoformat(),
                                          "reference": f"EMI-{eid:02d}-{k + 1:02d}"})


def features_for(sector: str, step: int, rng: random.Random) -> dict:
    """An assessment profile that improves a little at each step (the business's journey)."""
    return {
        "recharge_interval_cv": round(max(0.05, 0.55 - 0.12 * step + rng.uniform(-0.05, 0.05)), 3),
        "transaction_frequency": round(10 + 7 * step + rng.uniform(-2, 4), 1),
        "transaction_amount_stability": round(max(0.2, 0.9 - 0.12 * step + rng.uniform(-0.05, 0.05)), 3),
        "inventory_turnover_sim": round(4 + 1.2 * step + rng.uniform(-0.5, 0.5), 2),
        "digital_engagement_score": round(min(0.95, 0.25 + 0.15 * step + rng.uniform(-0.04, 0.04)), 3),
        "loan_amount_requested": float(min(150000, round(SCALE.get(sector, 150000) * 0.3, -3))),
        "business_vintage_months": float(36 + 6 * step),
    }


def _items(value):
    if isinstance(value, dict):
        for key in ("items", "rows", "records", "results", "enterprises", "workflows", "cohorts"):
            if isinstance(value.get(key), list):
                return value[key]
    return value if isinstance(value, list) else []


def work_workflow(wf_id: int, actors: dict[str, Client], ids: dict[str, int], depth: int, label: str) -> str:
    """Move one review through its stages as the people allowed to do each one.
    depth 0: just submitted; 1: intake + financial done; 2: + documents (peer review asked);
    3: + assessment and compliance; 4: signed off by the supervisor (review complete)."""
    officer, compliance, supervisor = actors["officer"], actors["compliance"], actors["supervisor"]

    def snap(who: Client):
        return who.get(f"/api/platform/workflows/{wf_id}")

    def task(s, kind):
        return next(t for t in s["tasks"] if t["task_type"] == kind)

    def done(who: Client, kind: str, note: str | None = None):
        s = snap(who)
        t = task(s, kind)
        body = {"status": "completed"}
        if t.get("evidence_required") or note:
            body["evidence_note"] = note or "Evidence on file"
        who.patch(f"/api/platform/workflows/{wf_id}", {"version": s["version"], "op": "update_task", "task_id": t["id"], "task": body})

    def comment(who: Client, body: str, kind: str | None = None):
        s = snap(who)
        payload = {"version": s["version"], "op": "comment", "body": body}
        if kind:
            payload["task_id"] = task(s, kind)["id"]
        who.patch(f"/api/platform/workflows/{wf_id}", payload)

    if depth >= 1:
        done(officer, "intake")
        done(officer, "financial", "Twelve months of bank and UPI statements reconciled with the ledger")
        comment(officer, "Turnover matches the ledger within 3%. Festive peak explains October.", "financial")
    if depth >= 2:
        s = snap(supervisor)
        doc = task(s, "document")
        supervisor.patch(f"/api/platform/workflows/{wf_id}", {"version": s["version"], "op": "request_review", "task_id": doc["id"],
                                                               "reviewer_id": ids["compliance"], "body": "Please check the Udyam certificate and the shop lease."})
        s = snap(compliance)
        review = next(r for r in s["peer_reviews"] if r["response"] is None)
        compliance.patch(f"/api/platform/workflows/{wf_id}", {"version": s["version"], "op": "submit_review", "review_id": review["id"],
                                                               "body": "Udyam and lease verified; names match.", "recommendation": "proceed"})
        done(officer, "document", "Udyam certificate, shop lease and PAN verified")
    if depth >= 3:
        done(officer, "assessment", "Model range and reasons reviewed; no adverse flags")
        done(compliance, "compliance", "KYC, consent and fair-practice checks complete")
        comment(compliance, "Consent on file; grievance channel explained to the borrower.")
    if depth >= 4:
        done(supervisor, "decision", f"Sanctioned as requested ({label})")
    return snap(supervisor)["status"]


def seed_platform(asha: Client, rohan: Client, admin: Client, supervisor: Client, compliance: Client) -> dict:
    rng = random.Random(7)
    out: dict = {}
    me = {name: c.get("/api/platform/auth/me") for name, c in
          (("officer", rohan), ("admin", admin), ("supervisor", supervisor), ("compliance", compliance), ("applicant", asha))}
    ids = {k: (v.get("user") or v).get("id") for k, v in me.items()}

    existing = _items(asha.get("/api/platform/enterprises"))
    names = {e["name"] for e in existing}
    for spec in NEW_ENTERPRISES:
        if spec["name"] in names:
            continue
        body = {**spec, "address": "Main bazaar", "revenue_source": "Sales"}
        if try_step(f"registry: create enterprise ({spec['name']})", asha.post, "/api/platform/enterprises", body) is None:
            continue
    enterprises = _items(asha.get("/api/platform/enterprises"))
    out["enterprises"] = len(enterprises)
    for ent in enterprises:  # staff can see every enterprise
        for uid in (ids["officer"], ids["admin"], ids["supervisor"], ids["compliance"]):
            try:
                admin.post(f"/api/platform/enterprises/{ent['id']}/members", {"user_id": uid}, expect=(200, 201, 204, 409))
            except RuntimeError:
                pass

    policies = _items(admin.get("/api/platform/policies"))
    try_step("governance: publish policy v2026.2", admin.post, "/api/platform/policies",
             {"name": "Demo responsible lending policy", "version": "2026.2", "effective_on": TODAY.replace(day=1).isoformat(),
              "description": "Adds a cooling-off period, a Hindi and regional-language key fact statement, and a 30-day grievance SLA."})
    policies = _items(admin.get("/api/platform/policies"))
    policy_id = max(p["id"] for p in policies) if policies else None

    schemes = asha.get("/api/platform/schemes")
    scheme_ids = [s.get("id") or s.get("scheme") for s in _items(schemes)] if schemes else []

    stats = {"transactions": 0, "assessments": 0, "improvements": 0, "passports": 0, "grievances": 0, "simulations": 0}
    for n, ent in enumerate(enterprises):
        eid, base = ent["id"], f"/api/platform/enterprises/{ent['id']}"
        books = try_step(f"books: ledger, invoices, payables, debts, assets ({ent['name']})", enterprise_books, asha, ent, rng)
        if books:
            stats["transactions"] += books["transactions"]
        if n % 2 == 0 and n > 0:
            try_step(f"books: loan and repayments, by the officer ({ent['name']})", loan_with_repayments, rohan, eid,
                     float(round(SCALE.get(ent["sector"], 150000) * 0.8, -3)), 6 + n % 4)
        lat, lon = LOCATIONS.get(ent["district"], (22.5, 79.0))
        try_step(f"map: location ({ent['name']})", asha.put, f"{base}/location",
                 {"latitude": lat + rng.uniform(-0.03, 0.03), "longitude": lon + rng.uniform(-0.03, 0.03),
                  "purpose": "Show my shop to lenders reviewing my application", "share_on_map": True})
        assessment_ids = []
        for step in range(3 if n < 8 else 2):
            res = try_step(f"assessment: score step {step + 1} ({ent['name']})", asha.post, f"{base}/assessments",
                           {"features": features_for(ent["sector"], step, rng), "sample_label": f"Quarterly check {step + 1}",
                            "input_sources": {"transaction_frequency": "manual_entry"}})
            if res:
                assessment_ids.append(res.get("id"))
                stats["assessments"] += 1
        sales = SCALE.get(ent["sector"], 150000)
        if try_step(f"simulation: stress test ({ent['name']})", asha.post, f"{base}/simulations",
                    {"name": "Monsoon slowdown", "amount": f"{sales * 0.6:.0f}", "annual_rate": "13", "months": 18,
                     "monthly_income": f"{sales:.0f}", "monthly_expense": f"{sales * 0.82:.0f}", "revenue_shock": "-0.2",
                     "expense_shock": "0.05", "investment_cost": f"{sales * 0.3:.0f}",
                     "incremental_monthly_income": f"{sales * 0.06:.0f}", "incremental_monthly_expense": f"{sales * 0.01:.0f}"}):
            stats["simulations"] += 1
        if assessment_ids and assessment_ids[0]:
            plan = None
            for aid in assessment_ids:
                try:
                    plan = asha.post(f"{base}/improvements", {"assessment_id": aid, "name": "Six-month improvement plan",
                                                              "target_date": (TODAY + timedelta(days=180)).isoformat()})
                    break
                except RuntimeError:
                    continue
            check(f"improvement plan from model recourse ({ent['name']})", plan is not None,
                  "no assessment had a feasible recourse" if plan is None else "")
            if plan:
                stats["improvements"] += 1
                done_actions = [0] if n % 3 else ([0, 1] if len(plan.get("actions", [])) > 1 else [0])
                if n % 4 != 3:
                    try_step(f"improvement: record progress ({ent['name']})", asha.put, f"{base}/improvements/{plan['id']}/progress",
                             {"version": plan.get("version", 1), "completed": done_actions})
        if n % 2 == 0 and try_step(f"passport: share link ({ent['name']})", asha.post, f"{base}/passports", {"valid_for_hours": 72}):
            stats["passports"] += 1
        if policy_id:
            try_step(f"consent: accept policy ({ent['name']})", asha.post, f"{base}/consents", {"policy_id": policy_id, "granted": True})
        if scheme_ids:
            try_step(f"financing: track a scheme ({ent['name']})", asha.put, f"{base}/financing-options/{scheme_ids[n % len(scheme_ids)]}",
                     {"amount": int(sales * 0.5), "stage": ["researching", "collecting_documents", "contacted_lender"][n % 3],
                      "note": "Asked the branch for the document checklist."})

    # Grievances: some open, some under review, some resolved (reviewed by compliance).
    grievances = [
        ("Interest rate not explained in Hindi", "The key fact statement was only in English. I could not follow the charges."),
        ("Application waiting too long", "Submitted three weeks ago and nobody has called me."),
        ("Wrong business vintage recorded", "My shop opened in 2016, but the record says 2021."),
        ("Asked for documents twice", "I uploaded my lease already and was asked again."),
        ("Recovery agent called late at night", "An agent called after 9 pm about a missed instalment."),
    ]
    for k, (subject, detail) in enumerate(grievances):
        ent = enterprises[k % len(enterprises)]
        base = f"/api/platform/enterprises/{ent['id']}"
        g = try_step(f"grievance: raise ({subject})", asha.post, f"{base}/grievances", {"subject": subject, "detail": detail})
        if not g:
            continue
        stats["grievances"] += 1
        if k in (0, 2, 4):
            g2 = try_step("grievance: move to review (compliance)", compliance.put, f"{base}/grievances/{g['id']}/review",
                          {"version": g.get("version", 1), "status": "under_review", "resolution": "Called the borrower; collecting the facts."})
            if g2 and k in (0, 2):
                try_step("grievance: resolve (compliance)", compliance.put, f"{base}/grievances/{g['id']}/review",
                         {"version": g2.get("version", 2), "status": "resolved",
                          "resolution": "Corrected the record and re-sent the key fact statement in Hindi."})
    out.update(stats)

    # Review workflows at every stage (the assessment workflow).
    actors = {"officer": rohan, "compliance": compliance, "supervisor": supervisor}
    titles = ["Festive stock build", "New weaving loom", "Cold storage upgrade", "Second delivery van", "Shop renovation",
              "Harvester down payment", "Working capital top-up", "Solar panels for the bakery"]
    cats = ["working_capital", "equipment", "equipment", "equipment", "enterprise", "equipment", "working_capital", "equipment"]
    wf_status = []
    for k, title in enumerate(titles):
        ent = enterprises[(k + 1) % len(enterprises)]
        amount = round(SCALE.get(ent["sector"], 150000) * (0.5 + 0.15 * k), -3)
        wf = try_step(f"workflow: submit application ({title})", asha.post, "/api/platform/workflows",
                      {"enterprise_id": ent["id"], "title": title, "requested_amount": f"{amount:.2f}", "tenure_months": 12 + 6 * (k % 3),
                       "purpose": title, "financing_category": cats[k], "justification": "Demand is up; the plan pays back from monthly sales.",
                       "repayment_source": "Monthly sales and UPI collections",
                       "allocations": [{"purpose": "Equipment or stock", "amount": f"{amount * 0.8:.2f}"},
                                       {"purpose": "Contingency", "amount": f"{amount * 0.2:.2f}"}]})
        if not wf:
            continue
        wf_id = wf.get("id") or wf.get("workflow_id") or (wf.get("workflow") or {}).get("id")
        depth = [0, 1, 2, 3, 4, 4, 2, 1][k]
        status = try_step(f"workflow: work to stage {depth} ({title})", work_workflow, wf_id, actors, ids, depth, title)
        wf_status.append(status)
        if k == 4 and status:
            try_step("workflow: save as template", supervisor.post, "/api/platform/workflow-templates",
                     {"workflow_id": wf_id, "name": "Equipment loan review (standard)"})
    # Asha's own review (the one the Workflow page opens first) waits for the supervisor's sign-off.
    listed = _items(supervisor.get(f"/api/platform/workflows?enterprise_id={enterprises[0]['id']}"))
    first_wf = min((w.get("id") or w.get("workflow_id") for w in listed), default=None) if listed else None
    if first_wf:
        wf_status.append(try_step("workflow: work Asha's review to supervisor sign-off", work_workflow,
                                  first_wf, actors, ids, 3, "Working capital for festive stock"))
    out["workflows"] = wf_status

    # Field visits on the map, for open document tasks.
    for k, ent in enumerate(enterprises[:5]):
        base = f"/api/platform/enterprises/{ent['id']}"
        opts = try_step(f"map: review options ({ent['name']})", rohan.get, f"{base}/map/review-options")
        tasks_ = _items(opts.get("tasks") if isinstance(opts, dict) else opts) if opts else []
        for v, (title, days) in enumerate((("Verify shop and stock", 2), ("Meet the main supplier", 6))[: 2 if k == 0 else 1]):
            if not tasks_:
                break
            visit = try_step(f"map: schedule field visit ({ent['name']})", rohan.post, f"{base}/map/visits",
                             {"task_id": tasks_[0]["id"], "reviewer_id": ids["officer"], "title": title,
                              "scheduled_on": (TODAY + timedelta(days=days)).isoformat(), "note": "Bring the lease copy."})
            if visit and k == 1:
                try_step("map: complete field visit", rohan.patch, f"{base}/map/visits/{visit['id']}",
                         {"version": visit.get("version", 1), "status": "completed", "note": "Shop and stock verified."})

    # Cohorts and shared cohort reviews.
    by_sector = try_step("cohort: create (textiles)", admin.post, "/api/platform/cohorts", {"name": "Textile units", "sector": "Textiles"})
    try_step("cohort: create as the officer (Food businesses)", rohan.post, "/api/platform/cohorts",
             {"name": "Food businesses", "sector": "Food & grocery"})
    try_step("cohort: create as the officer (West and North)", rohan.post, "/api/platform/cohorts",
             {"name": "West and North pilot", "enterprise_ids": [e["id"] for e in enterprises
                                                                  if e["state"] in {"Maharashtra", "Gujarat", "Rajasthan", "Punjab"}]})
    try_step("cohort: create (Maharashtra pilot)", admin.post, "/api/platform/cohorts",
             {"name": "Maharashtra pilot", "enterprise_ids": [e["id"] for e in enterprises if e["state"] == "Maharashtra"]})
    if by_sector:
        cid = by_sector.get("id")
        tex = next((e for e in enterprises if e["sector"] == "Textiles"), enterprises[0])
        try_step("cohort review: note", admin.post, f"/api/platform/cohort-reviews/{cid}",
                 {"enterprise_id": tex["id"], "kind": "finding", "note": "Power-loom units show lower UPI share than handloom."})
        try_step("cohort review: share with supervisor", admin.post, f"/api/platform/cohort-reviews/{cid}/grant", {"reviewer_id": ids["supervisor"]})

    # Science: optimisation run (counterfactual search) and an improvement plan from it.
    first = enterprises[0]
    run = try_step("model lab: optimisation run", asha.post, f"/api/platform/enterprises/{first['id']}/optimisations",
                   {"features": {**features_for(first["sector"], 1, rng), "loan_amount_requested": 60000.0}, "name": "Cheapest path to approval",
                    "x": "transaction_frequency", "y": "recharge_interval_cv", "resolution": 15, "budget": 3, "max_changes": 2})
    if run:
        detail = asha.get(f"/api/platform/optimisations/{run['id']}")
        best = detail.get("best_target_id") or (detail.get("result") or {}).get("best_target_id")
        cands = [{"id": best}] if best else []
        check("model lab: optimisation finds a feasible path", bool(cands),
              "" if cands else json.dumps({k: detail.get(k) for k in ("target", "threshold", "baseline_probability", "best_id")})
              + " keys=" + ",".join(sorted(detail)))
        if cands:
            plan = try_step("model lab: plan from a candidate", asha.post, f"/api/platform/optimisations/{run['id']}/plans",
                            {"candidate_id": str(cands[0].get("id") or cands[0].get("candidate_id")), "title": "Grow UPI collections"})
            if plan:
                try_step("model lab: plan progress", asha.patch, f"/api/platform/improvement-plans/{plan['id']}",
                         {"status": "in_progress", "note": "Put a UPI QR at the counter."})

    # Newsroom and staff.
    for name, keyword, category in (("MSME credit", "MSME", "lending"), ("UPI and payments", "UPI", "payments"),
                                    ("Bank capital rules", "capital", "prudential")):
        try_step(f"newsroom: watchlist ({name})", rohan.post, "/api/platform/newsroom/watchlists",
                 {"name": name, "keyword": keyword, "category": category})
    feed = try_step("newsroom: feed", rohan.get, "/api/platform/newsroom/feed")
    articles = _items(feed.get("items") if isinstance(feed, dict) else feed) if feed else []
    for art in articles[:3]:
        url = art.get("source_url") or art.get("url")
        if url:
            try_step("newsroom: bookmark", rohan.post, "/api/platform/newsroom/bookmarks", {"source_url": url})
    try_step("admin: invite staff (officer)", admin.post, "/api/platform/auth/staff",
             {"email": "priya.officer@creditsetu.local", "password": "Demo-officer-pass-1", "display_name": "Priya Shah",
              "employee_id": "RM-118", "role": "officer"})
    return out


# ----------------------------------------------------------------------------- reads
READ_CHECKS = {
    "rohan": ["/api/applicants?limit=500", "/api/officer/attention", "/api/ledger/verify", "/api/sim/status",
              "/api/platform/workflows?enterprise_id=1", "/api/platform/newsroom/watchlists", "/api/platform/map/public"],
    "meera": ["/api/research/results", "/api/platform/research/claims", "/api/platform/model-card", "/api/platform/model-lab",
              "/api/platform/indicators"],
    "admin": ["/api/platform/admin/tables", "/api/platform/policies", "/api/platform/cohorts", "/api/platform/cohort-reviews"],
}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--report", help="write the feature-check results as JSON here")
    ap.add_argument("--applicants", type=int, default=220)
    a = ap.parse_args(argv)
    t0 = time.time()
    with TestClient(app):  # runs the app lifespan (model load, platform tables)
        hist = seed_applicant_history(a.applicants, 60)
        check("ledger: applicant history scored by the served model", hist["live"] > 0, json.dumps(hist))
        rohan = persona("rohan", "rohan")
        asha = persona("asha", "asha")
        meera = persona("meera", "meera")
        admin = persona("admin", employee_id="AD-100")
        supervisor = persona("supervisor", employee_id="SP-101")
        compliance = persona("compliance", employee_id="CM-102")
        counts = try_step("officer: overrides, notes, escalations, access, rescore", officer_work, rohan)
        asha_actions(asha)
        platform = seed_platform(asha, rohan, admin, supervisor, compliance)
        for who, paths in READ_CHECKS.items():
            client = {"rohan": rohan, "meera": meera, "admin": admin}[who]
            for path in paths:
                try_step(f"read: {who} GET {path}", client.get, path)
        verify = rohan.get("/api/ledger/verify")
        check("ledger: every hash chain verifies after seeding", bool(verify.get("ok")), json.dumps(verify)[:300])
    failed = [r for r in RESULTS if not r["ok"]]
    summary = {"history": hist, "officer": counts, "platform": platform, "checks": len(RESULTS),
               "passed": len(RESULTS) - len(failed), "failed": len(failed), "seconds": round(time.time() - t0, 1)}
    print(json.dumps(summary, indent=2, default=str))
    if a.report:
        Path(a.report).write_text(json.dumps({"summary": summary, "results": RESULTS}, indent=2, default=str), encoding="utf-8")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
