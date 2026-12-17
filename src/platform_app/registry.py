"""Financial registry, credit assessments, planning and governance.

All records are scoped to an enterprise. Monetary columns use fixed precision,
and totals use Decimal until the HTTP serialization boundary.
"""

import csv
import hashlib
import io
import json
import math
import secrets
import time
from calendar import monthrange
from collections import defaultdict
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    field_validator,
    model_validator,
)
from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Numeric,
    String,
    UniqueConstraint,
    func,
    select,
    update,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from src.api.schemas import ApplicantFeatures, ScoreResponse
from .scoring import get_service
from src.platform_app.core import (
    Audit,
    Base,
    Enterprise,
    STAFF_ROLES,
    User,
    accessible_enterprises,
    audit,
    can_access,
    current_user,
    get_db,
)

router = APIRouter(tags=["Platform financial records"])
Money = Annotated[Decimal, Field(ge=0, max_digits=14, decimal_places=2)]
PositiveMoney = Annotated[Decimal, Field(gt=0, max_digits=14, decimal_places=2)]
Label = Annotated[str, Field(min_length=1, max_length=160)]
Cent = Decimal("0.01")


class Record:
    id: Mapped[int] = mapped_column(primary_key=True)
    enterprise_id: Mapped[int] = mapped_column(ForeignKey("enterprises.id"), index=True)
    created_at: Mapped[int] = mapped_column(
        BigInteger, default=lambda: int(time.time())
    )
    version: Mapped[int] = mapped_column(default=1)
    provenance: Mapped[str] = mapped_column(String(20), default="user_entered")


class Account(Record, Base):
    __tablename__ = "financial_accounts"
    __table_args__ = (
        UniqueConstraint("enterprise_id", "id", name="account_enterprise_id"),
        CheckConstraint("opening_balance >= 0", name="account_opening_balance"),
    )
    name: Mapped[str] = mapped_column(String(160))
    institution: Mapped[str] = mapped_column(String(160))
    category: Mapped[str] = mapped_column(String(20))
    purpose: Mapped[str] = mapped_column(String(12))
    opening_balance: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    opening_date: Mapped[date]
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class Transaction(Record, Base):
    __tablename__ = "financial_transactions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["enterprise_id", "account_id"],
            ["financial_accounts.enterprise_id", "financial_accounts.id"],
        ),
        ForeignKeyConstraint(
            ["enterprise_id", "destination_account_id"],
            ["financial_accounts.enterprise_id", "financial_accounts.id"],
        ),
        Index("idx_platform_transaction_period", "enterprise_id", "posted_on"),
        Index("idx_platform_transaction_account", "enterprise_id", "account_id"),
        Index(
            "idx_platform_transaction_target", "enterprise_id", "destination_account_id"
        ),
        UniqueConstraint(
            "enterprise_id", "fingerprint", name="financial_transaction_fingerprint"
        ),
        CheckConstraint("amount > 0", name="financial_transaction_positive"),
        CheckConstraint(
            "(kind IN ('income','expense') AND destination_account_id IS NULL) OR "
            "(kind = 'transfer' AND destination_account_id IS NOT NULL AND account_id <> destination_account_id)",
            name="financial_transaction_valid_transfer",
        ),
    )
    posted_on: Mapped[date]
    account_id: Mapped[int]
    destination_account_id: Mapped[int | None]
    kind: Mapped[str] = mapped_column(String(10))
    category: Mapped[str] = mapped_column(String(60))
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    counterparty: Mapped[str] = mapped_column(String(160))
    method: Mapped[str] = mapped_column(String(20))
    description: Mapped[str] = mapped_column(String(500))
    recurring: Mapped[bool] = mapped_column(Boolean, default=False)
    reconciled: Mapped[bool] = mapped_column(Boolean, default=False)
    fingerprint: Mapped[str] = mapped_column(String(64))
    import_id: Mapped[int | None] = mapped_column(
        ForeignKey("transaction_import_batches.id"), index=True
    )


class ImportBatch(Record, Base):
    __tablename__ = "transaction_import_batches"
    row_count: Mapped[int]


class Obligation:
    reference: Mapped[str] = mapped_column(String(100))
    counterparty: Mapped[str] = mapped_column(String(160))
    issued_on: Mapped[date]
    due_on: Mapped[date]
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    paid_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal(0))
    description: Mapped[str] = mapped_column(String(500))


class Invoice(Record, Obligation, Base):
    __tablename__ = "sales_invoices"
    __table_args__ = (
        UniqueConstraint(
            "enterprise_id", "reference", name="enterprise_invoice_reference"
        ),
        CheckConstraint(
            "amount > 0 AND paid_amount >= 0 AND paid_amount <= amount AND issued_on <= due_on",
            name="enterprise_invoice_amounts",
        ),
    )


class Payable(Record, Obligation, Base):
    __tablename__ = "supplier_payables"
    __table_args__ = (
        UniqueConstraint(
            "enterprise_id", "reference", name="enterprise_payable_reference"
        ),
        CheckConstraint(
            "amount > 0 AND paid_amount >= 0 AND paid_amount <= amount AND issued_on <= due_on",
            name="enterprise_payable_amounts",
        ),
    )


class Debt(Record, Base):
    __tablename__ = "existing_debts"
    name: Mapped[str] = mapped_column(String(160))
    principal: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    annual_rate: Mapped[Decimal] = mapped_column(Numeric(6, 3))
    monthly_payment: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    opened_on: Mapped[date]
    # The loan account that tracks repayments of this debt (nullable: a debt with no monthly
    # payment, or whose payment does not cover its interest, cannot be scheduled).
    loan_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True, default=None, index=True)
    __table_args__ = (
        CheckConstraint(
            "principal > 0 AND monthly_payment >= 0 AND annual_rate >= 0",
            name="enterprise_debt_amounts",
        ),
    )


class Asset(Record, Base):
    __tablename__ = "financial_assets"
    name: Mapped[str] = mapped_column(String(160))
    category: Mapped[str] = mapped_column(String(60))
    value: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    valued_on: Mapped[date]
    liquid: Mapped[bool] = mapped_column(Boolean, default=False)
    __table_args__ = (CheckConstraint("value >= 0", name="enterprise_asset_value"),)


class Assessment(Record, Base):
    __tablename__ = "platform_assessments"
    features: Mapped[dict] = mapped_column(JSON)
    result: Mapped[dict] = mapped_column(JSON)
    sample_label: Mapped[str] = mapped_column(String(160), default="")


class Simulation(Record, Base):
    __tablename__ = "platform_simulations"
    name: Mapped[str] = mapped_column(String(160))
    configuration: Mapped[dict] = mapped_column(JSON)
    result: Mapped[dict] = mapped_column(JSON)


class Cohort(Base):
    __tablename__ = "platform_cohorts"
    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"), index=True)
    name: Mapped[str] = mapped_column(String(160))
    sector: Mapped[str | None] = mapped_column(String(80))
    district: Mapped[str | None] = mapped_column(String(90))
    enterprise_ids: Mapped[list | None] = mapped_column(JSON)


class Improvement(Record, Base):
    __tablename__ = "platform_improvement_plans"
    assessment_id: Mapped[int] = mapped_column(
        ForeignKey("platform_assessments.id"), index=True
    )
    name: Mapped[str] = mapped_column(String(160))
    actions: Mapped[list] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String(20), default="planned")
    target_date: Mapped[date]


class Passport(Record, Base):
    __tablename__ = "platform_credit_passports"
    payload: Mapped[dict] = mapped_column(JSON)
    fingerprint: Mapped[str] = mapped_column(String(64))
    share_digest: Mapped[str | None] = mapped_column(String(64), unique=True)
    share_expires: Mapped[int | None] = mapped_column(BigInteger)


class Loan(Record, Base):
    __tablename__ = "platform_loan_accounts"
    name: Mapped[str] = mapped_column(String(160))
    principal: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    annual_rate: Mapped[Decimal] = mapped_column(Numeric(6, 3))
    months: Mapped[int]
    first_due: Mapped[date]
    __table_args__ = (
        UniqueConstraint("enterprise_id", "id", name="platform_loan_enterprise_id"),
        CheckConstraint(
            "principal > 0 AND annual_rate >= 0 AND months > 0",
            name="platform_loan_bounds",
        ),
    )


class Repayment(Record, Base):
    __tablename__ = "platform_repayments"
    loan_id: Mapped[int]
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    paid_on: Mapped[date]
    reference: Mapped[str] = mapped_column(String(100))
    __table_args__ = (
        ForeignKeyConstraint(
            ["enterprise_id", "loan_id"],
            ["platform_loan_accounts.enterprise_id", "platform_loan_accounts.id"],
        ),
        UniqueConstraint(
            "enterprise_id", "loan_id", "reference", name="repayment_unique_reference"
        ),
        CheckConstraint("amount > 0", name="platform_repayment_positive"),
    )


class Policy(Base):
    __tablename__ = "platform_policies"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(160))
    version: Mapped[str] = mapped_column(String(40))
    description: Mapped[str] = mapped_column(String(2000))
    effective_on: Mapped[date]
    __table_args__ = (
        UniqueConstraint("name", "version", name="policy_version_unique"),
    )


class Consent(Record, Base):
    __tablename__ = "platform_consent_events"
    policy_id: Mapped[int] = mapped_column(
        ForeignKey("platform_policies.id"), index=True
    )
    granted: Mapped[bool] = mapped_column(Boolean)


class Grievance(Record, Base):
    __tablename__ = "platform_grievances"
    subject: Mapped[str] = mapped_column(String(160))
    detail: Mapped[str] = mapped_column(String(2000))
    status: Mapped[str] = mapped_column(String(30), default="open")
    resolution: Mapped[str] = mapped_column(String(2000), default="")


class Input(BaseModel):
    model_config = ConfigDict(
        extra="forbid", str_strip_whitespace=True, allow_inf_nan=False
    )


class EnterpriseInput(Input):
    name: Label
    category: Annotated[str, Field(min_length=1, max_length=80)]
    sector: Annotated[str, Field(min_length=1, max_length=80)]
    structure: Annotated[str, Field(min_length=1, max_length=40)]
    established: date
    employee_count: int = Field(ge=0, le=1000000)
    state: Annotated[str, Field(min_length=1, max_length=80)]
    district: Annotated[str, Field(min_length=1, max_length=90)]
    pin: str = Field(pattern=r"^[1-9][0-9]{5}$")
    address: str = Field("", max_length=500)
    registration: str = Field("", max_length=100)
    udyam: str = Field("", max_length=50)
    gst_status: Literal["registered", "not_registered", "not_declared"] = "not_declared"
    revenue_source: str = Field("Sales", max_length=100)
    operating_model: Literal["physical", "online", "hybrid"] = "physical"
    seasonal: bool = False
    description: str = Field("", max_length=1000)

    @field_validator("established")
    @classmethod
    def date_in_past(cls, value):
        if value > date.today():
            raise ValueError("Establishment date cannot be in the future")
        return value


class AccountInput(Input):
    name: Label
    institution: str = Field("", max_length=160)
    category: Literal["bank", "cash", "wallet", "other"]
    purpose: Literal["business", "personal"] = "business"
    opening_balance: Money
    opening_date: date
    active: bool = True


class TransactionInput(Input):
    posted_on: date
    account_id: int = Field(gt=0)
    destination_account_id: int | None = Field(None, gt=0)
    kind: Literal["income", "expense", "transfer"]
    category: str = Field(min_length=1, max_length=60)
    amount: PositiveMoney
    counterparty: str = Field("", max_length=160)
    method: Literal["cash", "upi", "card", "bank_transfer", "other"] = "other"
    description: str = Field("", max_length=500)
    recurring: bool = False
    reconciled: bool = False

    @model_validator(mode="after")
    def valid_transfer(self):
        if self.posted_on > date.today():
            raise ValueError("A posted transaction cannot be in the future")
        if self.kind == "transfer":
            if (
                self.destination_account_id is None
                or self.destination_account_id == self.account_id
            ):
                raise ValueError(
                    "Select a different destination account for a transfer"
                )
        elif self.destination_account_id is not None:
            raise ValueError("Only transfers may use a destination account")
        return self


class ObligationInput(Input):
    reference: str = Field(min_length=1, max_length=100)
    counterparty: Label
    issued_on: date
    due_on: date
    amount: PositiveMoney
    paid_amount: Money = Decimal(0)
    description: str = Field("", max_length=500)

    @model_validator(mode="after")
    def verify_amount_dates(self):
        if self.due_on < self.issued_on or self.paid_amount > self.amount:
            raise ValueError("Check the invoice dates and payment amount")
        return self


class DebtInput(Input):
    name: Label
    principal: PositiveMoney
    annual_rate: Decimal = Field(ge=0, le=100, max_digits=6, decimal_places=3)
    monthly_payment: Money
    opened_on: date


class AssetInput(Input):
    name: Label
    category: str = Field(min_length=1, max_length=60)
    value: Money
    valued_on: date
    liquid: bool = False


class AssessmentInput(Input):
    features: ApplicantFeatures
    sample_label: str = Field("", max_length=160)
    input_sources: dict[str, Literal["synthetic_sample", "saved_assessment", "manual_entry"]] = Field(default_factory=dict, max_length=7)


class LoanInput(Input):
    name: Label
    principal: PositiveMoney
    annual_rate: Decimal = Field(ge=0, le=100, max_digits=6, decimal_places=3)
    months: int = Field(ge=1, le=600)
    first_due: date


class RepaymentInput(Input):
    loan_id: int = Field(gt=0)
    amount: PositiveMoney
    paid_on: date
    reference: str = Field(min_length=1, max_length=100)


def as_dict(row):
    data = {column.name: getattr(row, column.name) for column in row.__table__.columns}
    for key, value in data.items():
        if isinstance(value, Decimal):
            data[key] = float(value)
    return data


def integrity_reason(exc: IntegrityError) -> str:
    """A specific, user-facing reason for a database integrity conflict (SQLite and PostgreSQL)."""
    text = str(getattr(exc, "orig", exc)).lower()
    if "foreign key" in text:
        return "Other records still reference this record, so it cannot be removed or changed this way"
    if "unique" in text or "duplicate key" in text:
        return "A record with the same identifying details already exists"
    if "check constraint" in text or "violates check" in text:
        return "A value is outside the allowed range for this record"
    if "not null" in text:
        return "A required value is missing"
    return "This change conflicts with existing records"


def _commit(db, message=None):
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, message or integrity_reason(exc)) from exc


def _owner(db, user, enterprise_id):
    enterprise = can_access(db, user, enterprise_id)
    if enterprise.owner_id != user.id and user.role != "admin":
        raise HTTPException(
            403, "Only the enterprise owner may edit this financial record"
        )
    return enterprise


def _staff(db, user, enterprise_id):
    """Ensure only assigned staff or admins may register loan accounts or repayments."""
    enterprise = can_access(db, user, enterprise_id)
    if user.role not in STAFF_ROLES:
        raise HTTPException(
            403, "Only staff may register loan accounts or record repayments"
        )
    return enterprise


def _record(db, model, enterprise_id, record_id):
    row = db.scalar(
        select(model).where(model.id == record_id, model.enterprise_id == enterprise_id)
    )
    if row is None:
        raise HTTPException(404, "Record not found")
    return row


def _store(db, user, enterprise_id, model, values, provenance="user_entered"):
    row = model(enterprise_id=enterprise_id, provenance=provenance, **values)
    db.add(row)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "A conflicting or duplicate record exists") from exc
    audit(db, user, "created", model.__tablename__, row.id, enterprise_id)
    _commit(db)
    return as_dict(row)


def _store_debt(db, user, enterprise_id, values):
    """Record a debt and, in the same transaction, the loan account that schedules it, so the
    Financing page, repayment analytics and totals see it immediately."""
    debt = Debt(enterprise_id=enterprise_id, provenance="user_entered", **values)
    db.add(debt)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "A conflicting or duplicate record exists") from exc
    audit(db, user, "created", Debt.__tablename__, debt.id, enterprise_id)
    _link_debt_to_loan(db, user, debt)
    _commit(db)
    return as_dict(debt)


@router.get("/enterprises")
def enterprises(db=Depends(get_db), user=Depends(current_user)):
    query = accessible_enterprises(db, user).order_by(Enterprise.name, Enterprise.id)
    if user.role == "applicant":
        return [as_dict(row) for row in db.scalars(query)]
    owners = query.add_columns(User.display_name, User.role).join(User, Enterprise.owner_id == User.id)
    return [
        {**as_dict(row), "applicant_name": name if role == "applicant" else None}
        for row, name, role in db.execute(owners)
    ]



@router.post("/enterprises", status_code=201)
def create_enterprise(
    payload: EnterpriseInput, db=Depends(get_db), user=Depends(current_user)
):
    if user.role != "applicant":
        raise HTTPException(
            403, "An applicant account is required to register an enterprise"
        )
    row = Enterprise(owner_id=user.id, **payload.model_dump())
    db.add(row)
    db.flush()
    audit(db, user, "created", "enterprises", row.id, row.id)
    _commit(db)
    return as_dict(row)


@router.get("/enterprises/{enterprise_id}")
def enterprise(enterprise_id: int, db=Depends(get_db), user=Depends(current_user)):
    return as_dict(can_access(db, user, enterprise_id))


@router.put("/enterprises/{enterprise_id}")
def edit_enterprise(
    enterprise_id: int,
    payload: EnterpriseInput,
    db=Depends(get_db),
    user=Depends(current_user),
):
    row = _owner(db, user, enterprise_id)
    for name, value in payload.model_dump().items():
        setattr(row, name, value)
    row.updated_at = int(time.time())
    audit(db, user, "updated", "enterprises", row.id, row.id)
    _commit(db)
    return as_dict(row)


@router.delete("/enterprises/{enterprise_id}", status_code=204)
def delete_enterprise(
    enterprise_id: int,
    db=Depends(get_db),
    user=Depends(current_user),
):
    """Archive the enterprise (owner or admin). Enterprises are never hard-deleted: their audit
    trail, workflows, assessments and loans must stay intact and verifiable, and every one of
    those rows references the enterprise. Archived enterprises disappear from every list and
    lookup (404) for everyone; the rows and the audit history are kept."""
    row = _owner(db, user, enterprise_id)
    now = int(time.time())
    row.archived_at = now
    row.updated_at = now
    audit(db, user, "archived", "enterprises", row.id, row.id)
    _commit(db)


def _transaction_values(db, enterprise_id, payload, current=None):
    accounts = []
    for account_id in [payload.account_id, payload.destination_account_id]:
        if account_id is not None:
            account = _record(db, Account, enterprise_id, account_id)
            if payload.posted_on < account.opening_date or not account.active:
                raise HTTPException(
                    422,
                    "Transaction date precedes opening date or the account is inactive",
                )
            accounts.append(account)
    if len(accounts) == 2 and accounts[0].purpose != accounts[1].purpose:
        raise HTTPException(
            422,
            "Transfers between business and personal accounts require a separate recorded expense or contribution",
        )
    values = payload.model_dump()
    stable_fields = [
        "posted_on",
        "account_id",
        "destination_account_id",
        "kind",
        "amount",
        "counterparty",
        "method",
        "description",
    ]
    fingerprint_values = [
        format(payload.amount.quantize(Cent), "f") if k == "amount" else str(values[k])
        for k in stable_fields
    ]
    values["fingerprint"] = hashlib.sha256(
        json.dumps(fingerprint_values).encode()
    ).hexdigest()
    existing = db.scalar(
        select(Transaction.id).where(
            Transaction.enterprise_id == enterprise_id,
            Transaction.fingerprint == values["fingerprint"],
        )
    )
    if existing is not None and existing != current:
        raise HTTPException(409, "Identical ledger entry already exists")
    return values


def _repayment_values(db, enterprise_id, payload):
    loan = _record(db, Loan, enterprise_id, payload.loan_id)
    if payload.paid_on > date.today():
        raise HTTPException(422, "A recorded repayment cannot be in the future")
    scheduled = sum((Decimal(str(row["payment"])) for row in amortize(loan.principal, loan.months, loan.annual_rate)), Decimal(0))
    paid = db.scalar(select(func.coalesce(func.sum(Repayment.amount), 0)).where(
        Repayment.enterprise_id == enterprise_id, Repayment.loan_id == loan.id))
    if Decimal(str(paid)) + payload.amount > scheduled + Cent:
        raise HTTPException(422, "Repayments would exceed the total scheduled for this loan")
    return payload.model_dump()


# Explicit collection registry keeps this entry point limited to known schemas
# and prevents arbitrary attributes or database names from becoming query input.
COLLECTIONS = {
    "accounts": (Account, AccountInput),
    "transactions": (Transaction, TransactionInput),
    "invoices": (Invoice, ObligationInput),
    "payables": (Payable, ObligationInput),
    "debts": (Debt, DebtInput),
    "assets": (Asset, AssetInput),
    "loan-accounts": (Loan, LoanInput),
    "loans": (Loan, LoanInput),
    "repayments": (Repayment, RepaymentInput),
}
READ_COLLECTIONS = {
    **{k: pair[0] for k, pair in COLLECTIONS.items()},
    "assessments": Assessment,
    "simulations": Simulation,
    "improvements": Improvement,
    "passports": Passport,
    "consents": Consent,
    "grievances": Grievance,
    "imports": ImportBatch,
}


def _input(schema, value):
    try:
        return schema.model_validate(value)
    except ValidationError as exc:
        raise HTTPException(
            422,
            [
                {"loc": ["body", *e["loc"]], "msg": e["msg"], "type": e["type"]}
                for e in exc.errors(include_input=False)
            ],
        ) from exc


def _collection_view(row):
    data = as_dict(row)
    if isinstance(row, Passport):
        data.pop("share_digest")
    return data


def _fixed_monthly_payment(amount, financed_months, annual_rate):
    monthly_rate = Decimal(str(annual_rate)) / Decimal(1200)
    if monthly_rate == 0:
        return amount / financed_months
    growth_discount = (1 + monthly_rate) ** (-financed_months)
    return amount * monthly_rate / (1 - growth_discount)


def amortize(amount: Decimal, months: int, annual_rate) -> list[dict]:
    exact_due = _fixed_monthly_payment(amount, months, annual_rate)
    monthly_rate = Decimal(str(annual_rate)) / Decimal(1200)
    rows = []
    balance = amount
    for month in range(1, months + 1):
        interest = (balance * monthly_rate).quantize(Cent, ROUND_HALF_UP)
        principal = min(
            balance,
            max(Decimal(0), (exact_due - interest).quantize(Cent, ROUND_HALF_UP)),
        )
        if month == months:
            principal = balance
        balance -= principal
        rows.append(
            {
                "month": month,
                "payment": float(principal + interest),
                "interest": float(interest),
                "principal": float(principal),
                "balance": float(balance),
            }
        )
    return rows


def _next_month(day: date) -> date:
    year, month = (day.year, day.month + 1) if day.month < 12 else (day.year + 1, 1)
    return date(year, month, min(day.day, monthrange(year, month)[1]))


def _months_for_payment(principal, annual_rate, payment):
    """Months a fixed monthly payment needs to clear `principal`, or None when it cannot
    (no payment, or a payment that does not even cover the monthly interest)."""
    principal, payment = Decimal(str(principal)), Decimal(str(payment))
    if payment <= 0:
        return None
    monthly_rate = Decimal(str(annual_rate)) / Decimal(1200)
    if monthly_rate == 0:
        months = -(-principal // payment)
    else:
        interest = principal * monthly_rate
        if payment <= interest:
            return None
        months = math.ceil(-math.log(1 - float(interest / payment)) / math.log(1 + float(monthly_rate)))
    return int(max(1, min(600, months)))


def _outstanding_principal(loan, paid) -> Decimal:
    """Principal still owed after `paid` has been applied to the schedule, instalment by
    instalment; a part payment covers interest first. Never below zero."""
    balance, remaining = Decimal(loan.principal), Decimal(str(paid or 0))
    for row in amortize(loan.principal, loan.months, loan.annual_rate):
        if remaining <= 0 or balance <= 0:
            break
        payment, interest = Decimal(str(row["payment"])), Decimal(str(row["interest"]))
        if remaining >= payment:
            remaining -= payment
            balance = Decimal(str(row["balance"]))
        else:
            balance -= max(Decimal(0), remaining - interest)
            remaining = Decimal(0)
    return max(balance, Decimal(0))


def _debt_outstanding(db, enterprise_id) -> Decimal:
    """Debt still owed: scheduled debts reduce with their repayments, others stay at principal."""
    paid = dict(db.execute(
        select(Repayment.loan_id, func.sum(Repayment.amount))
        .where(Repayment.enterprise_id == enterprise_id).group_by(Repayment.loan_id)
    ).all())
    loans = {loan.id: loan for loan in db.scalars(select(Loan).where(Loan.enterprise_id == enterprise_id))}
    total = Decimal(0)
    for debt in db.scalars(select(Debt).where(Debt.enterprise_id == enterprise_id)):
        loan = loans.get(debt.loan_id) if debt.loan_id else None
        total += _outstanding_principal(loan, paid.get(loan.id, 0)) if loan else Decimal(debt.principal)
    return total


def _link_debt_to_loan(db, user, debt) -> None:
    """Create (or refresh) the loan account that schedules this debt's repayments. The schedule
    starts next month and treats the recorded principal as the balance owed today."""
    months = _months_for_payment(debt.principal, debt.annual_rate, debt.monthly_payment)
    loan = db.get(Loan, debt.loan_id) if debt.loan_id else None
    if months is None:
        if loan is not None:
            db.delete(loan)
            debt.loan_id = None
        return
    if loan is None:
        loan = Loan(enterprise_id=debt.enterprise_id, provenance="user_entered", name=debt.name,
                    principal=debt.principal, annual_rate=debt.annual_rate, months=months,
                    first_due=_next_month(date.today()))
        db.add(loan)
        db.flush()
        audit(db, user, "created", Loan.__tablename__, loan.id, debt.enterprise_id)
        debt.loan_id = loan.id
    else:
        loan.name, loan.principal, loan.annual_rate, loan.months = (
            debt.name, debt.principal, debt.annual_rate, months)


def _repayment_count(db, enterprise_id, loan_id) -> int:
    return db.scalar(select(func.count()).select_from(Repayment).where(
        Repayment.enterprise_id == enterprise_id, Repayment.loan_id == loan_id)) or 0


def _debt_for_loan(db, enterprise_id, loan_id):
    return db.scalar(select(Debt).where(Debt.enterprise_id == enterprise_id, Debt.loan_id == loan_id))


def _repayment_writer(db, user, enterprise_id, loan_id):
    """Staff may record repayments on any loan account. The business owner may record them on
    loan accounts that track one of their own debts (they are the one paying the lender)."""
    enterprise = can_access(db, user, enterprise_id)
    if user.role in STAFF_ROLES:
        return enterprise
    if loan_id is not None and (enterprise.owner_id == user.id or user.role == "admin") \
            and _debt_for_loan(db, enterprise_id, loan_id):
        return enterprise
    raise HTTPException(403, "Only staff may record repayments on bank loan accounts; "
                             "owners record repayments on their own debts")


@router.get("/enterprises/{enterprise_id}/overview")
def overview(
    enterprise_id: int,
    since: date | None = None,
    until: date | None = None,
    db=Depends(get_db),
    user=Depends(current_user),
):
    ent = can_access(db, user, enterprise_id)
    if since and until and until < since:
        raise HTTPException(422, "End date cannot precede start date")
    accounts = list(
        db.scalars(select(Account).where(Account.enterprise_id == enterprise_id))
    )
    account_ids = [a.id for a in accounts if a.purpose == "business"]
    balance = sum(
        (a.opening_balance for a in accounts if a.purpose == "business"), Decimal(0)
    )
    all_business = (
        Transaction.enterprise_id == enterprise_id,
        Transaction.account_id.in_(account_ids),
    )
    for kind, total in db.execute(
        select(Transaction.kind, func.sum(Transaction.amount))
        .where(*all_business)
        .group_by(Transaction.kind)
    ):
        if kind == "income":
            balance += total
        if kind == "expense":
            balance -= total
    predicate = [*all_business, Transaction.kind != "transfer"]
    if since is not None:
        predicate.append(Transaction.posted_on >= since)
    if until is not None:
        predicate.append(Transaction.posted_on <= until)
    # SQL substr is portable across SQLite and PostgreSQL on text casts.
    month = func.substr(func.cast(Transaction.posted_on, String), 1, 7)
    grouped = db.execute(
        select(month, Transaction.kind, func.sum(Transaction.amount))
        .where(*predicate)
        .group_by(month, Transaction.kind)
        .order_by(month)
    )
    monthly = defaultdict(lambda: {"income": Decimal(0), "expense": Decimal(0)})
    for month_key, kind, value in grouped:
        monthly[month_key][kind] = value
    income = sum((m["income"] for m in monthly.values()), Decimal(0))
    expense = sum((m["expense"] for m in monthly.values()), Decimal(0))

    def total(model, value, *extra):
        return db.scalar(
            select(func.coalesce(func.sum(value), 0)).where(
                model.enterprise_id == ent.id, *extra
            )
        )

    summary = {
        "income": float(income),
        "expense": float(expense),
        "cash_flow": float(income - expense),
        "cash_balance": float(balance),
        "invoices_due": float(total(Invoice, Invoice.amount - Invoice.paid_amount)),
        "payables_due": float(total(Payable, Payable.amount - Payable.paid_amount)),
        "debt_recorded": float(total(Debt, Debt.principal)),
        "debt_outstanding": float(_debt_outstanding(db, ent.id)),
        "monthly_debt_commitments": float(total(Debt, Debt.monthly_payment)),
        "liquid_assets": float(total(Asset, Asset.value, Asset.liquid.is_(True))),
        "monthly": [
            {
                "month": m,
                "income": float(v["income"]),
                "expense": float(v["expense"]),
                "net": float(v["income"] - v["expense"]),
            }
            for m, v in monthly.items()
        ],
        "counts": {
            key: db.scalar(
                select(func.count())
                .select_from(model)
                .where(model.enterprise_id == enterprise_id)
            )
            for key, model in READ_COLLECTIONS.items()
            if key in {"accounts", "transactions", "assessments", "loan-accounts"}
        },
    }
    latest = db.scalar(
        select(Assessment)
        .where(Assessment.enterprise_id == ent.id)
        .order_by(Assessment.id.desc())
        .limit(1)
    )
    summary["latest_assessment"] = (
        None
        if latest is None
        else {
            "id": latest.id,
            "probability": latest.result["probability"],
            "model_version": latest.result["model_version"],
            "created_at": latest.created_at,
        }
    )
    return summary


@router.post("/enterprises/{enterprise_id}/assessments", status_code=201)
def assess(
    enterprise_id: int,
    payload: AssessmentInput,
    db=Depends(get_db),
    user=Depends(current_user),
    service=Depends(get_service),
):
    access = can_access(db, user, enterprise_id)
    if user.id != access.owner_id and user.role not in {
        "officer",
        "supervisor",
        "admin",
    }:
        raise HTTPException(403, "This role cannot create model simulations")
    # Existing feature validation and model are reused unchanged. Persist no age:
    # it is accepted by the inherited context schema but is not a model input.
    features = payload.features.model_dump(exclude={"age"})
    result = ScoreResponse.model_validate(service.score(features)).model_dump(
        mode="json"
    )
    if payload.input_sources.keys() - features.keys():
        raise HTTPException(422, "Unknown feature in input sources")
    result["input_sources"] = payload.input_sources
    return _store(
        db,
        user,
        enterprise_id,
        Assessment,
        {
            "features": features,
            "result": result,
            "sample_label": payload.sample_label,
        },
        "model_generated",
    )


class SimulationInput(Input):
    name: Label
    amount: PositiveMoney
    annual_rate: Decimal = Field(ge=0, le=100, max_digits=6, decimal_places=3)
    months: int = Field(ge=1, le=600)
    monthly_income: Money
    monthly_expense: Money
    revenue_shock: Decimal = Field(0, ge=-1, le=1)
    expense_shock: Decimal = Field(0, ge=-1, le=3)
    investment_cost: Money = Decimal(0)
    incremental_monthly_income: Money = Decimal(0)
    incremental_monthly_expense: Money = Decimal(0)
    observation_period: str | None = Field(None, pattern=r"^\d{4}$")


@router.post("/enterprises/{enterprise_id}/simulations", status_code=201)
def simulation(
    enterprise_id: int,
    payload: SimulationInput,
    db=Depends(get_db),
    user=Depends(current_user),
):
    can_access(db, user, enterprise_id)
    schedule = amortize(payload.amount, payload.months, payload.annual_rate)
    payment = Decimal(str(schedule[0]["payment"]))
    base_cash = payload.monthly_income - payload.monthly_expense
    stressed_cash = payload.monthly_income * (
        1 + payload.revenue_shock
    ) - payload.monthly_expense * (1 + payload.expense_shock)
    net_increment = (
        payload.incremental_monthly_income - payload.incremental_monthly_expense
    )
    result = {
        "monthly_payment": float(payment),
        "total_interest": round(sum(row["interest"] for row in schedule), 2),
        "base_cash_after_payment": float(base_cash - payment),
        "stressed_cash_after_payment": float(stressed_cash - payment),
        "base_dscr": float(base_cash / payment) if payment else None,
        "stressed_dscr": float(stressed_cash / payment) if payment else None,
        "payback_months": float(payload.investment_cost / net_increment)
        if net_increment > 0
        else None,
        # When the loan pays for an expansion, the monthly cash it adds (or costs) belongs in
        # the affordability answer too, not only in the payback period.
        "expansion_cash_after_payment": float(base_cash + net_increment - payment)
        if (payload.incremental_monthly_income or payload.incremental_monthly_expense)
        else None,
        "schedule": schedule,
    }
    configuration = payload.model_dump(mode="json")
    if payload.observation_period:
        from .intelligence import indicators
        source = next((item for item in indicators() if item["id"] == "FP.CPI.TOTL.ZG"), None)
        point = next((p for p in source["points"] if p["period"] == payload.observation_period), None) if source else None
        if not point or abs(float(payload.expense_shock)-float(point["value"])/100) > 0.000001:
            raise HTTPException(422, "The selected official observation does not match this expense assumption")
        configuration["observation"] = {"id":source["id"],"source_url":source["url"],
                                        "retrieved":source["retrieved"],"sha256":source["sha256"],**point}
    return _store(
        db,
        user,
        enterprise_id,
        Simulation,
        {
            "name": payload.name,
            "configuration": configuration,
            "result": result,
        },
        "simulated",
    )


class ImportInput(Input):
    csv_text: str = Field(min_length=10, max_length=150000)
    preview: bool = True


@router.post("/enterprises/{enterprise_id}/transactions/import")
def import_transactions(
    enterprise_id: int,
    payload: ImportInput,
    db=Depends(get_db),
    user=Depends(current_user),
):
    """Kept for existing callers: the transactions-only form of the import centre
    (``POST /enterprises/{id}/import``). Accounts may be given by name or by ID."""
    from .importer import ImportRequest, import_records
    result = import_records(
        enterprise_id,
        ImportRequest(csv_text=payload.csv_text, record_type="transactions", preview=payload.preview),
        db, user,
    )
    keep = ("accepted", "errors", "preview", "batch_id")
    return {key: result[key] for key in keep if key in result}


class CohortInput(Input):
    name: Label
    sector: str | None = Field(None, max_length=80)
    district: str | None = Field(None, max_length=90)
    enterprise_ids: list[int] | None = Field(None, min_length=1, max_length=500)

    @model_validator(mode="after")
    def filter_or_static(self):
        if self.enterprise_ids is not None and (self.sector or self.district):
            raise ValueError("Choose fixed members or a dynamic filter")
        return self


@router.post("/cohorts", status_code=201)
def create_cohort(payload: CohortInput, db=Depends(get_db), user=Depends(current_user)):
    ids = payload.enterprise_ids
    if ids is not None and len(set(ids)) != len(ids):
        raise HTTPException(422, "Select each member only once")
    for identifier in ids or []:
        can_access(db, user, identifier)
    row = Cohort(owner_id=user.id, **payload.model_dump())
    db.add(row)
    db.flush()
    audit(db, user, "created", "cohorts", row.id, None)
    _commit(db)
    return as_dict(row)


@router.get("/cohorts")
def list_cohorts(db=Depends(get_db), user=Depends(current_user)):
    return [
        as_dict(row)
        for row in db.scalars(select(Cohort).where(Cohort.owner_id == user.id))
    ]


@router.get("/cohorts/{cohort_id}")
def cohort_statistics(cohort_id: int, db=Depends(get_db), user=Depends(current_user)):
    row = db.get(Cohort, cohort_id)
    from .workspace_records import CohortGrant

    if not row or (row.owner_id != user.id and not db.get(CohortGrant,(cohort_id,user.id))):
        raise HTTPException(404, "Cohort not found")
    selection = accessible_enterprises(db, user)
    if row.enterprise_ids is not None:
        selection = selection.where(Enterprise.id.in_(row.enterprise_ids))
    if row.sector:
        selection = selection.where(func.lower(Enterprise.sector) == row.sector.lower())
    if row.district:
        selection = selection.where(
            func.lower(Enterprise.district) == row.district.lower()
        )
    mapped = selection.with_only_columns(Enterprise.id).subquery()
    totals = (
        select(
            Transaction.enterprise_id, Transaction.kind, func.sum(Transaction.amount)
        )
        .join(
            Account,
            (Account.enterprise_id == Transaction.enterprise_id)
            & (Account.id == Transaction.account_id),
        )
        .where(
            Transaction.enterprise_id.in_(select(mapped.c.id)),
            Account.purpose == "business",
            Transaction.kind != "transfer",
        )
        .group_by(Transaction.enterprise_id, Transaction.kind)
    )
    members = {
        e.id: {
            "id": e.id,
            "name": e.name,
            "sector": e.sector,
            "district": e.district,
            "income": 0,
            "expense": 0,
            "cash_balance": 0,
        }
        for e in db.scalars(selection.order_by(Enterprise.id).limit(500))
    }
    for identifier, kind, amount in db.execute(totals):
        if identifier in members:
            members[identifier][kind] = float(amount)
    for enterprise_id, amount in db.execute(
        select(Account.enterprise_id, func.sum(Account.opening_balance))
        .where(Account.enterprise_id.in_(members), Account.purpose == "business")
        .group_by(Account.enterprise_id)
    ):
        members[enterprise_id]["cash_balance"] = float(amount)
    for member in members.values():
        member["cash_flow"] = member["income"] - member["expense"]
        member["cash_balance"] += member["cash_flow"]
    return {
        "cohort": as_dict(row),
        "members": list(members.values()),
        "count": len(members),
        "income": sum(m["income"] for m in members.values()),
        "expense": sum(m["expense"] for m in members.values()),
    }


class ImprovementInput(Input):
    assessment_id: int = Field(gt=0)
    name: Label
    target_date: date


@router.post("/enterprises/{enterprise_id}/improvements", status_code=201)
def create_improvement(
    enterprise_id: int,
    payload: ImprovementInput,
    db=Depends(get_db),
    user=Depends(current_user),
):
    _owner(db, user, enterprise_id)
    source = _record(db, Assessment, enterprise_id, payload.assessment_id)
    recourse = source.result["recourse"]
    if recourse["status"] != "found" or not recourse["changes"]:
        raise HTTPException(422, "This assessment has no feasible model recourse")
    return _store(
        db,
        user,
        enterprise_id,
        Improvement,
        {
            **payload.model_dump(),
            "actions": [
                {**change, "completed": False} for change in recourse["changes"]
            ],
        },
        "model_generated",
    )


class ProgressInput(Input):
    version: int = Field(gt=0)
    completed: list[int] = Field(max_length=3)


@router.put("/enterprises/{enterprise_id}/improvements/{record_id}/progress")
def update_progress(
    enterprise_id: int,
    record_id: int,
    payload: ProgressInput,
    db=Depends(get_db),
    user=Depends(current_user),
):
    _owner(db, user, enterprise_id)
    row = _record(db, Improvement, enterprise_id, record_id)
    if any(index < 0 or index >= len(row.actions) for index in payload.completed):
        raise HTTPException(422, "Unknown action")
    actions = [
        {**item, "completed": i in payload.completed}
        for i, item in enumerate(row.actions)
    ]
    status = (
        "complete"
        if all(i["completed"] for i in actions)
        else "in_progress"
        if payload.completed
        else "planned"
    )
    return _revise(
        db, user, row, payload.version, {"actions": actions, "status": status}
    )


class ShareInput(Input):
    valid_for_hours: int = Field(24, ge=1, le=168)


@router.post("/enterprises/{enterprise_id}/passports", status_code=201)
def create_passport(
    enterprise_id: int,
    payload: ShareInput,
    db=Depends(get_db),
    user=Depends(current_user),
):
    ent = _owner(db, user, enterprise_id)
    fin = overview(enterprise_id, db=db, user=user)
    latest_assess = db.scalar(
        select(Assessment)
        .where(Assessment.enterprise_id == ent.id)
        .order_by(Assessment.id.desc())
        .limit(1)
    )
    snapshot = {
        "enterprise": ent.name,
        "sector": ent.sector,
        "district": ent.district,
        "udyam": ent.udyam,
        "gst_status": ent.gst_status,
        "cash_balance": fin["cash_balance"],
        "income": fin["income"],
        "expense": fin["expense"],
        "cash_flow": fin["cash_flow"],
        "invoices_due": fin["invoices_due"],
        "debt_outstanding": fin["debt_outstanding"],
        "probability": latest_assess.result["probability"] if latest_assess else None,
        "decision": latest_assess.result["decision"] if latest_assess else None,
        "model_version": latest_assess.result["model_version"] if latest_assess else None,
        "platform_validated_identity": False,
        "recorded_at": int(time.time()),
        "assessment_count": db.scalar(
            select(func.count())
            .select_from(Assessment)
            .where(Assessment.enterprise_id == ent.id)
        ),
    }
    token = secrets.token_urlsafe(32)
    row = _store(
        db,
        user,
        enterprise_id,
        Passport,
        {
            "payload": snapshot,
            "fingerprint": hashlib.sha256(
                json.dumps(snapshot, sort_keys=True).encode()
            ).hexdigest(),
            "share_digest": hashlib.sha256(token.encode()).hexdigest(),
            "share_expires": int(time.time()) + payload.valid_for_hours * 3600,
        },
        "calculated",
    )
    row.pop("share_digest")
    return {**row, "share_token": token}


public_router = APIRouter(tags=["Platform public passport"])


@public_router.get("/platform-passport/{token}")
@router.get("/passports/share/{token}")
def shared_passport(token: str, response: Response, db=Depends(get_db)):
    if len(token) != 43:
        raise HTTPException(404, "Share link unavailable")
    row = db.scalar(
        select(Passport).where(
            Passport.share_digest == hashlib.sha256(token.encode()).hexdigest(),
            Passport.share_expires > time.time(),
        )
    )
    if not row:
        raise HTTPException(404, "Share link unavailable")
    response.headers["Cache-Control"] = "no-store"
    return {
        "payload": row.payload,
        "fingerprint": row.fingerprint,
        "share_expires": row.share_expires,
    }


@router.delete("/enterprises/{enterprise_id}/passports/{record_id}/share")
def revoke_passport(
    enterprise_id: int, record_id: int, db=Depends(get_db), user=Depends(current_user)
):
    _owner(db, user, enterprise_id)
    row = _record(db, Passport, enterprise_id, record_id)
    return _revise(
        db, user, row, row.version, {"share_digest": None, "share_expires": None}
    )


@router.get("/enterprises/{enterprise_id}/portfolio")
def portfolio(
    enterprise_id: int,
    as_of: date | None = None,
    db=Depends(get_db),
    user=Depends(current_user),
):
    can_access(db, user, enterprise_id)
    cutoff = as_of or date.today()
    repayments = dict(
        db.execute(
            select(Repayment.loan_id, func.sum(Repayment.amount))
            .where(
                Repayment.enterprise_id == enterprise_id, Repayment.paid_on <= cutoff
            )
            .group_by(Repayment.loan_id)
        ).all()
    )
    debts = {d.loan_id: d for d in db.scalars(
        select(Debt).where(Debt.enterprise_id == enterprise_id, Debt.loan_id.is_not(None)))}
    rows = []
    for loan in db.scalars(
        select(Loan).where(Loan.enterprise_id == enterprise_id).order_by(Loan.id)
    ):
        schedule = amortize(loan.principal, loan.months, loan.annual_rate)
        elapsed = 0
        if cutoff >= loan.first_due:
            months_elapsed = (
                (cutoff.year - loan.first_due.year) * 12
                + cutoff.month
                - loan.first_due.month
            )
            due_day = min(loan.first_due.day, monthrange(cutoff.year, cutoff.month)[1])
            elapsed = min(loan.months, months_elapsed + int(cutoff.day >= due_day))
        amounts = [Decimal(str(month["payment"])) for month in schedule]
        due = sum(amounts[:elapsed], Decimal(0))
        planned = sum(amounts, Decimal(0))
        paid = repayments.get(loan.id, Decimal(0))
        source = debts.get(loan.id)
        rows.append(
            {
                **as_dict(loan),
                "source_debt_id": source.id if source else None,
                "outstanding_principal": float(_outstanding_principal(loan, paid)),
                "paid": float(paid),
                "due_through_date": float(due),
                "scheduled_remaining": float(max(Decimal(0), planned - paid)),
                "overdue": float(max(Decimal(0), due - paid)),
            }
        )
    return {
        "as_of": cutoff,
        "accounts": rows,
        "principal_recorded": sum(r["principal"] for r in rows),
        "outstanding_principal": sum(r["outstanding_principal"] for r in rows),
        "repayments_recorded": sum(r["paid"] for r in rows),
        "overdue_scheduled_amount": sum(r["overdue"] for r in rows),
    }


class PolicyInput(Input):
    name: Label
    version: str = Field(min_length=1, max_length=40)
    description: str = Field(min_length=10, max_length=2000)
    effective_on: date


@router.get("/policies")
def policies(db=Depends(get_db), user=Depends(current_user)):
    return [
        as_dict(row)
        for row in db.scalars(
            select(Policy).order_by(Policy.effective_on.desc(), Policy.id.desc())
        )
    ]


@router.post("/policies", status_code=201)
def create_policy(payload: PolicyInput, db=Depends(get_db), user=Depends(current_user)):
    if user.role not in {"admin", "compliance"}:
        raise HTTPException(403, "Compliance or administrator required")
    row = Policy(**payload.model_dump())
    db.add(row)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Policy version already exists") from exc
    audit(db, user, "created", "policies", row.id, None)
    _commit(db)
    return as_dict(row)


class ConsentInput(Input):
    policy_id: int = Field(gt=0)
    granted: bool


@router.post("/enterprises/{enterprise_id}/consents", status_code=201)
def consent(
    enterprise_id: int,
    payload: ConsentInput,
    db=Depends(get_db),
    user=Depends(current_user),
):
    _owner(db, user, enterprise_id)
    policy = db.get(Policy, payload.policy_id)
    if not policy or policy.effective_on > date.today():
        raise HTTPException(422, "Choose an effective policy version")
    return _store(db, user, enterprise_id, Consent, payload.model_dump())


class GrievanceInput(Input):
    subject: Label
    detail: str = Field(min_length=10, max_length=2000)


class GrievanceReview(Input):
    version: int = Field(gt=0)
    status: Literal["under_review", "resolved"]
    resolution: str = Field(min_length=10, max_length=2000)


@router.post("/enterprises/{enterprise_id}/grievances", status_code=201)
def create_grievance(
    enterprise_id: int,
    payload: GrievanceInput,
    db=Depends(get_db),
    user=Depends(current_user),
):
    _owner(db, user, enterprise_id)
    return _store(db, user, enterprise_id, Grievance, payload.model_dump())


@router.put("/enterprises/{enterprise_id}/grievances/{record_id}/review")
def review_grievance(
    enterprise_id: int,
    record_id: int,
    payload: GrievanceReview,
    db=Depends(get_db),
    user=Depends(current_user),
):
    can_access(db, user, enterprise_id)
    if user.role not in {"admin", "compliance", "supervisor"}:
        raise HTTPException(403, "Reviewer required")
    row = _record(db, Grievance, enterprise_id, record_id)
    if row.status == "resolved":
        raise HTTPException(409, "This grievance is already resolved")
    return _revise(
        db, user, row, payload.version, payload.model_dump(exclude={"version"})
    )


@router.get("/enterprises/{enterprise_id}/audit")
def audit_history(
    enterprise_id: int,
    before: int | None = Query(None, gt=0),
    limit: int = Query(100, ge=1, le=200),
    db=Depends(get_db),
    user=Depends(current_user),
):
    can_access(db, user, enterprise_id)
    query = select(Audit).where(Audit.enterprise_id == enterprise_id)
    if before is not None:
        query = query.where(Audit.id < before)
    return [
        {**as_dict(row), "entity_type": row.object_type, "entity_id": row.object_id}
        for row in db.scalars(query.order_by(Audit.id.desc()).limit(limit))
    ]


def _revise(db, user, row, version, values):
    model = type(row)
    query = (
        update(model)
        .where(
            model.id == row.id,
            model.enterprise_id == row.enterprise_id,
            model.version == version,
        )
        .values(**values, version=version + 1)
    )
    result = db.execute(query)
    if result.rowcount != 1:
        db.rollback()
        raise HTTPException(409, "The record changed. Reload it before editing.")
    audit(db, user, "updated", model.__tablename__, row.id, row.enterprise_id)
    _commit(db)
    db.refresh(row)
    return _collection_view(row)


@router.get("/enterprises/{enterprise_id}/{collection}")
def records(
    enterprise_id: int,
    collection: str,
    before: int | None = Query(None, gt=0),
    limit: int = Query(100, ge=1, le=200),
    db=Depends(get_db),
    user=Depends(current_user),
):
    can_access(db, user, enterprise_id)
    if collection not in READ_COLLECTIONS:
        raise HTTPException(404, "Collection not found")
    model = READ_COLLECTIONS[collection]
    query = select(model).where(model.enterprise_id == enterprise_id)
    if before is not None:
        query = query.where(model.id < before)
    return [
        _collection_view(row)
        for row in db.scalars(query.order_by(model.id.desc()).limit(limit))
    ]


@router.get("/enterprises/{enterprise_id}/{collection}/{record_id}")
def one_record(
    enterprise_id: int,
    collection: str,
    record_id: int,
    db=Depends(get_db),
    user=Depends(current_user),
):
    can_access(db, user, enterprise_id)
    if collection not in READ_COLLECTIONS:
        raise HTTPException(404, "Collection not found")
    return _collection_view(
        _record(db, READ_COLLECTIONS[collection], enterprise_id, record_id)
    )


@router.post("/enterprises/{enterprise_id}/{collection}", status_code=201)
def create_record(
    enterprise_id: int,
    collection: str,
    payload: dict,
    db=Depends(get_db),
    user=Depends(current_user),
):
    if collection not in COLLECTIONS:
        _owner(db, user, enterprise_id)
        raise HTTPException(404, "Collection not found")
    model, schema = COLLECTIONS[collection]
    if collection in {"loans", "loan-accounts"}:
        _staff(db, user, enterprise_id)
    elif collection == "repayments":
        # Authorise before validating the body, as every other collection does.
        # Forms send select values as text ("7"); read them the way the schema will.
        raw = payload.get("loan_id")
        if isinstance(raw, str) and raw.strip().isdigit():
            raw = int(raw.strip())
        _repayment_writer(db, user, enterprise_id, raw if isinstance(raw, int) and not isinstance(raw, bool) else None)
    else:
        _owner(db, user, enterprise_id)
    value = _input(schema, payload)
    if model is Transaction:
        values = _transaction_values(db, enterprise_id, value)
    elif model is Repayment:
        values = _repayment_values(db, enterprise_id, value)
    else:
        values = value.model_dump()
    if model is Debt:
        return _store_debt(db, user, enterprise_id, values)
    return _store(db, user, enterprise_id, model, values)


@router.put("/enterprises/{enterprise_id}/{collection}/{record_id}")
def update_record(
    enterprise_id: int,
    collection: str,
    record_id: int,
    payload: dict,
    version: int | None = Query(None, gt=0),
    db=Depends(get_db),
    user=Depends(current_user),
):
    _owner(db, user, enterprise_id)
    if collection not in {
        "accounts",
        "transactions",
        "invoices",
        "payables",
        "debts",
        "assets",
    }:
        raise HTTPException(404, "Editable collection not found")
    model, schema = COLLECTIONS[collection]
    row = _record(db, model, enterprise_id, record_id)
    values = dict(payload)
    body_version = values.pop("version", None)
    if version is not None and body_version is not None and version != body_version:
        raise HTTPException(422, "Conflicting record versions")
    version = version if version is not None else body_version
    if type(version) is not int or version < 1:
        raise HTTPException(422, "A positive record version is required")
    value = _input(schema, values)
    if model is Account and (
        row.purpose != value.purpose or row.opening_date != value.opening_date
    ):
        linked = db.scalar(
            select(Transaction.id)
            .where(
                Transaction.enterprise_id == enterprise_id,
                (Transaction.account_id == row.id)
                | (Transaction.destination_account_id == row.id),
            )
            .limit(1)
        )
        if linked:
            raise HTTPException(
                409,
                "Account purpose and opening date cannot change after ledger activity",
            )
    values = (
        _transaction_values(db, enterprise_id, value, row.id)
        if model is Transaction
        else value.model_dump()
    )
    if model is Debt and row.loan_id and _repayment_count(db, enterprise_id, row.loan_id):
        changed = {k for k in ("principal", "annual_rate", "monthly_payment")
                   if Decimal(str(values[k])) != Decimal(str(getattr(row, k)))}
        if changed:
            raise HTTPException(409, "Repayments are already recorded against this debt, so its principal, "
                                     "rate and monthly payment can no longer change. Record a new repayment instead.")
    result = _revise(db, user, row, version, values)
    if model is Debt:
        fresh = db.get(Debt, row.id)
        db.refresh(fresh)
        _link_debt_to_loan(db, user, fresh)
        _commit(db)
        result = as_dict(fresh)
    return result


@router.delete("/enterprises/{enterprise_id}/{collection}/{record_id}", status_code=204)
def delete_record(
    enterprise_id: int,
    collection: str,
    record_id: int,
    db=Depends(get_db),
    user=Depends(current_user),
):
    if collection == "repayments":
        _repayment_writer(db, user, enterprise_id, _record(db, Repayment, enterprise_id, record_id).loan_id)
    else:
        _owner(db, user, enterprise_id)
    if collection not in {
        "accounts",
        "transactions",
        "invoices",
        "payables",
        "debts",
        "assets",
        "repayments",
    }:
        raise HTTPException(404, "Deletable collection not found")
    model, _ = COLLECTIONS[collection]
    row = _record(db, model, enterprise_id, record_id)
    if model is Debt and row.loan_id:
        if _repayment_count(db, enterprise_id, row.loan_id):
            raise HTTPException(409, "Repayments are recorded against this debt. Remove them first.")
        loan = db.get(Loan, row.loan_id)
        if loan is not None:
            audit(db, user, "deleted", Loan.__tablename__, loan.id, enterprise_id)
            db.delete(loan)
    if model is Account:
        linked = db.scalar(
            select(Transaction.id)
            .where(
                Transaction.enterprise_id == enterprise_id,
                (Transaction.account_id == row.id)
                | (Transaction.destination_account_id == row.id),
            )
            .limit(1)
        )
        if linked:
            raise HTTPException(
                409,
                "Cannot delete account while transactions still reference it",
            )
    audit(db, user, "deleted", collection, row.id, enterprise_id)
    db.delete(row)
    _commit(db)
