"""Persisted review DAG and collaboration API.

Workflow revisions fence concurrent mutations. WebSocket subscribers read committed
snapshots from the database, so independent workers need no in-memory room broker.
"""
from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Literal, Union
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, model_validator
from sqlalchemy import (
    JSON, CheckConstraint, DateTime, Float, ForeignKey, ForeignKeyConstraint,
    Integer, Numeric, String, Text, UniqueConstraint, select, update,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, Session, mapped_column
from starlette.concurrency import run_in_threadpool

from src import security

from src.api.service import ScoringService, get_service as desktop_get_service
from src.db.session import get_db as desktop_get_db

from . import loan_request
from .core import (
    Base, EnterpriseMember, SessionLocal, User, assign_review_team, audit, authenticate_connection, can_access, check_origin,
    current_user, get_db,
)

router = APIRouter(tags=["review workflows"])
websocket_router = APIRouter(tags=["review workflow updates"])
STAFF = {"officer", "supervisor", "compliance", "admin"}
SUPERVISORS = {"supervisor", "admin"}
ROLE_NAMES = {"officer": "Loan officer", "supervisor": "Supervisor", "compliance": "Compliance officer",
              "admin": "Administrator", "applicant": "Applicant"}
TERMINAL = {"completed", "skipped", "cancelled"}
MAX_TASKS = 80
MAX_EDGES = 200
POLL_SECONDS = 0.75

TaskStatus = Literal["pending", "in_progress", "awaiting_evidence", "awaiting_review",
                     "completed", "skipped", "cancelled"]
TaskType = Literal["intake", "financial", "document", "assessment", "affordability",
                   "evidence", "peer_review", "compliance", "supervisor", "decision",
                   "notification", "servicing", "custom"]
Priority = Literal["low", "normal", "high", "urgent"]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Body = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]


def now() -> datetime:
    return datetime.now(UTC)


class LoanApplication(Base):
    __tablename__ = "loan_applications"
    __table_args__ = (
        CheckConstraint("requested_amount >= 0", name="ck_application_amount"),
        CheckConstraint("tenure_months >= 1", name="ck_application_tenure"),
        UniqueConstraint("created_by", "submission_key", name="uq_application_submission"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    enterprise_id: Mapped[int] = mapped_column(ForeignKey("enterprises.id"), index=True)
    created_by: Mapped[int] = mapped_column(ForeignKey("platform_users.id"))
    title: Mapped[str] = mapped_column(String(120))
    requested_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    tenure_months: Mapped[int] = mapped_column(Integer)
    purpose: Mapped[str] = mapped_column(String(120))
    assessment_id: Mapped[int | None] = mapped_column(ForeignKey("platform_assessments.id"), index=True)
    financing_category: Mapped[str] = mapped_column(String(30))
    justification: Mapped[str] = mapped_column(Text)
    repayment_source: Mapped[str] = mapped_column(String(120))
    submission_key: Mapped[str | None] = mapped_column(String(36))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class FundAllocation(Base):
    __tablename__ = "application_fund_allocations"
    __table_args__ = (CheckConstraint("amount > 0", name="ck_fund_allocation_positive"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    application_id: Mapped[int] = mapped_column(ForeignKey("loan_applications.id"), index=True)
    purpose: Mapped[str] = mapped_column(String(120))
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))


class WorkflowTemplate(Base):
    __tablename__ = "workflow_templates"
    __table_args__ = (UniqueConstraint("enterprise_id", "name", "version", name="uq_template_revision"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    enterprise_id: Mapped[int] = mapped_column(ForeignKey("enterprises.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    version: Mapped[int]
    created_by: Mapped[int] = mapped_column(ForeignKey("platform_users.id"))
    graph: Mapped[dict] = mapped_column(JSON)
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Workflow(Base):
    __tablename__ = "workflow_instances"
    __table_args__ = (CheckConstraint("version > 0", name="ck_workflow_version"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    application_id: Mapped[int] = mapped_column(ForeignKey("loan_applications.id"), unique=True)
    template_id: Mapped[int | None] = mapped_column(ForeignKey("workflow_templates.id"))
    version: Mapped[int] = mapped_column(default=1)
    status: Mapped[str] = mapped_column(String(20), default="submitted")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Task(Base):
    __tablename__ = "workflow_tasks"
    __table_args__ = (
        UniqueConstraint("workflow_id", "id", name="uq_task_in_workflow"),
        CheckConstraint("estimated_duration > 0", name="ck_task_duration"),
        CheckConstraint(
            "status in ('pending','in_progress','awaiting_evidence','awaiting_review',"
            "'completed','skipped','cancelled')", name="ck_workflow_task_status",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    workflow_id: Mapped[int] = mapped_column(ForeignKey("workflow_instances.id"), index=True)
    title: Mapped[str] = mapped_column(String(120))
    task_type: Mapped[str] = mapped_column(String(30))
    description: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(30), default="pending")
    priority: Mapped[str] = mapped_column(String(15), default="normal")
    assigned_officer_id: Mapped[int | None] = mapped_column(ForeignKey("platform_users.id"), index=True)
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    estimated_duration: Mapped[int] = mapped_column(default=1)
    mandatory: Mapped[bool] = mapped_column(default=True)
    evidence_required: Mapped[bool] = mapped_column(default=False)
    evidence_note: Mapped[str] = mapped_column(Text, default="")
    version: Mapped[int] = mapped_column(default=1)


class Edge(Base):
    __tablename__ = "workflow_dependencies"
    __table_args__ = (
        UniqueConstraint("workflow_id", "source", "target", name="uq_workflow_edge"),
        ForeignKeyConstraint(
            ["workflow_id", "source"], ["workflow_tasks.workflow_id", "workflow_tasks.id"],
            name="fk_workflow_edge_source",
        ),
        ForeignKeyConstraint(
            ["workflow_id", "target"], ["workflow_tasks.workflow_id", "workflow_tasks.id"],
            name="fk_workflow_edge_target",
        ),
        CheckConstraint("source != target", name="ck_workflow_no_self_dependency"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    workflow_id: Mapped[int] = mapped_column(ForeignKey("workflow_instances.id"), index=True)
    source: Mapped[int]
    target: Mapped[int]
    # A threshold activates this dependency for applications at/above the given amount.
    minimum_amount: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    created_by: Mapped[int] = mapped_column(ForeignKey("platform_users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Layout(Base):
    __tablename__ = "workflow_task_layouts"
    task_id: Mapped[int] = mapped_column(ForeignKey("workflow_tasks.id"), primary_key=True)
    x: Mapped[float] = mapped_column(Float)
    y: Mapped[float] = mapped_column(Float)


class WorkflowEvent(Base):
    __tablename__ = "workflow_execution_events"
    __table_args__ = (UniqueConstraint("workflow_id", "version", name="uq_workflow_event_version"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    workflow_id: Mapped[int] = mapped_column(ForeignKey("workflow_instances.id"), index=True)
    version: Mapped[int]
    actor_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"))
    operation: Mapped[str] = mapped_column(String(30))
    detail: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Message(Base):
    __tablename__ = "workflow_collaboration_messages"
    id: Mapped[int] = mapped_column(primary_key=True)
    workflow_id: Mapped[int] = mapped_column(ForeignKey("workflow_instances.id"), index=True)
    task_id: Mapped[int | None] = mapped_column(ForeignKey("workflow_tasks.id"))
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("workflow_collaboration_messages.id"))
    author_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"))
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class PeerReview(Base):
    __tablename__ = "workflow_peer_reviews"
    id: Mapped[int] = mapped_column(primary_key=True)
    workflow_id: Mapped[int] = mapped_column(ForeignKey("workflow_instances.id"), index=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("workflow_tasks.id"))
    reviewer_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"), index=True)
    requested_by: Mapped[int] = mapped_column(ForeignKey("platform_users.id"))
    body: Mapped[str] = mapped_column(Text)
    response: Mapped[str | None] = mapped_column(Text)
    recommendation: Mapped[str | None] = mapped_column(String(25))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AllocationInput(Payload):
    purpose: Title
    amount: Decimal = Field(gt=0, max_digits=14, decimal_places=2)


class ScoringConsent(Payload):
    # Strict, as in the applicant's own consent (src/api/schemas.py): "yes" or 1 is not consent.
    decision: StrictBool               # use my data for this credit decision
    human_review: StrictBool = True    # let a person review the model's reasons
    research: StrictBool = False       # anonymised use to improve the model (optional)


class ApplicationInput(Payload):
    enterprise_id: int = Field(gt=0)
    title: Title
    requested_amount: Decimal = Field(default=Decimal(0), ge=0, max_digits=14, decimal_places=2)
    tenure_months: int = Field(default=12, ge=1, le=360)
    purpose: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    financing_category: Literal["working_capital", "equipment", "enterprise", "other"] = "other"
    justification: Description = ""
    repayment_source: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    allocations: list[AllocationInput] = Field(default_factory=list, max_length=20)
    template_id: int | None = None
    assessment_id: int | None = None
    submission_key: UUID | None = None
    # An applicant's explicit consent, given on the form: with it the request is scored by the
    # served model and reaches the officer queue (see loan_request.py). Staff never send it.
    consent: ScoringConsent | None = None

    @model_validator(mode="after")
    def ensure_allocations(self):
        if sum((a.amount for a in self.allocations), Decimal(0)) > self.requested_amount:
            raise ValueError("Fund allocations exceed requested amount")
        return self


class TaskInput(Payload):
    title: Title
    task_type: TaskType = "custom"
    description: Description = ""
    estimated_duration: int = Field(default=1, ge=1, le=1000)
    priority: Priority = "normal"
    assigned_officer_id: int | None = None
    evidence_required: bool = False
    mandatory: bool = True
    due_at: datetime | None = None


class TaskChanges(Payload):
    title: Title | None = None
    task_type: TaskType | None = None
    description: Description | None = None
    estimated_duration: int | None = Field(default=None, ge=1, le=1000)
    priority: Priority | None = None
    assigned_officer_id: int | None = None
    evidence_required: bool | None = None
    mandatory: bool | None = None
    due_at: datetime | None = None
    evidence_note: Description | None = None
    status: TaskStatus | None = None


class Mutation(Payload):
    version: int = Field(gt=0)


class CreateTask(Mutation):
    op: Literal["create_task"]
    task: TaskInput


class EditTask(Mutation):
    op: Literal["update_task"]
    task_id: int
    task: TaskChanges


class AddEdge(Mutation):
    op: Literal["add_edge"]
    source: int
    target: int
    minimum_amount: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=2)


class RemoveEdge(Mutation):
    op: Literal["remove_edge"]
    edge_id: int


class InsertTask(Mutation):
    op: Literal["insert_task"]
    edge_id: int
    task: TaskInput


class MoveTask(Mutation):
    op: Literal["layout"]
    task_id: int
    x: float = Field(ge=-10000, le=10000, allow_inf_nan=False)
    y: float = Field(ge=-10000, le=10000, allow_inf_nan=False)


class Comment(Mutation):
    op: Literal["comment"]
    task_id: int | None = None
    parent_id: int | None = None
    body: Body


class RequestReview(Mutation):
    op: Literal["request_review"]
    task_id: int
    reviewer_id: int
    body: Body


class RespondReview(Mutation):
    op: Literal["submit_review"]
    review_id: int
    body: Body
    recommendation: Literal["proceed", "request_evidence", "escalate"]


Action = Annotated[
    Union[CreateTask, EditTask, AddEdge, RemoveEdge, InsertTask, MoveTask, Comment, RequestReview,
          RespondReview], Field(discriminator="op"),
]


class SaveTemplate(Payload):
    workflow_id: int
    name: Title


# Stable built-in first template; published custom versions are copied on creation.
DEFAULT_TASKS = (
    ("intake", "Application received", 1),
    ("financial", "Financial validation", 2),
    ("document", "Document verification", 2),
    ("assessment", "Credit assessment", 3),
    ("compliance", "Compliance review", 2),
    ("decision", "Human review complete", 1),
)
DEFAULT_EDGES = ((0, 1), (0, 2), (1, 3), (2, 4), (3, 5), (4, 5))


def require_staff(user: User) -> None:
    if user.role not in STAFF:
        raise HTTPException(403, "Review workspace access requires a staff role")


def start_consistent_read(db: Session):
    # SQLite's legacy sqlite3 transaction mode does not start a transaction on SELECT.
    # Read all tables from the same snapshot even when a separate worker commits an edit.
    if db.bind.dialect.name == "sqlite":
        connection = db.connection()
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")


def find_workflow(db: Session, user: User, workflow_id: int, *, consistent: bool = False
                  ) -> tuple[Workflow, LoanApplication]:
    if consistent:
        start_consistent_read(db)
    query = (

        select(Workflow, LoanApplication).join(LoanApplication, Workflow.application_id == LoanApplication.id)
        .where(Workflow.id == workflow_id)
    )
    if consistent and db.bind.dialect.name == "postgresql":
        query = query.with_for_update(read=True, of=Workflow)
    row = db.execute(query).first()
    if row is None:
        raise HTTPException(404, "Workflow not found")
    workflow, app = row
    can_access(db, user, app.enterprise_id)
    return workflow, app


def staff_people(db: Session, enterprise_id: int) -> list[User]:
    members = select(EnterpriseMember.user_id).where(EnterpriseMember.enterprise_id == enterprise_id)
    return list(db.scalars(select(User).where(
        User.active.is_(True), User.role.in_(STAFF), (User.id.in_(members) | (User.role == "admin"))
    ).order_by(User.display_name, User.id)))


def check_assignee(db: Session, app: LoanApplication, assignee: int | None) -> None:
    if assignee is not None and not any(u.id == assignee for u in staff_people(db, app.enterprise_id)):
        raise HTTPException(422, "Assignee must be an authorised member of the enterprise review team")


def task_rows(db: Session, workflow_id: int) -> list[Task]:
    return list(db.scalars(select(Task).where(Task.workflow_id == workflow_id).order_by(Task.id)))


def edge_rows(db: Session, workflow_id: int) -> list[Edge]:
    return list(db.scalars(select(Edge).where(Edge.workflow_id == workflow_id).order_by(Edge.id)))


def graph_analysis(durations: dict[int, int], connections: list[tuple[int, int]]) -> dict:
    """Return stable topological order, longest duration path and node depths."""
    incoming: dict[int, list[int]] = {node: [] for node in durations}
    outgoing: dict[int, list[int]] = {node: [] for node in durations}
    for source, target in connections:
        if source not in durations or target not in durations:
            raise ValueError("Dependency joins a task outside this workflow")
        incoming[target].append(source)
        outgoing[source].append(target)
    remaining = {node: len(parents) for node, parents in incoming.items()}
    queue = sorted(node for node, count in remaining.items() if count == 0)
    order: list[int] = []
    finish: dict[int, int] = {}
    depth: dict[int, int] = {}
    paths: dict[int, list[int]] = {}
    while queue:
        node = queue.pop(0)
        order.append(node)
        parents = incoming[node]
        best = max(parents, key=lambda p: (finish[p], -p)) if parents else None
        depth[node] = max((depth[p] + 1 for p in parents), default=0)
        finish[node] = durations[node] + (finish[best] if best is not None else 0)
        paths[node] = (paths[best] if best is not None else []) + [node]
        for next_node in outgoing[node]:
            remaining[next_node] -= 1
            if remaining[next_node] == 0:
                queue.append(next_node)
        queue.sort()
    if len(order) != len(durations):
        raise ValueError("Dependency would form a cycle")
    end = max(order, key=lambda t: (finish[t], -t)) if order else None
    return {
        "order": order, "incoming": incoming, "outgoing": outgoing, "depth": depth,
        "critical_path": paths[end] if end is not None else [],
        "estimated_duration": finish[end] if end is not None else 0,
        "orphans": [n for n in order if not incoming[n] and not outgoing[n]],
    }


def operational_graph(app: LoanApplication, tasks: list[Task], edges: list[Edge]) -> dict:
    explicit = [(e.source, e.target) for e in edges
                if e.minimum_amount is None or app.requested_amount >= e.minimum_amount]
    durations = {t.id: t.estimated_duration for t in tasks}
    graph = graph_analysis(durations, explicit)
    implied: list[tuple[int, int]] = []
    for decision in (t for t in tasks if t.task_type == "decision"):
        # A detached mandatory review still constrains the final signoff.
        ancestors = set()
        pending = list(graph["incoming"][decision.id])
        while pending:
            node = pending.pop()
            if node not in ancestors:
                ancestors.add(node)
                pending.extend(graph["incoming"][node])
        implied.extend((t.id, decision.id) for t in tasks
                       if t.id != decision.id and t.mandatory and t.id not in ancestors
                       and t.task_type not in {"notification", "servicing"})
    result = graph_analysis(durations, explicit + implied) if implied else graph
    result["implied"] = implied
    return result


def ready(task: Task, task_by_id: dict[int, Task], graph: dict) -> bool:
    def satisfied(t: Task) -> bool:
        return t.status == "completed" or (not t.mandatory and t.status in {"skipped", "cancelled"})

    if not all(satisfied(task_by_id[parent]) for parent in graph["incoming"][task.id]):
        return False
    if task.task_type == "decision":
        # A completed direct predecessor can still sit after a newly inserted review.
        return all(satisfied(t) for t in task_by_id.values()
                   if t.id != task.id and t.mandatory and t.task_type not in {"notification", "servicing"})
    return True


def iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return (value if value.tzinfo is not None else value.replace(tzinfo=UTC)).isoformat()


def summary(workflow: Workflow, app: LoanApplication) -> dict:
    return {
        "id": workflow.id, "enterprise_id": app.enterprise_id, "application_id": app.id,
        "title": app.title, "version": workflow.version, "status": workflow.status,
        "template_id": workflow.template_id, "assessment_id": app.assessment_id,
        "requested_amount": float(app.requested_amount),
        "tenure_months": app.tenure_months, "purpose": app.purpose,
        "financing_category": app.financing_category, "justification": app.justification,
        "repayment_source": app.repayment_source, "created_at": iso(workflow.created_at),
        "completed_at": iso(workflow.completed_at),
    }


def scored_case(db: Session, app: LoanApplication) -> str | None:
    """The officer-queue case that scored this application, when it was scored on submission."""
    if app.assessment_id is None:
        return None
    from .registry import Assessment
    assessment = db.get(Assessment, app.assessment_id)
    return (assessment.result or {}).get("case_id") if assessment else None


def graph_snapshot(db: Session, workflow: Workflow, app: LoanApplication, user: User) -> dict:
    data = summary(workflow, app)
    data["case_id"] = scored_case(db, app)
    data["allocations"] = [
        {"purpose": a.purpose, "amount": float(a.amount)} for a in db.scalars(
            select(FundAllocation).where(FundAllocation.application_id == app.id).order_by(FundAllocation.id)
        )
    ]
    if user.role not in STAFF:
        return {**data, "internal": False}
    tasks = task_rows(db, workflow.id)
    edges = edge_rows(db, workflow.id)
    task_by_id = {t.id: t for t in tasks}
    graph = operational_graph(app, tasks, edges)
    positions = {layout.task_id: layout for layout in db.scalars(
        select(Layout).join(Task, Layout.task_id == Task.id).where(Task.workflow_id == workflow.id)
    )}
    lanes: dict[int, int] = {}
    as_of = now()
    tasks_out = []
    for t in tasks:
        depth = graph["depth"][t.id]
        lane = lanes.get(depth, 0)
        lanes[depth] = lane + 1
        layout = positions.get(t.id)
        due_at = iso(t.due_at)
        overdue = t.status not in TERMINAL and due_at is not None and datetime.fromisoformat(due_at) < as_of
        tasks_out.append({
            "id": t.id, "title": t.title, "task_type": t.task_type, "description": t.description,
            "status": t.status, "ready": t.status == "pending" and ready(t, task_by_id, graph),
            "priority": t.priority, "assigned_officer_id": t.assigned_officer_id,
            "due_at": due_at, "overdue": overdue,
            "started_at": iso(t.started_at), "completed_at": iso(t.completed_at),
            "mandatory": t.mandatory, "evidence_required": t.evidence_required,
            "evidence_note": t.evidence_note, "estimated_duration": t.estimated_duration,
            "version": t.version, "x": layout.x if layout else 30 + depth * 255,
            "y": layout.y if layout else 30 + lane * 132,
        })
    messages = db.scalars(select(Message).where(Message.workflow_id == workflow.id)
                          .order_by(Message.id.desc()).limit(100)).all()
    events = db.scalars(select(WorkflowEvent).where(WorkflowEvent.workflow_id == workflow.id)
                        .order_by(WorkflowEvent.version.desc()).limit(40)).all()
    reviews = db.scalars(select(PeerReview).where(PeerReview.workflow_id == workflow.id)
                         .order_by(PeerReview.id.desc()).limit(100)).all()
    # Messages and events name the person, not an account number, so the Activity tab reads as
    # a conversation and a timeline ("Meera Nair, Officer"), whoever wrote it.
    people_ids = {m.author_id for m in messages} | {e.actor_id for e in events}
    names = {u.id: f"{u.display_name}, {ROLE_NAMES.get(u.role, u.role)}" for u in db.scalars(
        select(User).where(User.id.in_(people_ids)))} if people_ids else {}
    titles = {t.id: t.title for t in tasks}

    def event_task(detail):
        task_id = detail.get("task_id") if isinstance(detail, dict) else None
        return titles.get(task_id) if isinstance(task_id, int) else None

    return {
        **data, "internal": True, "tasks": tasks_out,
        "edges": [{"id": e.id, "source": e.source, "target": e.target,
                   "minimum_amount": float(e.minimum_amount) if e.minimum_amount is not None else None,
                   "active": e.minimum_amount is None or app.requested_amount >= e.minimum_amount} for e in edges],
        "critical_path": graph["critical_path"], "estimated_duration": graph["estimated_duration"],
        "topological_order": graph["order"], "orphan_task_ids": graph["orphans"],
        "implicit_dependencies": [{"source": source, "target": target}
                                  for source, target in graph["implied"]],
        "progress": sum(t.status == "completed" for t in tasks) / len(tasks) if tasks else 0,
        "people": [{"id": u.id, "display_name": u.display_name, "role": u.role}
                   for u in staff_people(db, app.enterprise_id)],
        "messages": [
            {"id": m.id, "task_id": m.task_id, "parent_id": m.parent_id, "author_id": m.author_id,
             "author_name": names.get(m.author_id), "task_title": titles.get(m.task_id),
             "body": m.body, "created_at": iso(m.created_at)} for m in reversed(messages)
        ],
        "events": [
            {"version": e.version, "actor_id": e.actor_id, "actor_name": names.get(e.actor_id),
             "task_title": event_task(e.detail), "op": e.operation, "detail": e.detail,
             "created_at": iso(e.created_at)} for e in events
        ],
        "peer_reviews": [
            {"id": r.id, "task_id": r.task_id, "reviewer_id": r.reviewer_id,
             "requested_by": r.requested_by, "body": r.body, "response": r.response,
             "recommendation": r.recommendation, "created_at": iso(r.created_at),
             "responded_at": iso(r.responded_at)} for r in reviews
        ],
    }
@router.get("/workflows")
def list_workflows(enterprise_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    can_access(db, user, enterprise_id)
    rows = db.execute(
        select(Workflow, LoanApplication).join(LoanApplication, Workflow.application_id == LoanApplication.id)
        .where(LoanApplication.enterprise_id == enterprise_id).order_by(Workflow.id.desc()).limit(200)
    )
    return [summary(workflow, app) for workflow, app in rows]


def default_template() -> dict:
    return {
        "nodes": [{"title": title, "task_type": kind, "estimated_duration": duration}
                  for kind, title, duration in DEFAULT_TASKS],
        "edges": [{"source": source, "target": target, "minimum_amount": None}
                  for source, target in DEFAULT_EDGES],
    }


def existing_submission(db: Session, user: User, data: ApplicationInput):
    if data.submission_key is None:
        return None
    row = db.execute(
        select(Workflow, LoanApplication).join(LoanApplication, Workflow.application_id == LoanApplication.id)
        .where(LoanApplication.created_by == user.id,
               LoanApplication.submission_key == str(data.submission_key))
    ).first()
    if row is None:
        return None
    workflow, app = row
    if app.enterprise_id != data.enterprise_id:
        raise HTTPException(409, "This submission key belongs to another enterprise")
    persisted = summary(workflow, app)
    if any(persisted[key] != expected for key, expected in {
        "title": data.title, "requested_amount": float(data.requested_amount),
        "tenure_months": data.tenure_months, "purpose": data.purpose,
        "financing_category": data.financing_category, "justification": data.justification,
        "repayment_source": data.repayment_source, "template_id": data.template_id,
        **({"assessment_id": data.assessment_id} if data.assessment_id is not None else {}),
    }.items()):
        raise HTTPException(409, "This submission key belongs to different application data")
    snapshot = graph_snapshot(db, workflow, app, user)
    if snapshot["allocations"] != [{"purpose": a.purpose, "amount": float(a.amount)} for a in data.allocations]:
        raise HTTPException(409, "This submission key belongs to different fund allocations")
    return snapshot


@router.get("/enterprises/{enterprise_id}/model-inputs")
def enterprise_model_inputs(enterprise_id: int, db: Session = Depends(get_db), user: User = Depends(current_user),
                            desktop_db: Session = Depends(desktop_get_db)):
    """Read-only: the model inputs this enterprise's records produce. Nobody edits them here;
    the owner changes the underlying records, an officer corrects a scored case in the Queue."""
    return loan_request.model_inputs(db, desktop_db, can_access(db, user, enterprise_id))


@router.post("/workflows", status_code=201)
def create_workflow(data: ApplicationInput, db: Session = Depends(get_db), user: User = Depends(current_user),
                    desktop_db: Session = Depends(desktop_get_db),
                    service: ScoringService = Depends(desktop_get_service)):
    enterprise = can_access(db, user, data.enterprise_id)
    retry = existing_submission(db, user, data)
    if retry is not None:
        return retry
    scoring = data.consent is not None
    if scoring:
        # Checked before anything is written, so a refused request leaves no half-made application.
        if user.role != "applicant":
            raise HTTPException(422, "Only the business owner gives consent to score their own request")
        if not data.consent.decision:
            raise HTTPException(422, "Consent to use your data for this credit decision is needed to score the request")
        loan_request.check_amount(data.requested_amount)
        loan_request.desktop_account(db, desktop_db, user)
    template = None
    if data.template_id is not None:
        template = db.get(WorkflowTemplate, data.template_id)
        if template is None or template.enterprise_id != data.enterprise_id:
            raise HTTPException(404, "Workflow template not found")
    if data.assessment_id is not None:
        from .registry import Assessment
        assessment = db.get(Assessment, data.assessment_id)
        if assessment is None or assessment.enterprise_id != data.enterprise_id:
            raise HTTPException(404, "Assessment not found")
    application = LoanApplication(
        **data.model_dump(exclude={"template_id", "allocations", "submission_key", "consent"}),
        submission_key=str(data.submission_key) if data.submission_key is not None else None,
        created_by=user.id,
    )
    try:
        db.add(application)
        db.flush()
        for item in data.allocations:
            db.add(FundAllocation(application_id=application.id, **item.model_dump()))
        workflow = Workflow(application_id=application.id, template_id=data.template_id)
        db.add(workflow)
        db.flush()
        graph = template.graph if template is not None else default_template()
        nodes = [Task(workflow_id=workflow.id, **node) for node in graph["nodes"]]
        db.add_all(nodes)
        db.flush()
        for edge in graph["edges"]:
            db.add(Edge(
                workflow_id=workflow.id, source=nodes[edge["source"]].id,
                target=nodes[edge["target"]].id, minimum_amount=Decimal(edge["minimum_amount"]) if edge["minimum_amount"] is not None else None,
                created_by=user.id,
            ))
        record_event(db, user, workflow, application, "submit", {})
        if user.role == "applicant":
            # Staff only see enterprises they belong to; a new application must reach the review team.
            assign_review_team(db, data.enterprise_id, user)
        db.flush()
        result = graph_snapshot(db, workflow, application, user)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        retry = existing_submission(db, user, data)
        if retry is not None:
            return retry
        raise HTTPException(409, "Application conflicts with existing records") from exc
    if not scoring:
        return result
    scored = loan_request.score_request(db, desktop_db, service, user, enterprise, application, data.consent)
    return {**graph_snapshot(db, workflow, application, user), "scoring": scored}


@router.get("/workflows/{workflow_id}")
def get_workflow(workflow_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    workflow, app = find_workflow(db, user, workflow_id, consistent=True)
    return graph_snapshot(db, workflow, app, user)


def record_event(db: Session, user: User, workflow: Workflow, app: LoanApplication, operation: str, detail: dict):
    db.add(WorkflowEvent(workflow_id=workflow.id, version=workflow.version, actor_id=user.id,
                         operation=operation, detail=detail))
    audit(db, user, f"workflow.{operation}", "workflow", workflow.id, app.enterprise_id)


def validated_graph(tasks: dict[int, Task], connections: list[tuple[int, int]]):
    try:
        graph = graph_analysis({i: task.estimated_duration for i, task in tasks.items()}, connections)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    reviews = [t for t in tasks.values() if t.task_type == "decision"]
    if len(reviews) != 1 or not reviews[0].mandatory:
        raise HTTPException(422, "A workflow must contain one mandatory human review completion task")
    for review in reviews:
        pending = list(graph["outgoing"][review.id])
        visited = set()
        while pending:
            node = pending.pop()
            if node in visited:
                continue
            visited.add(node)
            task = tasks[node]
            if task.mandatory and task.task_type not in {"notification", "servicing"}:
                raise HTTPException(422, "Mandatory review stages must precede human review completion")
            pending.extend(graph["outgoing"][node])
    return graph


def guard_task_owner(user: User, task: Task):
    if task.assigned_officer_id not in {None, user.id} and user.role not in SUPERVISORS:
        raise HTTPException(403, "Only the assigned officer or a supervisor may edit this task")


def edit_task(db: Session, user: User, app: LoanApplication, workflow: Workflow, task: Task,
              action: EditTask, tasks: dict[int, Task], edges: list[Edge]) -> dict:
    guard_task_owner(user, task)
    changes = action.task.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(422, "No task fields were supplied")
    if task.status in TERMINAL:
        raise HTTPException(409, "This task is closed. Create a new task for another review.")
    proposed_status = changes.pop("status", task.status)
    nullable = {"assigned_officer_id", "due_at"}
    if proposed_status is None or any(v is None and k not in nullable for k, v in changes.items()):
        raise HTTPException(422, "Only assignment and due date may be cleared")
    protected = {"task_type", "mandatory", "evidence_required"}
    if changes.keys() & protected and user.role not in SUPERVISORS:
        raise HTTPException(403, "A supervisor must edit task requirements")
    if any(t.task_type == "decision" and t.status == "completed" for t in tasks.values()):
        if changes.get("mandatory") is True and task.task_type not in {"notification", "servicing"}:
            raise HTTPException(409, "Open a new review to add mandatory stages after signoff")
    assignee = changes.get("assigned_officer_id", task.assigned_officer_id)
    if "assigned_officer_id" in changes and assignee != task.assigned_officer_id:
        if user.role not in SUPERVISORS and assignee not in {None, user.id}:
            raise HTTPException(403, "A supervisor must assign a different officer")
        check_assignee(db, app, assignee)
    due = changes.get("due_at")
    if due is not None and due.tzinfo is None:
        raise HTTPException(422, "Due date must include a time zone")
    for name, value in changes.items():
        setattr(task, name, value)
    validated_graph(tasks, [(e.source, e.target) for e in edges])
    if proposed_status == task.status:
        task.version += 1
        return {"task_id": task.id, "fields": sorted(changes), "assigned_officer_id": task.assigned_officer_id}
    if proposed_status in {"skipped", "cancelled"}:
        if task.mandatory or user.role not in SUPERVISORS:
            raise HTTPException(403, "A supervisor may skip or cancel an optional task only")
    elif proposed_status != "pending":
        if not ready(task, tasks, operational_graph(app, list(tasks.values()), edges)):
            raise HTTPException(409, "Complete all prerequisite tasks first")
        if task.started_at is None:
            task.started_at = now()
    if proposed_status == "completed":
        if task.task_type in {"decision", "supervisor"} and user.role not in SUPERVISORS:
            raise HTTPException(403, "A supervisor must complete this task")
        if task.task_type == "compliance" and user.role not in (SUPERVISORS | {"compliance"}):
            raise HTTPException(403, "A compliance officer or supervisor must complete the task")
        if task.evidence_required and not task.evidence_note:
            raise HTTPException(409, "Add an evidence reference before completing this task")
        reviews = db.scalars(select(PeerReview).where(
            PeerReview.workflow_id == workflow.id, PeerReview.task_id == task.id,
        )).all()
        if any(review.response is None for review in reviews) or (task.task_type == "peer_review" and not reviews):
            raise HTTPException(409, "Record the requested peer review first")
    previous = task.status
    task.status = proposed_status
    if proposed_status in TERMINAL:
        task.completed_at = now()
    task.version += 1
    return {"task_id": task.id, "from": previous, "to": proposed_status, "fields": sorted(changes),
            "assigned_officer_id": task.assigned_officer_id}


def perform_action(db: Session, user: User, workflow: Workflow, app: LoanApplication, action: Action) -> dict:
    tasks = {t.id: t for t in task_rows(db, workflow.id)}
    edges = {e.id: e for e in edge_rows(db, workflow.id)}
    pairs = [(e.source, e.target) for e in edges.values()]

    def task_at(task_id: int) -> Task:
        if task_id not in tasks:
            raise HTTPException(404, "Task not found in this workflow")
        return tasks[task_id]

    def edge_at(edge_id: int) -> Edge:
        if edge_id not in edges:
            raise HTTPException(404, "Dependency not found in this workflow")
        return edges[edge_id]

    def new_task(data: TaskInput) -> Task:
        if len(tasks) >= MAX_TASKS:
            raise HTTPException(422, "This workflow has reached its task limit")
        if (data.mandatory and data.task_type not in {"notification", "servicing"}
                and any(t.task_type == "decision" and t.status == "completed" for t in tasks.values())):
            raise HTTPException(409, "Open a new review to add mandatory stages after signoff")
        if data.task_type != "custom" and user.role not in SUPERVISORS:
            raise HTTPException(403, "Only supervisors may create specialised task types")
        if data.assigned_officer_id not in {None, user.id} and user.role not in SUPERVISORS:
            raise HTTPException(403, "A supervisor must assign a different officer")
        if data.due_at is not None and data.due_at.tzinfo is None:
            raise HTTPException(422, "Due date must include a time zone")
        check_assignee(db, app, data.assigned_officer_id)
        task = Task(workflow_id=workflow.id, **data.model_dump())
        db.add(task)
        db.flush()
        tasks[task.id] = task
        return task

    def editable_target(task: Task):
        if task.status != "pending" or task.started_at is not None:
            raise HTTPException(409, "Dependencies of a task that has started are locked")

    if isinstance(action, CreateTask):
        task = new_task(action.task)
        validated_graph(tasks, pairs)
        return {"task_id": task.id}
    if isinstance(action, EditTask):
        return edit_task(db, user, app, workflow, task_at(action.task_id), action, tasks, list(edges.values()))
    if isinstance(action, MoveTask):
        task_at(action.task_id)
        layout = db.get(Layout, action.task_id)
        if layout is None:
            db.add(Layout(task_id=action.task_id, x=action.x, y=action.y))
        else:
            layout.x, layout.y = action.x, action.y
        return {"task_id": action.task_id}
    if isinstance(action, AddEdge):
        if len(edges) >= MAX_EDGES:
            raise HTTPException(422, "This workflow has reached its dependency limit")
        task_at(action.source)
        editable_target(task_at(action.target))
        if (action.source, action.target) in pairs:
            raise HTTPException(409, "This dependency already exists")
        validated_graph(tasks, pairs + [(action.source, action.target)])
        dependency = Edge(workflow_id=workflow.id, source=action.source, target=action.target,
                          minimum_amount=action.minimum_amount, created_by=user.id)
        db.add(dependency)
        db.flush()
        return {"edge_id": dependency.id, "source": action.source, "target": action.target}
    if isinstance(action, RemoveEdge):
        edge = edge_at(action.edge_id)
        editable_target(task_at(edge.target))
        db.delete(edge)
        return {"edge_id": edge.id, "source": edge.source, "target": edge.target}
    if isinstance(action, InsertTask):
        if len(edges) >= MAX_EDGES:
            raise HTTPException(422, "This workflow has reached its dependency limit")
        edge = edge_at(action.edge_id)
        editable_target(task_at(edge.target))
        task = new_task(action.task)
        validated_graph(tasks, [p for p in pairs if p != (edge.source, edge.target)]
                        + [(edge.source, task.id), (task.id, edge.target)])
        db.delete(edge)
        for source, target in [(edge.source, task.id), (task.id, edge.target)]:
            db.add(Edge(workflow_id=workflow.id, source=source, target=target,
                        minimum_amount=edge.minimum_amount, created_by=user.id))
        return {"task_id": task.id, "replaced_edge": edge.id}
    if isinstance(action, Comment):
        if action.task_id is not None:
            task_at(action.task_id)
        if action.parent_id is not None:
            parent = db.get(Message, action.parent_id)
            if parent is None or parent.workflow_id != workflow.id or parent.task_id != action.task_id:
                raise HTTPException(404, "Parent discussion not found")
        message = Message(workflow_id=workflow.id, author_id=user.id, task_id=action.task_id,
                          parent_id=action.parent_id, body=action.body)
        db.add(message)
        db.flush()
        return {"message_id": message.id, "task_id": action.task_id}
    if isinstance(action, RequestReview):
        task = task_at(action.task_id)
        if task.status in TERMINAL:
            raise HTTPException(409, "Request review on an open task")
        check_assignee(db, app, action.reviewer_id)
        if action.reviewer_id in {user.id, task.assigned_officer_id}:
            raise HTTPException(422, "Select an independent reviewer")
        pending_review = db.scalar(select(PeerReview.id).where(
            PeerReview.task_id == task.id, PeerReview.reviewer_id == action.reviewer_id, PeerReview.response.is_(None),
        ).limit(1))
        if pending_review is not None:
            raise HTTPException(409, "This reviewer already has an open request")
        review = PeerReview(workflow_id=workflow.id, task_id=task.id, reviewer_id=action.reviewer_id,
                            requested_by=user.id, body=action.body)
        db.add(review)
        db.flush()
        return {"review_id": review.id, "task_id": task.id}
    review = db.get(PeerReview, action.review_id)
    if review is None or review.workflow_id != workflow.id:
        raise HTTPException(404, "Review request not found")
    if review.reviewer_id != user.id:
        raise HTTPException(403, "Only the requested reviewer may respond")
    if review.response is not None:
        raise HTTPException(409, "This review has already been submitted")
    review.response = action.body
    review.recommendation = action.recommendation
    review.responded_at = now()
    return {"review_id": review.id, "task_id": review.task_id}


@router.patch("/workflows/{workflow_id}")
def mutate_workflow(workflow_id: int, action: Action, db: Session = Depends(get_db),
                    user: User = Depends(current_user)):
    require_staff(user)
    workflow, app = find_workflow(db, user, workflow_id)
    if workflow.status == "review_complete" and action.op not in {"comment", "layout"}:
        raise HTTPException(409, "Review is closed. Open a new application for a new review.")
    try:
        # Lock one row and claim the revision before reading or editing child rows.
        claimed = db.execute(update(Workflow).where(
            Workflow.id == workflow_id, Workflow.version == action.version,
        ).values(version=Workflow.version + 1).execution_options(synchronize_session=False))
        if claimed.rowcount != 1:
            raise HTTPException(409, "Workflow changed. Reload the latest revision and retry.")
        db.refresh(workflow)
        detail = perform_action(db, user, workflow, app, action)
        db.flush()
        if action.op == "update_task":
            tasks = task_rows(db, workflow.id)
            final_reviews = [task for task in tasks if task.task_type == "decision"]
            if (
                final_reviews and any(task.status == "completed" for task in final_reviews)
                and all(task.status in TERMINAL for task in tasks)
            ):
                workflow.status = "review_complete"
                workflow.completed_at = now()
            else:
                workflow.status = "in_review"
        record_event(db, user, workflow, app, action.op, detail)
        db.flush()
        result = graph_snapshot(db, workflow, app, user)
        db.commit()
        return result
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Workflow edit conflicts with existing records") from exc


@router.get("/workflow-templates")
def templates(enterprise_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    can_access(db, user, enterprise_id)
    rows = db.scalars(select(WorkflowTemplate).where(WorkflowTemplate.enterprise_id == enterprise_id)
                      .order_by(WorkflowTemplate.name, WorkflowTemplate.version.desc()))
    return [{"id": t.id, "name": t.name, "version": t.version, "published_at": iso(t.published_at)} for t in rows]


@router.post("/workflow-templates", status_code=201)
def publish_template(data: SaveTemplate, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if user.role not in SUPERVISORS:
        raise HTTPException(403, "Only supervisors can publish workflow templates")
    workflow, app = find_workflow(db, user, data.workflow_id)
    # Lock the parent so the template reads a coherent task/dependency snapshot.
    if db.bind.dialect.name == "sqlite":
        connection = db.connection()
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
    else:
        db.execute(select(Workflow.id).where(Workflow.id == workflow.id).with_for_update())
    tasks = task_rows(db, workflow.id)
    edges = edge_rows(db, workflow.id)
    validated_graph({t.id: t for t in tasks}, [(e.source, e.target) for e in edges])
    indexes = {task.id: index for index, task in enumerate(tasks)}
    template_graph = {
        "nodes": [
            {"title": t.title, "task_type": t.task_type, "description": t.description, "priority": t.priority,
             "mandatory": t.mandatory, "evidence_required": t.evidence_required,
             "estimated_duration": t.estimated_duration} for t in tasks
        ],
        "edges": [{"source": indexes[e.source], "target": indexes[e.target],
                   "minimum_amount": str(e.minimum_amount) if e.minimum_amount is not None else None}
                  for e in edges],
    }
    last = db.scalar(select(WorkflowTemplate.version).where(
        WorkflowTemplate.enterprise_id == app.enterprise_id, WorkflowTemplate.name == data.name,
    ).order_by(WorkflowTemplate.version.desc()).limit(1))
    template = WorkflowTemplate(enterprise_id=app.enterprise_id, name=data.name,
                                version=(last or 0) + 1, created_by=user.id, graph=template_graph)
    try:
        db.add(template)
        db.flush()
        audit(db, user, "workflow_template.publish", "workflow_template", template.id, app.enterprise_id)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "A concurrent template publication won. Retry to create a new version.") from exc
    return {"id": template.id, "name": template.name, "version": template.version,
            "published_at": iso(template.published_at)}


def committed_snapshot(socket: WebSocket, workflow_id: int, version: int):
    with SessionLocal() as db:
        user = authenticate_connection(db, socket)
        require_staff(user)
        workflow, app = find_workflow(db, user, workflow_id, consistent=True)
        if workflow.version == version:
            return None
        return graph_snapshot(db, workflow, app, user)


@websocket_router.websocket("/workflows/{workflow_id}/live")
async def live_workflow(socket: WebSocket, workflow_id: int):
    try:
        check_origin(socket)
        snapshot = await run_in_threadpool(committed_snapshot, socket, workflow_id, 0)
    except HTTPException:
        await socket.close(code=1008)
        return
    # Token mode (the Android app) authenticates with the "bearer" subprotocol; echo it back.
    await socket.accept(subprotocol=security.WS_BEARER_PROTOCOL if security.websocket_bearer(socket) else None)
    version = 0
    try:
        while True:
            if snapshot is not None:
                await socket.send_json(snapshot)
                version = snapshot["version"]
            try:
                event = await asyncio.wait_for(socket.receive(), timeout=POLL_SECONDS)
                if event["type"] == "websocket.disconnect":
                    break
            except TimeoutError:
                pass
            snapshot = await run_in_threadpool(committed_snapshot, socket, workflow_id, version)
    except WebSocketDisconnect:
        return
    except HTTPException:
        await socket.close(code=1008)
