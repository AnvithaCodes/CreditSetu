"""Append-only compliance findings linked to persisted review tasks and source clauses."""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import ForeignKey, String, Text, select
from sqlalchemy.orm import Mapped, mapped_column

from .core import Base, audit, can_access, current_user, get_db
from .intelligence import clause_detail
from .regulatory_corpus import resolve_clause
from .workflow import LoanApplication, Task, Workflow

router = APIRouter()


class Finding(Base):
    __tablename__ = "platform_compliance_findings"
    id: Mapped[int] = mapped_column(primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("workflow_tasks.id"), index=True)
    actor_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"))
    clause_id: Mapped[str] = mapped_column(String(100))
    source_sha256: Mapped[str] = mapped_column(String(64))
    source_url: Mapped[str] = mapped_column(String(800))
    source_label: Mapped[str] = mapped_column(String(350))
    note: Mapped[str] = mapped_column(Text)


class FindingInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    clause_id: str = Field(min_length=5, max_length=100)
    note: str = Field(min_length=10, max_length=1500)


def scoped_task(db, user, task_id):
    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(404, "Review task not found")
    workflow = db.get(Workflow, task.workflow_id)
    application = db.get(LoanApplication, workflow.application_id)
    can_access(db, user, application.enterprise_id)
    if user.role not in {"officer", "supervisor", "compliance", "admin"}:
        raise HTTPException(404, "Review task not found")
    return application.enterprise_id


def view(record):
    return {key: getattr(record, key) for key in (
        "id", "task_id", "actor_id", "clause_id", "source_sha256", "source_url", "source_label", "note")}


@router.get("/workflow-tasks/{task_id}/findings")
def findings(task_id: int, db=Depends(get_db), user=Depends(current_user)):
    scoped_task(db, user, task_id)
    return [view(row) for row in db.scalars(select(Finding).where(Finding.task_id == task_id).order_by(Finding.id))]


@router.post("/workflow-tasks/{task_id}/findings", status_code=201)
def record_finding(task_id: int, payload: FindingInput, db=Depends(get_db), user=Depends(current_user)):
    enterprise_id = scoped_task(db, user, task_id)
    if user.role not in {"compliance", "admin", "supervisor"}:
        raise HTTPException(403, "A compliance officer or supervisor records findings")
    clause = resolve_clause(payload.clause_id) or clause_detail(payload.clause_id)
    record = Finding(task_id=task_id, actor_id=user.id, clause_id=clause["id"],
                     source_sha256=clause["sha256"], source_url=clause["url"],
                     source_label=clause["label"], note=payload.note)
    db.add(record)
    db.flush()
    audit(db, user, "recorded", "compliance_finding", record.id, enterprise_id)
    db.commit()
    return view(record)
