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
from src.platform_app.registry import (
    Account,
    Assessment,
    Consent,
    Enterprise,
    Loan,
    Policy,
    Repayment,
    Transaction,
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

LEDGER = (
    (date(2026, 7, 5), "income", "Retail sales", "185000.00", "Monthly counter sales"),
    (date(2026, 7, 18), "expense", "Supplier payment", "121000.00", "Stock replenishment"),
    (date(2026, 8, 5), "income", "Retail sales", "192000.00", "Monthly counter sales"),
    (date(2026, 8, 19), "expense", "Rent and utilities", "48000.00", "Shop rent, power and water"),
    (date(2026, 9, 6), "income", "UPI collections", "164000.00", "Digital collections"),
    (date(2026, 9, 22), "expense", "Wages", "56000.00", "Staff wages"),
)

# Per-enterprise (income, expense) multipliers on LEDGER, so the demo portfolio is not six
# identical businesses: cohort statistics (spread, Z-scores, margins) then have something to
# show. Asha Kirana Store keeps the base ledger.
LEDGER_SCALE = {
    "Asha Kirana Store": (Decimal("1.00"), Decimal("1.00")),
    "Iyer Textiles": (Decimal("1.45"), Decimal("1.30")),
    "Nair Electricals": (Decimal("0.62"), Decimal("0.55")),
    "Deshmukh Dairy": (Decimal("1.18"), Decimal("0.92")),
    "Khan Handicrafts": (Decimal("0.48"), Decimal("0.71")),
    "Reddy Poultry": (Decimal("0.86"), Decimal("1.24")),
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
            opening_date=date(2026, 4, 1),
            active=True,
        )
        db.add(account)
        db.flush()
        income_scale, expense_scale = LEDGER_SCALE.get(enterprise.name, (Decimal(1), Decimal(1)))
        for offset, (posted_on, kind, category, amount, description) in enumerate(LEDGER):
            scale = income_scale if kind == "income" else expense_scale
            value = (Decimal(amount) * scale).quantize(Decimal("0.01"))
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

    loan = Loan(
        enterprise_id=first.id,
        name="Working capital loan 2026",
        principal=Decimal("150000.00"),
        annual_rate=Decimal("12.500"),
        months=18,
        first_due=date(2026, 9, 1),
    )
    db.add(loan)
    db.flush()
    db.add(
        Repayment(
            enterprise_id=first.id,
            loan_id=loan.id,
            amount=Decimal("10000.00"),
            paid_on=date(2026, 9, 5),
            reference="DEMO-REPAY-001",
        )
    )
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

    db.commit()
    return {
        "seeded": True,
        "enterprises": len(enterprises),
        "accounts": len(enterprises),
        "transactions": len(enterprises) * len(LEDGER),
        "assessments": 1,
        "workflows": 1,
        "policy": f"{POLICY_NAME} v{POLICY_VERSION}",
        "staff": [spec["employee_id"] for spec in DEMO_STAFF],
        "demo_login": {"persona": "asha", "governance": ["AD-100", "SP-101", "CM-102"]},
    }
