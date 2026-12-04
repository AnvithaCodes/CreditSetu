"""Seed the integrated Platform workspace used by the public demo.

``scripts/seed_platform_demo.py`` calls :func:`seed`. It creates the demo governance staff,
links the existing demo accounts (Asha and Rohan) to Platform profiles, publishes a policy,
and writes six enterprises with financial records, an assessment and a review workflow.

The seed is deterministic and idempotent. ``--reset`` drops and recreates the Platform
tables first (the desktop applicant ledger is left untouched), which is what the container
entrypoint does when ``DEMO_MODE=1``.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import hashlib
import json
import os

from sqlalchemy import select

from src import config, security
from src.db.models import Organization, User as DesktopUser
from src.demo_seed import ensure_demo_users
from src.platform_app import core
from src.platform_app.core import EnterpriseMember
from src.platform_app.geography import FieldVisit, Location
from src.platform_app.registry import (
    Account,
    Asset,
    Assessment,
    Cohort,
    Consent,
    Debt,
    Enterprise,
    Invoice,
    Loan,
    Payable,
    Policy,
    Repayment,
    SimulationInput,
    Transaction,
    amortize,
    simulation,
)
from src.platform_app.workflow import (
    DEFAULT_EDGES,
    DEFAULT_TASKS,
    Edge,
    LoanApplication,
    Task,
    Workflow,
    WorkflowEvent,
)

DEMO_STAFF_PASSWORD = os.getenv("DEMO_STAFF_PASSWORD", "DemoStaff-2026!")
POLICY_NAME = "Demo responsible lending policy"
POLICY_VERSION = "2026.1"
CREATED = datetime(2026, 11, 20, 9, 0, tzinfo=timezone.utc)

# Employee ids match POST /api/auth/demo-staff.
DEMO_STAFF = (
    {"employee_id": "AD-100", "display_name": "Demo Admin", "email": "admin@creditsetu.local",
     "platform_role": "admin"},
    {"employee_id": "SP-101", "display_name": "Ananya Deshmukh (Supervisor)",
     "email": "ananya.supervisor@creditsetu.local", "platform_role": "supervisor"},
    {"employee_id": "CM-102", "display_name": "Vikram Rao (Compliance)",
     "email": "vikram.compliance@creditsetu.local", "platform_role": "compliance"},
)

ENTERPRISES = (
    {"name": "Asha Kirana Store", "category": "Retail", "sector": "Food & grocery",
     "structure": "Proprietorship", "established": date(2019, 4, 1), "employee_count": 4,
     "state": "Maharashtra", "district": "Mumbai Suburban", "pin": "400058",
     "udyam": "UDYAM-MH-19-0000001", "gst_status": "registered",
     "description": "Neighbourhood grocery and household supplies."},
    {"name": "Iyer Textiles", "category": "Manufacturing", "sector": "Textiles",
     "structure": "Partnership", "established": date(2017, 8, 15), "employee_count": 9,
     "state": "Tamil Nadu", "district": "Coimbatore", "pin": "641004",
     "udyam": "UDYAM-TN-17-0000002", "gst_status": "registered",
     "description": "Small-batch cotton fabric weaving and finishing."},
    {"name": "Nair Electricals", "category": "Services", "sector": "Electrical services",
     "structure": "Proprietorship", "established": date(2020, 1, 20), "employee_count": 3,
     "state": "Kerala", "district": "Ernakulam", "pin": "682016",
     "udyam": "UDYAM-KL-20-0000003", "gst_status": "registered",
     "description": "Installation and maintenance for homes and small offices."},
    {"name": "Deshmukh Dairy", "category": "Agriculture", "sector": "Dairy",
     "structure": "Proprietorship", "established": date(2015, 6, 10), "employee_count": 6,
     "state": "Maharashtra", "district": "Pune", "pin": "411014",
     "udyam": "UDYAM-MH-15-0000004", "gst_status": "not_registered",
     "description": "Milk collection, chilling and local distribution."},
    {"name": "Khan Handicrafts", "category": "Manufacturing", "sector": "Handicrafts",
     "structure": "Partnership", "established": date(2021, 3, 5), "employee_count": 5,
     "state": "Uttar Pradesh", "district": "Lucknow", "pin": "226010",
     "udyam": "UDYAM-UP-21-0000005", "gst_status": "registered",
     "description": "Handloom and embroidery products sold online and locally."},
    {"name": "Reddy Poultry", "category": "Agriculture", "sector": "Poultry",
     "structure": "Proprietorship", "established": date(2018, 11, 12), "employee_count": 7,
     "state": "Telangana", "district": "Rangareddy", "pin": "500074",
     "udyam": "UDYAM-TS-18-0000006", "gst_status": "not_declared",
     "description": "Egg production and feed supply for nearby retailers."},
)

# Twelve months of activity (December 2025 to November 2026), five postings a month. Each
# enterprise scales the base amounts (LEDGER_SCALE) and follows its own season (SEASON), with
# a small deterministic wobble, so the demo charts, cohort statistics and stress scenarios
# show real differences between businesses and between months.
LEDGER_MONTHS = tuple(date(2025 + (11 + i) // 12, (11 + i) % 12 + 1, 1) for i in range(12))
MONTHLY_LINES = (
    # (day, kind, category, base amount, description, follows the season)
    (5, "income", "Counter sales", "118000.00", "Monthly counter sales", True),
    (12, "income", "UPI collections", "62000.00", "Digital collections", True),
    (8, "expense", "Supplier payment", "88000.00", "Stock and raw material", True),
    (15, "expense", "Rent and utilities", "21000.00", "Premises rent, power and water", False),
    (18, "expense", "Wages", "27000.00", "Staff wages", False),
)

# Per-enterprise (income, expense) multipliers on the base amounts. Asha Kirana Store is 1.
LEDGER_SCALE = {
    "Asha Kirana Store": (Decimal("1.00"), Decimal("1.00")),
    "Iyer Textiles": (Decimal("1.45"), Decimal("1.30")),
    "Nair Electricals": (Decimal("0.62"), Decimal("0.55")),
    "Deshmukh Dairy": (Decimal("1.18"), Decimal("0.92")),
    "Khan Handicrafts": (Decimal("0.48"), Decimal("0.71")),
    "Reddy Poultry": (Decimal("0.86"), Decimal("1.24")),
}

# Monthly activity index, December to November (1.00 = an ordinary month).
SEASON = {
    # Grocery: winter weddings, Holi in March, a monsoon lull, festive build-up in October.
    "Asha Kirana Store": (1.06, 0.98, 0.96, 1.08, 1.00, 0.97, 0.95, 0.90, 0.93, 1.02, 1.18, 1.14),
    # Textiles: the wedding season (Nov-Feb) peaks, the monsoon is slow.
    "Iyer Textiles": (1.22, 1.18, 1.12, 0.96, 0.90, 0.88, 0.84, 0.80, 0.86, 0.98, 1.10, 1.24),
    # Electrical services: air-conditioner installs in April-May, little work in the rains.
    "Nair Electricals": (0.92, 0.90, 0.98, 1.12, 1.34, 1.38, 0.86, 0.74, 0.78, 0.90, 1.00, 0.96),
    # Dairy: the winter milk flush, a summer yield dip.
    "Deshmukh Dairy": (1.16, 1.14, 1.06, 0.96, 0.84, 0.80, 0.86, 0.94, 1.00, 1.02, 1.06, 1.12),
    # Handicrafts: Diwali orders (Oct-Nov) dwarf the rest of the year.
    "Khan Handicrafts": (0.86, 0.80, 0.78, 0.84, 0.82, 0.78, 0.76, 0.80, 0.92, 1.18, 1.72, 1.64),
    # Poultry: cool-weather demand, a heat-stress dip in summer.
    "Reddy Poultry": (1.14, 1.12, 1.04, 0.98, 0.86, 0.80, 0.84, 0.92, 0.98, 1.02, 1.08, 1.12),
}


def _wobble(*parts) -> Decimal:
    """A deterministic factor in [0.95, 1.05] so months are not perfectly smooth."""
    digest = hashlib.sha256("|".join(map(str, parts)).encode()).digest()
    return Decimal(95 + digest[0] % 11) / Decimal(100)


def ledger_rows(name: str):
    """(posted_on, kind, category, amount, description) for one enterprise's twelve months."""
    income_scale, expense_scale = LEDGER_SCALE.get(name, (Decimal(1), Decimal(1)))
    season = SEASON.get(name, (1.0,) * 12)
    for index, month in enumerate(LEDGER_MONTHS):
        factor = Decimal(str(season[index]))
        for day, kind, category, base, description, seasonal in MONTHLY_LINES:
            scale = income_scale if kind == "income" else expense_scale
            # Stock purchases follow sales, but only partly (fixed orders, credit terms).
            month_factor = (factor if kind == "income" else Decimal("0.4") + Decimal("0.6") * factor) if seasonal else Decimal(1)
            amount = (Decimal(base) * scale * month_factor * _wobble(name, month, category)).quantize(Decimal("0.01"))
            yield date(month.year, month.month, day), kind, category, amount, description


# Loan accounts, one per enterprise, each in a different servicing state.
# (name, loan name, principal, annual rate, months, first due, repayment pattern)
LOANS = (
    ("Asha Kirana Store", "Working capital loan 2026", "150000.00", "12.500", 18, date(2026, 9, 1), "asha"),
    ("Iyer Textiles", "Loom upgrade term loan", "300000.00", "11.000", 24, date(2026, 3, 1), "on_time"),
    ("Nair Electricals", "Service van loan", "80000.00", "13.000", 12, date(2026, 6, 1), "stopped"),
    ("Deshmukh Dairy", "Bulk milk chiller loan", "200000.00", "10.500", 36, date(2026, 1, 10), "on_time"),
    ("Khan Handicrafts", "Festive stock credit line", "60000.00", "14.000", 12, date(2026, 5, 1), "partial"),
    ("Reddy Poultry", "Shed expansion loan", "120000.00", "12.000", 24, date(2026, 8, 1), "late"),
)
SERVICING_CUTOFF = date(2026, 11, 20)

# Shopfronts pinned for four enterprises; the other two show at their district centre.
LOCATIONS = {
    "Asha Kirana Store": (19.1364, 72.8296, "Primary shopfront (Andheri West)"),
    "Iyer Textiles": (11.0183, 76.9725, "Weaving unit (Gandhipuram)"),
    "Deshmukh Dairy": (18.5679, 73.9143, "Milk chilling centre"),
    "Khan Handicrafts": (26.8696, 80.9097, "Workshop and showroom (Chowk)"),
}


ASSESSMENT_FEATURES = {
    "recharge_interval_cv": 0.21,
    "transaction_frequency": 24.0,
    "transaction_amount_stability": 0.44,
    "inventory_turnover_sim": 7.2,
    "digital_engagement_score": 0.63,
    "loan_amount_requested": 150000.0,
    "business_vintage_months": 92.0,
}


def _org(db):
    org = db.scalar(select(Organization).where(Organization.name == config.DEFAULT_ORG_NAME))
    if org is None:
        org = Organization(name=config.DEFAULT_ORG_NAME)
        db.add(org)
        db.commit()
    return org


def _link_profile(db, account: DesktopUser, role: str, email: str) -> core.User:
    mapping = db.get(core.IdentityLink, account.id)
    if mapping is not None:
        profile = db.get(core.User, mapping.platform_user_id)
        if profile is not None:
            profile.role, profile.active = role, True
            return profile
    profile = db.scalar(select(core.User).where(core.User.email == email))
    if profile is None:
        profile = core.User(
            email=email,
            password_hash="desktop-managed",
            display_name=account.display_name[:120],
            role=role,
        )
        db.add(profile)
        db.flush()
    else:
        profile.role, profile.active = role, True
    existing = db.scalar(
        select(core.IdentityLink).where(core.IdentityLink.platform_user_id == profile.id)
    )
    if existing is not None and existing.desktop_user_id != account.id:
        raise RuntimeError(f"Platform profile {email} is linked to another desktop account")
    if existing is None:
        db.add(core.IdentityLink(desktop_user_id=account.id, platform_user_id=profile.id))
    return profile


def ensure_staff(db, org) -> dict[str, core.User]:
    accounts = {}
    for spec in DEMO_STAFF:
        employee_id = security.normalise_employee_id(spec["employee_id"])
        account = db.scalar(select(DesktopUser).where(DesktopUser.employee_id == employee_id))
        if account is None:
            account = DesktopUser(
                role="officer",
                display_name=spec["display_name"],
                email=spec["email"],
                employee_id=employee_id,
                password_hash=security.hash_password(DEMO_STAFF_PASSWORD),
                org_id=org.id,
            )
            db.add(account)
            db.flush()
        accounts[spec["platform_role"]] = _link_profile(
            db, account, spec["platform_role"], spec["email"]
        )
    return accounts


def _service():
    """Prefer the frozen Platform release; fall back to the served bundle when seeding
    before the release has been built (for example in a developer checkout)."""
    from src.platform_app.scoring import get_service as platform_service

    try:
        return platform_service()
    except Exception:  # noqa: BLE001 - the served bundle is an equivalent fallback
        from src.api.service import get_service as served_service
        return served_service()


def _fingerprint(enterprise_id: int, posted_on: date, kind: str, amount: Decimal, counterparty: str) -> str:
    values = [str(enterprise_id), posted_on.isoformat(), kind, format(amount.quantize(Decimal("0.01")), "f"), counterparty]
    return hashlib.sha256(json.dumps(values).encode()).hexdigest()


def _repayment_plan(loan: Loan, pattern: str):
    """(paid_on, amount) rows for instalments due before SERVICING_CUTOFF."""
    payment = Decimal(str(amortize(loan.principal, loan.months, loan.annual_rate)[0]["payment"]))
    due_dates = []
    for i in range(loan.months):
        month_index = loan.first_due.month - 1 + i
        due = date(loan.first_due.year + month_index // 12, month_index % 12 + 1, loan.first_due.day)
        if due >= SERVICING_CUTOFF:
            break
        due_dates.append(due)
    for number, due in enumerate(due_dates):
        if pattern == "asha":                    # the original demo receipt, then on time
            yield due + timedelta(days=4), Decimal("10000.00") if number == 0 else payment
        elif pattern == "on_time":
            yield due + timedelta(days=2), payment
        elif pattern == "late":                  # pays, but 10-20 days after each due date
            yield due + timedelta(days=10 + number * 5), payment
        elif pattern == "partial":               # pays about 60% of each instalment
            yield due + timedelta(days=6), (payment * Decimal("0.6")).quantize(Decimal("0.01"))
        elif pattern == "stopped" and number < 2:  # two instalments, then nothing
            yield due + timedelta(days=3), payment


def _seed_obligations(db, enterprises) -> None:
    """Receivables, supplier payables, existing debts and assets, scaled to each business."""
    for enterprise in enterprises:
        income_scale, expense_scale = LEDGER_SCALE.get(enterprise.name, (Decimal(1), Decimal(1)))
        money = lambda base, scale: (Decimal(base) * scale).quantize(Decimal("0.01"))  # noqa: E731
        for ref, who, issued, due, base, paid in (
            ("INV-2026-101", "Local institutional buyer", date(2026, 10, 4), date(2026, 11, 3), "42000.00", "1.0"),
            ("INV-2026-114", "Wholesale customer", date(2026, 10, 28), date(2026, 11, 27), "36500.00", "0.4"),
            ("INV-2026-121", "Retail partner", date(2026, 11, 12), date(2026, 12, 12), "28000.00", "0"),
        ):
            amount = money(base, income_scale)
            db.add(Invoice(enterprise_id=enterprise.id, reference=ref, counterparty=who, issued_on=issued,
                           due_on=due, amount=amount, paid_amount=(amount * Decimal(paid)).quantize(Decimal("0.01")),
                           description="Demo sales invoice"))
        for ref, who, issued, due, base, paid in (
            ("PO-2026-031", "Primary supplier", date(2026, 10, 20), date(2026, 11, 19), "31000.00", "0.5"),
            ("PO-2026-044", "Packaging and logistics", date(2026, 11, 8), date(2026, 12, 8), "12500.00", "0"),
        ):
            amount = money(base, expense_scale)
            db.add(Payable(enterprise_id=enterprise.id, reference=ref, counterparty=who, issued_on=issued,
                           due_on=due, amount=amount, paid_amount=(amount * Decimal(paid)).quantize(Decimal("0.01")),
                           description="Demo supplier bill"))
        db.add(Asset(enterprise_id=enterprise.id, name="Cash in hand and float", category="cash",
                     value=money("18000.00", income_scale), valued_on=date(2026, 11, 15), liquid=True))
        db.add(Asset(enterprise_id=enterprise.id, name="Equipment and fittings", category="equipment",
                     value=money("140000.00", expense_scale), valued_on=date(2026, 4, 1), liquid=False))
    for name, debt_name, principal, rate, monthly, opened in (
        ("Iyer Textiles", "NBFC equipment finance", "90000.00", "16.500", "4400.00", date(2025, 6, 1)),
        ("Khan Handicrafts", "Informal supplier credit", "25000.00", "24.000", "2600.00", date(2026, 2, 1)),
        ("Reddy Poultry", "Cooperative feed loan", "45000.00", "9.000", "2100.00", date(2025, 11, 1)),
    ):
        owner = next(e for e in enterprises if e.name == name)
        db.add(Debt(enterprise_id=owner.id, name=debt_name, principal=Decimal(principal), annual_rate=Decimal(rate),
                    monthly_payment=Decimal(monthly), opened_on=opened))


def _seed_scenarios(db, enterprises, officer) -> int:
    """Two saved stress scenarios per enterprise, computed by the Planning endpoint itself."""
    count = 0
    for enterprise in enterprises:
        rows = list(ledger_rows(enterprise.name))
        months = Decimal(len(LEDGER_MONTHS))
        income = sum((r[3] for r in rows if r[1] == "income"), Decimal(0)) / months
        expense = sum((r[3] for r in rows if r[1] == "expense"), Decimal(0)) / months
        loan = next(spec for spec in LOANS if spec[0] == enterprise.name)
        for name, revenue_shock, expense_shock in (
            ("Base case: current loan", "0", "0"),
            ("Lean season: sales -25%, costs +10%", "-0.25", "0.10"),
        ):
            payload = SimulationInput(
                name=name, amount=Decimal(loan[2]), annual_rate=Decimal(loan[3]), months=loan[4],
                monthly_income=income.quantize(Decimal("0.01")), monthly_expense=expense.quantize(Decimal("0.01")),
                revenue_shock=Decimal(revenue_shock), expense_shock=Decimal(expense_shock),
            )
            simulation(enterprise.id, payload, db=db, user=officer)
            count += 1
    return count


def reset_platform() -> None:
    """Drop and recreate the Platform tables (never the desktop ledger)."""
    # Importing the application registers every Platform model on core.Base.metadata.
    import src.api.main  # noqa: F401

    core.Base.metadata.drop_all(core.engine)
    core.Base.metadata.create_all(core.engine)


def seed(db, reset: bool = False) -> dict:
    if reset:
        db.rollback()
        reset_platform()

    demo_users = ensure_demo_users(db)
    org = _org(db)
    staff = ensure_staff(db, org)
    asha_profile = _link_profile(db, demo_users["asha"], "applicant", demo_users["asha"].email or "asha@example.in")
    rohan_profile = _link_profile(db, demo_users["rohan"], "officer", demo_users["rohan"].email or "rohan@creditsetu.local")

    marker = db.scalar(
        select(Policy.id).where(Policy.name == POLICY_NAME, Policy.version == POLICY_VERSION)
    )
    if marker is not None and not reset:
        return {
            "seeded": False,
            "enterprises": db.query(Enterprise).count(),
            "policy": f"{POLICY_NAME} v{POLICY_VERSION}",
        }

    policy = Policy(
        name=POLICY_NAME,
        version=POLICY_VERSION,
        description=(
            "Illustrative demo policy: responsible digital lending, transparent pricing, "
            "and a documented human review before any adverse decision."
        ),
        effective_on=date(2026, 1, 1),
    )
    db.add(policy)
    db.flush()

    service = _service()
    enterprises = []
    for index, spec in enumerate(ENTERPRISES, 1):
        enterprise = Enterprise(
            owner_id=asha_profile.id,
            address=f"{index} Market Road",
            registration=f"DEMO-REG-{index:03d}",
            gst_status=spec["gst_status"],
            revenue_source="Sales",
            operating_model="hybrid",
            seasonal=index == 4,
            provenance="user_entered",
            **{key: value for key, value in spec.items() if key != "gst_status"},
        )
        db.add(enterprise)
        db.flush()
        enterprises.append(enterprise)

        for staff_profile in (rohan_profile, staff["admin"], staff["supervisor"], staff["compliance"]):
            db.add(EnterpriseMember(enterprise_id=enterprise.id, user_id=staff_profile.id))

    for enterprise in enterprises:
        account = Account(
            enterprise_id=enterprise.id,
            name=f"{enterprise.name} current account",
            institution="CreditSetu Demo Bank",
            category="bank",
            purpose="business",
            opening_balance=Decimal("75000.00"),
            opening_date=date(2025, 11, 30),
            active=True,
        )
        db.add(account)
        db.flush()
        for offset, (posted_on, kind, category, value, description) in enumerate(ledger_rows(enterprise.name)):
            db.add(
                Transaction(
                    enterprise_id=enterprise.id,
                    posted_on=posted_on,
                    account_id=account.id,
                    destination_account_id=None,
                    kind=kind,
                    category=category,
                    amount=value,
                    counterparty="Demo counterparty",
                    method="upi" if kind == "income" else "bank_transfer",
                    description=description,
                    recurring=category in {"Rent and utilities", "Wages"},
                    reconciled=offset % 2 == 0,
                    fingerprint=_fingerprint(enterprise.id, posted_on, kind, value, f"{enterprise.id}:{offset}"),
                )
            )

    first = enterprises[0]
    result = service.score(dict(ASSESSMENT_FEATURES))
    from src.api.schemas import ScoreResponse

    assessment = Assessment(
        enterprise_id=first.id,
        features=dict(ASSESSMENT_FEATURES),
        result=ScoreResponse.model_validate(result).model_dump(mode="json"),
        sample_label="Demo working-capital review",
        provenance="model_generated",
    )
    db.add(assessment)
    db.flush()

    by_name = {enterprise.name: enterprise for enterprise in enterprises}
    repayments = 0
    for name, loan_name, principal, rate, months, first_due, pattern in LOANS:
        owner = by_name[name]
        loan = Loan(enterprise_id=owner.id, name=loan_name, principal=Decimal(principal),
                    annual_rate=Decimal(rate), months=months, first_due=first_due)
        db.add(loan)
        db.flush()
        for number, (paid_on, amount) in enumerate(_repayment_plan(loan, pattern), start=1):
            db.add(Repayment(enterprise_id=owner.id, loan_id=loan.id, amount=amount, paid_on=paid_on,
                             reference=f"DEMO-REPAY-{owner.id:02d}{number:03d}" if pattern != "asha" else f"DEMO-REPAY-{number:03d}"))
            repayments += 1

    _seed_obligations(db, enterprises)
    for name, (latitude, longitude, purpose) in LOCATIONS.items():
        db.add(Location(enterprise_id=by_name[name].id, latitude=latitude, longitude=longitude,
                        purpose=purpose, provenance="user_entered"))
    db.add(
        Consent(
            enterprise_id=first.id,
            policy_id=policy.id,
            granted=True,
            provenance="user_entered",
        )
    )

    application = LoanApplication(
        enterprise_id=first.id,
        created_by=asha_profile.id,
        title="Working capital for festive stock",
        requested_amount=Decimal("150000.00"),
        tenure_months=18,
        purpose="Inventory and supplier payments",
        assessment_id=assessment.id,
        financing_category="working_capital",
        justification="Seasonal stock build for the festive quarter.",
        repayment_source="Monthly counter and UPI collections",
        created_at=CREATED,
    )
    db.add(application)
    db.flush()

    workflow = Workflow(application_id=application.id, version=1, status="submitted", created_at=CREATED)
    db.add(workflow)
    db.flush()

    tasks = []
    for task_type, title, duration in DEFAULT_TASKS:
        assignee = None
        if task_type in {"financial", "document"}:
            assignee = rohan_profile.id
        elif task_type in {"decision"}:
            assignee = staff["supervisor"].id
        tasks.append(
            Task(
                workflow_id=workflow.id,
                title=title,
                task_type=task_type,
                description=f"Demo {title.lower()} stage.",
                estimated_duration=duration,
                assigned_officer_id=assignee,
                due_at=CREATED + timedelta(days=duration * 2),
                priority="high" if task_type == "decision" else "normal",
            )
        )
    db.add_all(tasks)
    db.flush()
    for source, target in DEFAULT_EDGES:
        db.add(
            Edge(
                workflow_id=workflow.id,
                source=tasks[source].id,
                target=tasks[target].id,
                created_by=asha_profile.id,
                created_at=CREATED,
            )
        )
    db.add(
        WorkflowEvent(
            workflow_id=workflow.id,
            version=1,
            actor_id=asha_profile.id,
            operation="submit",
            detail={"source": "seed_platform_demo"},
            created_at=CREATED,
        )
    )

    # Field visits on the review case: one done, one coming up.
    shop = LOCATIONS["Asha Kirana Store"]
    for task, title, on, status, note in (
        (tasks[2], "Shopfront verification", date(2026, 11, 24), "completed",
         "Shop open, stock matches the supplier invoices; UPI QR displayed at the counter."),
        (tasks[3], "Follow-up: festive stock check", date(2026, 12, 12), "scheduled",
         "Confirm the festive stock was bought with the loan amount."),
    ):
        db.add(FieldVisit(enterprise_id=first.id, workflow_id=workflow.id, task_id=task.id,
                          reviewer_id=rohan_profile.id, created_by=rohan_profile.id, title=title,
                          scheduled_on=on, latitude=shop[0], longitude=shop[1], place_label=shop[2],
                          status=status, note=note, version=1))

    # Saved cohorts for the demo officer, so Cohort intelligence opens with something to compare.
    for name, sector, district, members in (
        ("Whole demo portfolio", None, None, None),
        ("Manufacturing peers", None, None, ["Iyer Textiles", "Khan Handicrafts"]),
        ("Agri-linked: dairy and poultry", None, None, ["Deshmukh Dairy", "Reddy Poultry"]),
        ("Pune district", None, "Pune", None),
    ):
        db.add(Cohort(owner_id=rohan_profile.id, name=name, sector=sector, district=district,
                      enterprise_ids=[by_name[m].id for m in members] if members else None))

    db.commit()
    scenarios = _seed_scenarios(db, enterprises, rohan_profile)
    return {
        "seeded": True,
        "enterprises": len(enterprises),
        "accounts": len(enterprises),
        "transactions": len(enterprises) * len(LEDGER_MONTHS) * len(MONTHLY_LINES),
        "loans": len(LOANS),
        "repayments": repayments,
        "scenarios": scenarios,
        "assessments": 1,
        "workflows": 1,
        "policy": f"{POLICY_NAME} v{POLICY_VERSION}",
        "staff": [spec["employee_id"] for spec in DEMO_STAFF],
        "demo_login": {"persona": "asha", "governance": ["AD-100", "SP-101", "CM-102"]},
    }
