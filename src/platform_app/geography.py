"""Enterprise location records with explicit consent and ownership."""
from datetime import date
from typing import Literal
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import (
    CheckConstraint, Date, Float, ForeignKey, ForeignKeyConstraint, Integer, String, Text, case, func, select, update,
)
from sqlalchemy.orm import Mapped, Session, mapped_column
from .core import Base, STAFF_ROLES, User, accessible_enterprises, audit, can_access, current_user, get_db
from .intelligence import read
from .workflow import TERMINAL, LoanApplication, Task, Workflow, check_assignee, find_workflow, staff_people

router = APIRouter()


class Location(Base):
    __tablename__ = "platform_enterprise_locations"
    enterprise_id: Mapped[int] = mapped_column(ForeignKey("enterprises.id"), primary_key=True)
    latitude: Mapped[float] = mapped_column(Float)
    longitude: Mapped[float] = mapped_column(Float)
    purpose: Mapped[str] = mapped_column(String(100))
    provenance: Mapped[str] = mapped_column(String(24), default="user_entered")


class LocationInput(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    latitude: float = Field(ge=6, le=38)
    longitude: float = Field(ge=68, le=98)
    purpose: str = Field(min_length=2, max_length=100)
    share_on_map: Literal[True]


@router.get("/map/public")
def public():
    return read("map.json", {"points": [], "source": "OpenStreetMap", "retrieved": None})


@router.get("/enterprises/{enterprise_id}/location")
def get_location(enterprise_id: int, db=Depends(get_db), user=Depends(current_user)):
    can_access(db, user, enterprise_id)
    row = db.scalar(select(Location).where(Location.enterprise_id == enterprise_id))
    return None if row is None else {"latitude": row.latitude, "longitude": row.longitude, "purpose": row.purpose, "provenance": row.provenance}


@router.put("/enterprises/{enterprise_id}/location")
def update_location(enterprise_id: int, payload: LocationInput, db=Depends(get_db), user=Depends(current_user)):
    enterprise = can_access(db, user, enterprise_id)
    if enterprise.owner_id != user.id and user.role != "admin":
        raise HTTPException(403, "Only the owner or administrator can save this location")
    row = db.get(Location, enterprise_id)
    values = payload.model_dump(exclude={"share_on_map"})
    if row:
        for key, value in values.items():
            setattr(row, key, value)
    else:
        db.add(Location(enterprise_id=enterprise_id, **values))
    db.commit()
    return values


# Field work links to the existing review DAG and keeps its own schedule/status.
TRANSITIONS = {
    "scheduled": {"in_progress", "completed", "cancelled"},
    "in_progress": {"completed", "cancelled"},
    "completed": set(),
    "cancelled": set(),
}


class FieldVisit(Base):
    __tablename__ = "platform_field_visits"
    __table_args__ = (
        ForeignKeyConstraint(
            ["workflow_id", "task_id"], ["workflow_tasks.workflow_id", "workflow_tasks.id"]
        ),
        CheckConstraint(
            "status IN ('scheduled', 'in_progress', 'completed', 'cancelled')",
            name="field_visit_status",
        ),
        CheckConstraint("version >= 1", name="field_visit_version"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    enterprise_id: Mapped[int] = mapped_column(ForeignKey("enterprises.id"), index=True)
    workflow_id: Mapped[int] = mapped_column(ForeignKey("workflow_instances.id"), index=True)
    task_id: Mapped[int] = mapped_column(Integer, index=True)
    reviewer_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"), index=True)
    created_by: Mapped[int] = mapped_column(ForeignKey("platform_users.id"))
    title: Mapped[str] = mapped_column(String(120))
    scheduled_on: Mapped[date] = mapped_column(Date, index=True)
    latitude: Mapped[float] = mapped_column(Float)
    longitude: Mapped[float] = mapped_column(Float)
    place_label: Mapped[str] = mapped_column(String(200))
    place_id: Mapped[str | None] = mapped_column(String(40))
    status: Mapped[str] = mapped_column(String(16), default="scheduled")
    note: Mapped[str] = mapped_column(Text, default="")
    version: Mapped[int] = mapped_column(default=1)


class VisitInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    task_id: int
    reviewer_id: int
    title: str = Field(min_length=2, max_length=120)
    scheduled_on: date
    place_id: str | None = Field(default=None, max_length=40)
    note: str = Field(default="", max_length=1000)


class VisitUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    version: int = Field(ge=1)
    status: Literal["scheduled", "in_progress", "completed", "cancelled"]
    scheduled_on: date | None = None
    note: str | None = Field(default=None, max_length=1000)


def require_reviewer(db: Session, user: User, enterprise_id: int):
    can_access(db, user, enterprise_id)
    if user.role not in STAFF_ROLES:
        raise HTTPException(403, "A reviewer must plan field visits")


def visit_record(visit: FieldVisit, task_title: str, reviewer: str):
    return {
        "id": visit.id, "title": visit.title, "workflow_id": visit.workflow_id,
        "task_id": visit.task_id, "task_title": task_title, "reviewer": reviewer,
        "scheduled_on": visit.scheduled_on, "latitude": visit.latitude,
        "longitude": visit.longitude, "place_label": visit.place_label,
        "place_id": visit.place_id, "status": visit.status, "note": visit.note,
        "version": visit.version,
    }


@router.get("/enterprises/{enterprise_id}/map/review-options")
def field_review_options(enterprise_id: int, db=Depends(get_db), user=Depends(current_user)):
    require_reviewer(db, user, enterprise_id)
    tasks = db.execute(
        select(Task.id, Task.title, LoanApplication.title.label("case"))
        .join(Workflow, Task.workflow_id == Workflow.id)
        .join(LoanApplication, Workflow.application_id == LoanApplication.id)
        .where(LoanApplication.enterprise_id == enterprise_id, Task.status.not_in(TERMINAL))
        .order_by(Workflow.id.desc(), Task.id)
        .limit(200)
    )
    return {
        "tasks": [{"id": row.id, "title": row.title, "case_title": row.case} for row in tasks],
        "reviewers": [
            {"id": staff.id, "name": staff.display_name}
            for staff in staff_people(db, enterprise_id)
        ],
    }


@router.get("/enterprises/{enterprise_id}/map/visits")
def list_visits(enterprise_id: int, db=Depends(get_db), user=Depends(current_user)):
    require_reviewer(db, user, enterprise_id)
    data = db.execute(
        select(FieldVisit, Task.title, User.display_name)
        .join(Task, Task.id == FieldVisit.task_id)
        .join(User, User.id == FieldVisit.reviewer_id)
        .where(FieldVisit.enterprise_id == enterprise_id)
        .order_by(FieldVisit.scheduled_on, FieldVisit.id)
        .limit(200)
    )
    return [visit_record(visit, title, reviewer) for visit, title, reviewer in data]


@router.post("/enterprises/{enterprise_id}/map/visits", status_code=201)
def create_visit(enterprise_id: int, payload: VisitInput, db=Depends(get_db), user=Depends(current_user)):
    require_reviewer(db, user, enterprise_id)
    task = db.get(Task, payload.task_id)
    if task is None:
        raise HTTPException(404, "Review task not found")
    workflow, application = find_workflow(db, user, task.workflow_id)
    if application.enterprise_id != enterprise_id:
        raise HTTPException(404, "Review task not found")
    if task.status in TERMINAL:
        raise HTTPException(422, "Choose an open review task")
    check_assignee(db, application, payload.reviewer_id)
    if payload.scheduled_on < date.today():
        raise HTTPException(422, "Choose today or a future visit date")

    if payload.place_id:
        place = next(
            (point for point in public()["points"] if point["id"] == payload.place_id), None
        )
        if place is None:
            raise HTTPException(422, "Choose a location from the current service directory")
        latitude, longitude, label = place["latitude"], place["longitude"], place["name"]
    else:
        location = db.get(Location, enterprise_id)
        if location is None:
            raise HTTPException(422, "Choose a public service or save the enterprise location")
        latitude, longitude, label = location.latitude, location.longitude, location.purpose

    visit = FieldVisit(
        enterprise_id=enterprise_id, workflow_id=workflow.id, created_by=user.id,
        latitude=latitude, longitude=longitude, place_label=label, **payload.model_dump(),
    )
    db.add(visit)
    db.flush()
    audit(db, user, "field_visit_created", "field_visit", visit.id, enterprise_id)
    db.commit()
    reviewer = db.get(User, payload.reviewer_id)
    return visit_record(visit, task.title, reviewer.display_name)


@router.patch("/enterprises/{enterprise_id}/map/visits/{visit_id}")
def update_visit(
    enterprise_id: int, visit_id: int, payload: VisitUpdate, db=Depends(get_db), user=Depends(current_user)
):
    require_reviewer(db, user, enterprise_id)
    visit = db.get(FieldVisit, visit_id)
    if visit is None or visit.enterprise_id != enterprise_id:
        raise HTTPException(404, "Field visit not found")
    if payload.version != visit.version:
        raise HTTPException(409, "The visit changed. Reload it before saving.")
    if visit.status in ("completed", "cancelled"):
        raise HTTPException(422, "This visit is closed")
    if payload.status != visit.status and payload.status not in TRANSITIONS[visit.status]:
        raise HTTPException(422, "This status transition is unavailable")
    if payload.scheduled_on and payload.scheduled_on < date.today():
        raise HTTPException(422, "Choose today or a future reschedule date")

    values = payload.model_dump(exclude={"version"}, exclude_none=True)
    result = db.execute(
        update(FieldVisit).where(FieldVisit.id == visit_id, FieldVisit.version == payload.version)
        .values(**values, version=FieldVisit.version + 1)
    )
    if result.rowcount != 1:
        raise HTTPException(409, "The visit changed. Reload it before saving.")
    audit(db, user, "field_visit_updated", "field_visit", visit_id, enterprise_id)
    db.commit()
    db.refresh(visit)
    return visit_record(
        visit, db.get(Task, visit.task_id).title, db.get(User, visit.reviewer_id).display_name
    )


@router.get("/map/regions")
def workspace_regions(db=Depends(get_db), user=Depends(current_user)):
    """Return only totals for enterprises this account can already enumerate."""
    if user.role not in STAFF_ROLES:
        raise HTTPException(403, "A reviewer must inspect regional workload")
    visible = accessible_enterprises(db, user).subquery()
    totals = db.execute(
        select(
            visible.c.state, visible.c.district, func.count(func.distinct(visible.c.id)),
            func.count(Workflow.id), func.sum(case((Workflow.status != "review_complete", 1), else_=0)),
        )
        .outerjoin(LoanApplication, LoanApplication.enterprise_id == visible.c.id)
        .outerjoin(Workflow, Workflow.application_id == LoanApplication.id)
        .group_by(visible.c.state, visible.c.district)
        .order_by(visible.c.state, visible.c.district)
    )
    return [
        {"state": state, "district": district, "enterprises": enterprises,
         "case_count": cases, "open_cases": open_cases}
        for state, district, enterprises, cases, open_cases in totals
    ]

