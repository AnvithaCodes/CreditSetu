"""Administrator-only record browsing with explicitly allowed state transitions."""
from dataclasses import dataclass
from decimal import Decimal
from hashlib import sha256
import json
import time
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from starlette.requests import HTTPConnection
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import BigInteger, ForeignKey, String, cast, delete, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, Session, mapped_column

from . import compliance, financing, geography, newsroom, registry, science, workflow, workspace_records
from .core import Audit, Base, Enterprise, SessionToken, User, audit, current_user, desktop_account, get_db, workspace_account

router = APIRouter(prefix="/admin", tags=["Administration"])


class AdminChange(Base):
    __tablename__ = "platform_admin_changes"
    id: Mapped[int] = mapped_column(primary_key=True)
    actor_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"), index=True)
    catalog: Mapped[str] = mapped_column(String(64))
    record_id: Mapped[str] = mapped_column(String(64))
    action: Mapped[str] = mapped_column(String(16))
    fields: Mapped[str] = mapped_column(String(350), default="")
    reason: Mapped[str] = mapped_column(String(500))
    created_at: Mapped[int] = mapped_column(
        BigInteger, default=lambda: int(time.time()), index=True
    )


@dataclass(frozen=True)
class Table:
    title: str
    group: str
    model: type
    columns: tuple[str, ...]
    search: tuple[str, ...] = ()
    extra: tuple[str, ...] = ()
    editable: tuple[str, ...] = ()
    schema: type[BaseModel] | None = None
    uuid_key: bool = False
    key: str = "id"


class UserName(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    display_name: str = Field(min_length=2, max_length=120)


# Fields outside this catalogue never enter search, sort, serialization or updates.
TABLES = {
    "users": Table(
        "Platform users", "Directory", User,
        ("id", "display_name", "email", "role", "active"),
        search=("display_name", "email", "role"), editable=("display_name",), schema=UserName,
    ),
    "enterprises": Table(
        "Enterprises", "Directory", Enterprise,
        ("id", "name", "owner_id", "sector", "district", "state", "updated_at"),
        search=("name", "sector", "district", "state"),
        extra=("category", "structure", "established", "employee_count", "pin", "address",
               "registration", "udyam", "gst_status", "revenue_source", "operating_model",
               "seasonal", "description", "provenance", "created_at"),
        editable=("name", "sector", "state", "district", "pin", "description"),
        schema=registry.EnterpriseInput,
    ),
    "locations": Table(
        "Enterprise map locations", "Directory", geography.Location,
        ("enterprise_id", "purpose", "latitude", "longitude", "provenance"),
        search=("purpose",), key="enterprise_id",
    ),
    "accounts": Table(
        "Financial accounts", "Financial records", registry.Account,
        ("id", "enterprise_id", "name", "institution", "category", "opening_balance", "active"),
        search=("name", "institution", "category"), extra=("purpose", "opening_date", "version", "provenance"),
        editable=("name", "institution"), schema=registry.AccountInput,
    ),
    "transactions": Table(
        "Posted transactions", "Financial records", registry.Transaction,
        ("id", "enterprise_id", "posted_on", "kind", "category", "amount", "reconciled"),
        search=("kind", "category", "counterparty"),
        extra=("account_id", "destination_account_id", "counterparty", "method", "description",
               "recurring", "import_id", "version", "provenance"),
    ),
    "invoice-register": Table(
        "Invoices", "Financial records", registry.Invoice,
        ("id", "enterprise_id", "reference", "counterparty", "due_on", "amount", "paid_amount"),
        search=("reference", "counterparty"), extra=("issued_on", "description", "version"),
        editable=("description",), schema=registry.ObligationInput,
    ),
    "supplier-payables": Table(
        "Supplier payables", "Financial records", registry.Payable,
        ("id", "enterprise_id", "reference", "counterparty", "due_on", "amount", "paid_amount"),
        search=("reference", "counterparty"), extra=("issued_on", "description", "version"),
        editable=("description",), schema=registry.ObligationInput,
    ),
    "external-debts": Table(
        "Existing debts", "Financial records", registry.Debt,
        ("id", "enterprise_id", "name", "principal", "annual_rate", "monthly_payment", "opened_on"),
        search=("name",), extra=("version",), editable=("name",), schema=registry.DebtInput,
    ),
    "assets": Table(
        "Assets", "Financial records", registry.Asset,
        ("id", "enterprise_id", "name", "category", "value", "valued_on", "liquid"),
        search=("name", "category"), extra=("version",), editable=("name",), schema=registry.AssetInput,
    ),
    "loans": Table(
        "Loan accounts", "Financial records", registry.Loan,
        ("id", "enterprise_id", "name", "principal", "annual_rate", "months", "first_due"),
        search=("name",),
    ),
    "repayments": Table(
        "Repayments", "Financial records", registry.Repayment,
        ("id", "enterprise_id", "loan_id", "reference", "amount", "paid_on"),
        search=("reference",),
    ),
    "imports": Table(
        "CSV imports", "Financial records", registry.ImportBatch,
        ("id", "enterprise_id", "created_at", "row_count", "provenance"),
    ),
    "applications": Table(
        "Credit applications", "Applications", workflow.LoanApplication,
        ("id", "enterprise_id", "title", "requested_amount", "tenure_months",
         "financing_category", "created_at"),
        search=("title", "purpose", "financing_category"),
        extra=("assessment_id", "created_by", "purpose", "justification", "repayment_source"),
    ),
    "workflows": Table(
        "Review workflows", "Applications", workflow.Workflow,
        ("id", "application_id", "template_id", "status", "version", "created_at", "completed_at"),
        search=("status",),
    ),
    "review-tasks": Table(
        "Workflow tasks", "Applications", workflow.Task,
        ("id", "workflow_id", "title", "status", "assigned_officer_id", "priority", "due_at"),
        search=("title", "status", "priority"),
        extra=("description", "estimated_duration", "evidence_required", "evidence_note",
               "mandatory", "started_at", "completed_at"),
    ),
    "review-events": Table(
        "Workflow events", "Applications", workflow.WorkflowEvent,
        ("id", "workflow_id", "version", "actor_id", "operation", "created_at"),
        search=("operation",), extra=("detail",),
    ),
    "review-templates": Table(
        "Workflow template versions", "Applications", workflow.WorkflowTemplate,
        ("id", "enterprise_id", "name", "version", "created_by", "published_at"),
        search=("name",), extra=("graph",),
    ),
    "peer-reviews": Table(
        "Peer reviews", "Applications", workflow.PeerReview,
        ("id", "workflow_id", "task_id", "reviewer_id", "recommendation", "created_at", "responded_at"),
        search=("recommendation",), extra=("requested_by", "body", "response"),
    ),
    "assessments": Table(
        "Stored assessments", "Analysis", registry.Assessment,
        ("id", "enterprise_id", "sample_label", "provenance", "created_at"),
        search=("sample_label",), extra=("features", "result"),
    ),
    "simulations": Table(
        "Planning scenarios", "Analysis", registry.Simulation,
        ("id", "enterprise_id", "name", "provenance", "created_at"),
        search=("name",), extra=("configuration", "result", "version"),
    ),
    "cohorts": Table(
        "Cohorts", "Analysis", registry.Cohort,
        ("id", "owner_id", "name", "sector", "district"), search=("name", "sector", "district"),
        extra=("enterprise_ids",),
    ),
    "optimisations": Table(
        "Optimisation runs", "Analysis", science.Optimisation,
        ("id", "enterprise_id", "assessment_id", "name", "model_version", "target", "created_at"),
        search=("name", "model_version"), extra=("objective_version", "baseline_probability", "threshold",
                                                "baseline", "config"), uuid_key=True,
    ),
    "plans": Table(
        "Optimisation improvement plans", "Analysis", science.ImprovementPlan,
        ("id", "candidate_id", "title", "status", "created_by", "created_at"),
        search=("title", "status"), uuid_key=True,
    ),
    "recourse-plans": Table(
        "Assessment improvement plans", "Analysis", registry.Improvement,
        ("id", "enterprise_id", "assessment_id", "name", "status", "target_date"),
        search=("name", "status"), extra=("actions", "created_at", "version"),
    ),
    "passports": Table(
        "Credit Passport versions", "Governance", registry.Passport,
        ("id", "enterprise_id", "fingerprint", "share_expires", "created_at"),
        extra=("payload", "provenance"),
    ),
    "policies": Table(
        "Policy versions", "Governance", registry.Policy,
        ("id", "name", "version", "effective_on"), search=("name", "version"), extra=("description",),
    ),
    "consents": Table(
        "Consent events", "Governance", registry.Consent,
        ("id", "enterprise_id", "policy_id", "granted", "created_at"),
    ),
    "grievances": Table(
        "Grievances", "Governance", registry.Grievance,
        ("id", "enterprise_id", "subject", "status", "created_at"),
        search=("subject", "status"), extra=("detail", "resolution"),
    ),
    "compliance-findings": Table(
        "Compliance findings", "Governance", compliance.Finding,
        ("id", "task_id", "actor_id", "clause_id", "source_label"), search=("source_label",),
        extra=("source_url", "source_sha256", "note"),
    ),
    "field-visits": Table(
        "Field visits", "Review operations", geography.FieldVisit,
        ("id", "enterprise_id", "workflow_id", "task_id", "reviewer_id", "scheduled_on", "status"),
        search=("title", "place_label", "status"), extra=("title", "place_label", "version"),
    ),
    "cohort-notes": Table(
        "Cohort notes", "Review operations", workspace_records.CohortNote,
        ("id", "enterprise_id", "cohort_id", "author_id", "kind", "created_at"),
        search=("kind",),
    ),
    "evidence-register": Table(
        "Evidence register", "Financial records", workspace_records.EvidenceFile,
        ("id", "enterprise_id", "relation", "record_id", "name", "size", "created_at"),
        search=("name", "relation"), extra=("media", "sha256", "uploaded_by"),
    ),
    "financing-shortlist": Table(
        "Financing shortlist", "Financial records", financing.FinancingOption,
        ("id", "enterprise_id", "scheme", "amount", "stage", "updated_at"), search=("scheme", "stage"),
    ),
    "economic-refresh": Table(
        "Public data refreshes", "Governance", newsroom.RefreshRun,
        ("id", "actor_id", "status", "started_at", "finished_at"), search=("status",),
    ),
    "audit": Table(
        "Audit events", "Governance", Audit,
        ("id", "enterprise_id", "actor_id", "action", "object_type", "object_id", "created_at"),
        search=("action", "object_type", "object_id"),
    ),
    "admin-changes": Table(
        "Administrative changes", "Governance", AdminChange,
        ("id", "actor_id", "catalog", "record_id", "action", "fields", "created_at"),
        search=("catalog", "action", "record_id"), extra=("reason",),
    ),
}


# --- Researcher view (read-only, privacy-preserving) -------------------------------------------
# Researchers inspect data for analysis, not individuals. DEFAULT DENY: a table that is not
# listed here does not exist for a researcher (absent from the catalogue, 404 on access), so a
# newly added table never leaks by accident. "rows" tables return rows with the personal and
# free-text columns replaced by MASK; "aggregate" tables return only counts per group.
MASK = "[masked]"
# Personal data, wherever it appears.
PII_COLUMNS = frozenset({"email", "phone", "latitude", "longitude", "counterparty", "address", "pin",
                         "registration", "udyam"})
RESEARCH_ROW_CAP = 200          # rows a researcher can page through per table
RESEARCH_PAGE_LIMIT = 25
RESEARCH = {
    # slug: ("rows", extra masked columns) | ("aggregate", group-by columns)
    "users": ("aggregate", ("role", "active")),
    "locations": ("aggregate", ("purpose", "provenance")),
    "enterprises": ("rows", ("name", "description")),
    "accounts": ("rows", ("name", "institution")),
    "transactions": ("rows", ("description",)),
    "invoice-register": ("rows", ("reference", "description")),
    "supplier-payables": ("rows", ("reference", "description")),
    "external-debts": ("rows", ("name",)),
    "assets": ("rows", ("name",)),
    "loans": ("rows", ("name",)),
    "repayments": ("rows", ("reference",)),
    "imports": ("rows", ()),
    "applications": ("rows", ("title", "purpose", "justification", "repayment_source")),
    "workflows": ("rows", ()),
    "review-tasks": ("rows", ("description", "evidence_note")),
    "review-events": ("rows", ("detail",)),
    "peer-reviews": ("rows", ("body", "response")),
    "assessments": ("rows", ()),
    "simulations": ("rows", ("name",)),
    "cohorts": ("rows", ("name",)),
    "optimisations": ("rows", ()),
    "plans": ("rows", ("title",)),
    "recourse-plans": ("rows", ("name",)),
    "passports": ("rows", ("payload",)),
    "policies": ("rows", ()),
    "consents": ("rows", ()),
    "grievances": ("rows", ("subject", "detail", "resolution")),
    "compliance-findings": ("rows", ("note",)),
    "field-visits": ("rows", ("title", "place_label")),
    "evidence-register": ("rows", ("name",)),
    "financing-shortlist": ("rows", ()),
    "audit": ("rows", ()),
    # deliberately absent: cohort-notes, review-templates, economic-refresh, admin-changes
}


def research_policy(slug):
    """(mode, columns) for a researcher, or 404 when the table is not opened to researchers."""
    policy = RESEARCH.get(slug)
    if policy is None or slug not in TABLES:
        raise HTTPException(404, "Table not available")
    return policy


def research_masked(slug) -> frozenset:
    mode, extra = research_policy(slug)
    return PII_COLUMNS | frozenset(extra if mode == "rows" else ())


def research_columns(slug):
    mode, cols = research_policy(slug)
    return (*cols, "count") if mode == "aggregate" else TABLES[slug].columns


def mask_values(slug, values: dict) -> dict:
    masked = research_masked(slug)
    return {k: (MASK if k in masked and v not in (None, "") else v) for k, v in values.items()}


def administrator(user: User = Depends(current_user)):
    if user.role != "admin":
        raise HTTPException(403, "Administrator access required")
    return user


def data_viewer(connection: HTTPConnection, db: Session = Depends(get_db)) -> User | None:
    """Allow admins full access and researchers read-only inspection without edits."""
    account = desktop_account(db, connection)
    if account.role == "researcher":
        return None
    user = workspace_account(db, account)
    if user.role != "admin":
        raise HTTPException(403, "Administrator access required")
    return user


def table_for(slug):
    table = TABLES.get(slug)
    if table is None:
        raise HTTPException(404, "Table not available")
    return table


def key_column(table):
    return getattr(table.model, table.key)


def lookup(db, table, row_id):
    try:
        if table.uuid_key:
            from uuid import UUID
            key = str(UUID(row_id))
        else:
            key = int(row_id)
    except ValueError as exc:
        raise HTTPException(404, "Record not found") from exc
    row = db.get(table.model, key)
    if row is None:
        raise HTTPException(404, "Record not found")
    return row


def serialize(value):
    return jsonable_encoder(value, custom_encoder={Decimal: str})


def detail_values(table, row):
    return {name: getattr(row, name) for name in (*table.columns, *table.extra)}


def revision(values):
    return sha256(json.dumps(serialize(values), sort_keys=True).encode()).hexdigest()


def account_references(db, account):
    tx = registry.Transaction
    return db.scalar(select(func.count()).select_from(tx).where(
        tx.enterprise_id == account.enterprise_id,
        or_(tx.account_id == account.id, tx.destination_account_id == account.id),
    ))


def permitted_actions(db, row, table, user):
    actions = {}
    if table.editable:
        actions["update"] = "Update the editable descriptive fields. Related records retain their links."
    if isinstance(row, User) and row.role != "admin" and row.id != user.id:
        actions["archive" if row.active else "restore"] = (
            "Disable this login and end its current sessions. Owned records and review history remain."
            if row.active else "Allow this account to sign in again."
        )
    if isinstance(row, registry.Account):
        actions["archive" if row.active else "restore"] = (
            "Make this account unavailable for new transactions. Its recorded balances and history remain."
            if row.active else "Make this account available for new transactions again."
        )
        if not row.active and row.opening_balance == 0 and not account_references(db, row):
            actions["delete"] = "Permanently remove this unused, empty, archived account."
    return actions


def detail(db, table, row, user):
    values = detail_values(table, row)
    actions = permitted_actions(db, row, table, user) if user is not None else {}
    return {"record": serialize(values), "revision": revision(values),
            "actions": actions}


@router.get("/tables")
def catalogue(db: Session = Depends(get_db), user: User | None = Depends(data_viewer)):
    if user is None:                       # researcher: only opened tables, with the masking stated
        out = []
        for slug, (mode, cols) in RESEARCH.items():
            if slug not in TABLES:
                continue
            table, masked = TABLES[slug], research_masked(slug)
            out.append({"id": slug, "title": table.title, "group": table.group,
                        "key": cols[0] if mode == "aggregate" else table.key,
                        "columns": research_columns(slug), "mode": mode,
                        "masked": sorted(c for c in (*table.columns, *table.extra) if c in masked),
                        "searchable": mode == "rows" and any(c not in masked for c in table.search),
                        "editable": (), "row_cap": RESEARCH_ROW_CAP,
                        "count": int(db.scalar(select(func.count()).select_from(table.model)) or 0)})
        return out
    return [
        {"id": slug, "title": table.title, "group": table.group, "key": table.key,
         "columns": table.columns, "searchable": bool(table.search), "editable": table.editable,
         "count": int(db.scalar(select(func.count()).select_from(table.model)) or 0)}
        for slug, table in TABLES.items()
    ]


def _research_records(db, slug, q, page, limit, sort, order):
    table = table_for(slug)
    mode, cols = research_policy(slug)
    if mode == "aggregate":
        group = [getattr(table.model, c) for c in cols]
        rows = db.execute(select(*group, func.count().label("count")).group_by(*group)
                          .order_by(func.count().desc()))
        out = [serialize(dict(r)) for r in rows.mappings()]
        return {"rows": out, "total": len(out), "page": 1, "limit": len(out), "mode": "aggregate"}
    masked = research_masked(slug)
    if sort is not None and (sort not in table.columns or sort in masked):
        raise HTTPException(422, "Unknown sort column")
    limit = min(limit, RESEARCH_PAGE_LIMIT)
    offset = (page - 1) * limit
    sort_column = getattr(table.model, sort or table.key)
    id_column = key_column(table)
    query = select(*(getattr(table.model, name) for name in table.columns))
    count = select(func.count()).select_from(table.model)
    term = q.strip()
    if term:                                    # never search inside masked columns
        clauses = [getattr(table.model, n).icontains(term, autoescape=True) for n in table.search if n not in masked]
        clauses.append(cast(id_column, String) == term)
        query, count = query.where(or_(*clauses)), count.where(or_(*clauses))
    if offset >= RESEARCH_ROW_CAP:
        rows = []
    else:
        ordering = sort_column.asc() if order == "asc" else sort_column.desc()
        result = db.execute(query.order_by(ordering, id_column.desc()).offset(offset)
                            .limit(min(limit, RESEARCH_ROW_CAP - offset)))
        rows = [mask_values(slug, serialize(dict(r))) for r in result.mappings()]
    return {"rows": rows, "total": min(int(db.scalar(count) or 0), RESEARCH_ROW_CAP), "page": page,
            "limit": limit, "mode": "rows", "masked": sorted(c for c in table.columns if c in masked)}


@router.get("/tables/{slug}")
def records(
    slug: str,
    q: str = Query("", max_length=120),
    page: int = Query(1, ge=1, le=100_000),
    limit: int = Query(25, ge=1, le=100),
    sort: str | None = None,
    order: Literal["asc", "desc"] = "desc",
    _user: User | None = Depends(data_viewer),
    db: Session = Depends(get_db),
):
    if _user is None:                      # researcher
        return _research_records(db, slug, q, page, limit, sort, order)
    table = table_for(slug)
    if sort is not None and sort not in table.columns:
        raise HTTPException(422, "Unknown sort column")
    sort_column = getattr(table.model, sort or table.key)
    id_column = key_column(table)
    query = select(*(getattr(table.model, name) for name in table.columns))
    count = select(func.count()).select_from(table.model)
    term = q.strip()
    if term:
        clauses = [getattr(table.model, name).icontains(term, autoescape=True) for name in table.search]
        # Permit exact ID lookup even on tables without a descriptive search field.
        clauses.append(cast(id_column, String) == term)
        predicate = or_(*clauses)
        query = query.where(predicate)
        count = count.where(predicate)
    ordering = sort_column.asc() if order == "asc" else sort_column.desc()
    rows = db.execute(query.order_by(ordering, id_column.desc()).offset((page - 1) * limit).limit(limit))
    return {"rows": [serialize(dict(row)) for row in rows.mappings()], "total": db.scalar(count),
            "page": page, "limit": limit}


@router.get("/tables/{slug}/{row_id}")
def record(slug: str, row_id: str, user: User | None = Depends(data_viewer), db: Session = Depends(get_db)):
    table = table_for(slug)
    if user is None:                       # researcher: masked rows only, no per-row view of aggregates
        if research_policy(slug)[0] != "rows":
            raise HTTPException(404, "Table not available")
        values = mask_values(slug, serialize(detail_values(table, lookup(db, table, row_id))))
        return {"record": values, "revision": None, "actions": {}}
    return detail(db, table, lookup(db, table, row_id), user)


class Action(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    action: Literal["update", "archive", "restore", "delete"]
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    reason: str = Field(min_length=8, max_length=500)
    changes: dict[str, str] = Field(default_factory=dict, max_length=10)


def validated_changes(payload, table, row):
    if payload.action in {"archive", "restore"}:
        return {"active": payload.action == "restore"}
    if payload.action == "delete":
        return {}
    if not payload.changes or table.schema is None or set(payload.changes) - set(table.editable):
        raise HTTPException(422, "Select at least one allowed field to edit")
    values = {name: getattr(row, name) for name in table.schema.model_fields}
    value = registry._input(table.schema, {**values, **payload.changes})
    return {name: getattr(value, name) for name in payload.changes}


def current_row_predicate(table, row):
    conditions = [key_column(table) == getattr(row, table.key)]
    if hasattr(row, "version"):
        conditions.append(table.model.version == row.version)
    else:
        # Some pre-existing tables have no revision column.
        for name in (*table.editable, "active", "updated_at"):
            if hasattr(row, name):
                conditions.append(getattr(table.model, name) == getattr(row, name))
    return conditions


@router.post("/tables/{slug}/{row_id}/actions")
def change_record(
    slug: str, row_id: str, payload: Action, user: User = Depends(administrator),
    db: Session = Depends(get_db),
):
    table = table_for(slug)
    row = lookup(db, table, row_id)
    if revision(detail_values(table, row)) != payload.revision:
        raise HTTPException(409, "This record changed. Reload it before continuing.")
    if payload.action not in permitted_actions(db, row, table, user):
        raise HTTPException(409, "This action is unavailable for the selected record.")
    if payload.action != "update" and payload.changes:
        raise HTTPException(422, "Only an update can specify changed fields")
    changes = validated_changes(payload, table, row)
    fields = ", ".join(changes)
    predicates = current_row_predicate(table, row)
    if isinstance(row, Enterprise):
        changes["updated_at"] = int(time.time())
    elif hasattr(row, "version"):
        changes["version"] = row.version + 1
    record_key = getattr(row, table.key)
    enterprise_id = row.id if isinstance(row, Enterprise) else getattr(row, "enterprise_id", None)
    statement = (delete(table.model).where(*predicates) if payload.action == "delete"
                 else update(table.model).where(*predicates).values(**changes))
    try:
        if db.execute(statement.execution_options(synchronize_session=False)).rowcount != 1:
            db.rollback()
            raise HTTPException(409, "This record changed. Reload it before continuing.")
        if isinstance(row, User) and payload.action == "archive":
            db.execute(delete(SessionToken).where(SessionToken.user_id == row.id))
        audit(db, user, f"admin_{payload.action}", table.model.__tablename__, record_key, enterprise_id)
        db.add(AdminChange(actor_id=user.id, catalog=slug, record_id=str(record_key),
                           action=payload.action, reason=payload.reason, fields=fields))
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "A related record prevents this change.") from exc
    if payload.action == "delete":
        return {"deleted": True}
    db.refresh(row)
    return detail(db, table, row, user)

