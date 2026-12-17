"""Case evidence files and scoped cohort review notes."""
from datetime import datetime, timezone
import hashlib
from pathlib import PurePath
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import ForeignKey, LargeBinary, String, Text, select
from sqlalchemy.orm import Mapped, mapped_column

from .core import STAFF_ROLES, Base, Enterprise, User, accessible_enterprises, audit, can_access, current_user, get_db
from .registry import Cohort, Invoice, Payable, Transaction
from .workflow import LoanApplication, Task, Workflow

router = APIRouter()
MAX_EVIDENCE_BYTES = 5 * 1024 * 1024
LINKS = {"invoice": Invoice, "payable": Payable, "transaction": Transaction}


class EvidenceFile(Base):
    __tablename__ = "platform_evidence_files"
    id: Mapped[int] = mapped_column(primary_key=True)
    enterprise_id: Mapped[int] = mapped_column(ForeignKey("enterprises.id"), index=True)
    uploaded_by: Mapped[int] = mapped_column(ForeignKey("platform_users.id"))
    relation: Mapped[str] = mapped_column(String(24), default="enterprise")
    record_id: Mapped[int | None] = mapped_column(nullable=True)
    name: Mapped[str] = mapped_column(String(160))
    media: Mapped[str] = mapped_column(String(48))
    sha256: Mapped[str] = mapped_column(String(64))
    size: Mapped[int]
    created_at: Mapped[str] = mapped_column(String(40))
    contents: Mapped[bytes] = mapped_column(LargeBinary, deferred=True)


def check_link(db, enterprise_id, relation, record_id):
    if relation == "enterprise" and record_id is None:
        return
    if relation in LINKS and record_id:
        entity = db.get(LINKS[relation], record_id)
        if entity and entity.enterprise_id == enterprise_id:
            return
    if relation == "task" and record_id:
        task = db.get(Task, record_id)
        workflow = db.get(Workflow, task.workflow_id) if task else None
        application = db.get(LoanApplication, workflow.application_id) if workflow else None
        if application and application.enterprise_id == enterprise_id:
            return
    raise HTTPException(422, "The linked record does not belong to this enterprise")


def view_file(row):
    return {field: getattr(row, field) for field in (
        "id", "enterprise_id", "uploaded_by", "relation", "record_id", "name", "media",
        "sha256", "size", "created_at",
    )}


def safe_format(data: bytes):
    formats = ((b"%PDF-", ".pdf", "application/pdf"), (b"\x89PNG\r\n\x1a\n", ".png", "image/png"),
               (b"\xff\xd8\xff", ".jpg", "image/jpeg"))
    for signature, extension, media in formats:
        if data.startswith(signature):
            return extension, media
    raise HTTPException(415, "Upload a PDF, PNG or JPEG file")


@router.get("/enterprises/{enterprise_id}/files")
def evidence_files(enterprise_id: int, relation: str | None = None, record_id: int | None = None,
                   db=Depends(get_db), user=Depends(current_user)):
    can_access(db, user, enterprise_id)
    statement = select(EvidenceFile).where(EvidenceFile.enterprise_id == enterprise_id)
    if relation:
        statement = statement.where(EvidenceFile.relation == relation)
    if record_id:
        statement = statement.where(EvidenceFile.record_id == record_id)
    return [view_file(row) for row in db.scalars(statement.order_by(EvidenceFile.id.desc()).limit(200))]


@router.post("/enterprises/{enterprise_id}/files", status_code=201)
async def add_evidence(enterprise_id: int, request: Request, name: str, relation: str = "enterprise",
                       record_id: int | None = None, db=Depends(get_db), user=Depends(current_user)):
    enterprise = can_access(db, user, enterprise_id)
    if relation != "task" and enterprise.owner_id != user.id and user.role != "admin":
        raise HTTPException(403, "Only the enterprise owner may attach registry evidence")
    check_link(db, enterprise_id, relation, record_id)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_EVIDENCE_BYTES:
            raise HTTPException(413, "File exceeds 5 MB")
        data.extend(chunk)
    extension, media = safe_format(bytes(data))
    name = PurePath(name.replace("\\","/")).name
    name = "".join(c for c in PurePath(name).stem if c.isalnum() or c in " _-")[:115].strip() or "Evidence"
    row = EvidenceFile(enterprise_id=enterprise_id, uploaded_by=user.id, relation=relation,
                       record_id=record_id, name=name+extension, media=media, contents=bytes(data),
                       sha256=hashlib.sha256(data).hexdigest(), size=len(data),
                       created_at=datetime.now(timezone.utc).isoformat())
    db.add(row)
    db.flush()
    audit(db, user, "attached", "evidence_file", row.id, enterprise_id)
    db.commit()
    return view_file(row)


@router.get("/enterprises/{enterprise_id}/files/{file_id}/download")
def evidence_download(enterprise_id: int, file_id: int, db=Depends(get_db), user=Depends(current_user)):
    can_access(db, user, enterprise_id)
    row = db.scalar(select(EvidenceFile).where(EvidenceFile.enterprise_id == enterprise_id,
                                               EvidenceFile.id == file_id))
    if row is None:
        raise HTTPException(404, "File not found")
    return Response(row.contents, media_type="application/octet-stream", headers={
        "Content-Disposition": 'attachment; filename="creditsetu-evidence-'+str(file_id)+PurePath(row.name).suffix+'"',
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    })


class CohortGrant(Base):
    __tablename__ = "platform_cohort_grants"
    cohort_id: Mapped[int] = mapped_column(ForeignKey("platform_cohorts.id"), primary_key=True)
    reviewer_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"), primary_key=True)


class CohortNote(Base):
    __tablename__ = "platform_cohort_notes"
    id: Mapped[int] = mapped_column(primary_key=True)
    cohort_id: Mapped[int] = mapped_column(ForeignKey("platform_cohorts.id"), index=True)
    enterprise_id: Mapped[int] = mapped_column(ForeignKey("enterprises.id"), index=True)
    author_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"))
    kind: Mapped[str] = mapped_column(String(20))
    note: Mapped[str] = mapped_column(Text)
    created_at: Mapped[str] = mapped_column(String(40))


class NoteRequest(BaseModel):
    enterprise_id: int = Field(gt=0)
    kind: Literal["agenda", "finding", "follow_up"]
    note: str = Field(min_length=4, max_length=2000)


def cohort_member(db, user, cohort, enterprise_id):
    if not cohort:
        raise HTTPException(404, "Cohort not found")
    enterprise = can_access(db,user,enterprise_id)
    if (cohort.enterprise_ids is not None and enterprise.id not in cohort.enterprise_ids
            or cohort.sector and cohort.sector.casefold()!=enterprise.sector.casefold()
            or cohort.district and cohort.district.casefold()!=enterprise.district.casefold()):
        raise HTTPException(404,"This enterprise is outside the cohort")
    if cohort.owner_id != user.id and not db.get(CohortGrant,(cohort.id,user.id)):
        raise HTTPException(404,"Cohort not found")


def notes_view(x, names=None):
    row = {name:getattr(x,name) for name in ("id","cohort_id","enterprise_id","author_id","kind","note","created_at")}
    if names is not None:
        # The review table names the enterprise and the author instead of showing record numbers.
        row["enterprise"] = names["enterprises"].get(x.enterprise_id, f"Enterprise {x.enterprise_id}")
        row["author"] = names["people"].get(x.author_id, f"Account {x.author_id}")
    return row


def note_names(db, rows):
    enterprise_ids = {r.enterprise_id for r in rows}
    people_ids = {r.author_id for r in rows}
    return {
        "enterprises": {e.id: e.name for e in db.scalars(select(Enterprise).where(Enterprise.id.in_(enterprise_ids)))}
        if enterprise_ids else {},
        "people": {u.id: u.display_name for u in db.scalars(select(User).where(User.id.in_(people_ids)))}
        if people_ids else {},
    }


@router.get("/cohort-reviews")
def cohort_reviews(cohort_id: int | None = None, db=Depends(get_db), user=Depends(current_user)):
    scoped=accessible_enterprises(db,user).with_only_columns(Enterprise.id)
    statement=select(CohortNote).where(CohortNote.enterprise_id.in_(scoped))
    if cohort_id:
        statement=statement.where(CohortNote.cohort_id==cohort_id)
    grants = select(CohortGrant.cohort_id).where(CohortGrant.reviewer_id == user.id)
    owned = select(Cohort.id).where(Cohort.owner_id == user.id)
    statement = statement.where((CohortNote.cohort_id.in_(grants)) | (CohortNote.cohort_id.in_(owned)))
    rows = list(db.scalars(statement.order_by(CohortNote.id.desc()).limit(150)))
    names = note_names(db, rows)
    return [notes_view(row, names) for row in rows]


@router.post("/cohort-reviews/{cohort_id}", status_code=201)
def add_note(cohort_id: int, payload: NoteRequest, db=Depends(get_db), user=Depends(current_user)):
    cohort_member(db,user,db.get(Cohort,cohort_id),payload.enterprise_id)
    row=CohortNote(cohort_id=cohort_id,author_id=user.id,created_at=datetime.now(timezone.utc).isoformat(),**payload.model_dump())
    db.add(row)
    db.flush()
    audit(db,user,"posted","cohort_note",row.id,row.enterprise_id)
    db.commit()
    return notes_view(row, note_names(db, [row]))

class GrantRequest(BaseModel):
    reviewer_id: int = Field(gt=0)


@router.get("/cohort-reviews/reviewers")
def cohort_reviewers(db=Depends(get_db), user=Depends(current_user)):
    """Colleagues a cohort can be shared with, by name: active staff other than the caller."""
    if user.role not in STAFF_ROLES:
        raise HTTPException(403, "Only bank staff share cohort reviews")
    rows = db.scalars(select(User).where(User.active.is_(True), User.role.in_(STAFF_ROLES), User.id != user.id)
                      .order_by(User.display_name).limit(200))
    return [{"id": u.id, "display_name": u.display_name, "role": u.role} for u in rows]


@router.get("/cohort-reviews/shared")
def shared_cohorts(db=Depends(get_db), user=Depends(current_user)):
    grants = select(CohortGrant.cohort_id).where(CohortGrant.reviewer_id==user.id)
    return [{"id":row.id,"name":row.name,"sector":row.sector,"district":row.district,"shared":True}
            for row in db.scalars(select(Cohort).where(Cohort.id.in_(grants)).order_by(Cohort.id.desc()).limit(150))]


@router.post("/cohort-reviews/{cohort_id}/grant", status_code=201)
def grant_review(cohort_id: int, payload: GrantRequest, db=Depends(get_db), user=Depends(current_user)):
    cohort = db.get(Cohort, cohort_id)
    if not cohort or cohort.owner_id != user.id:
        raise HTTPException(404, "Cohort not found")
    reviewer = db.get(User, payload.reviewer_id)
    if not reviewer or not reviewer.active or reviewer.role == "applicant":
        raise HTTPException(422, "Choose an active staff reviewer")
    if not db.get(CohortGrant,(cohort_id,reviewer.id)):
        db.add(CohortGrant(cohort_id=cohort_id,reviewer_id=reviewer.id))
        audit(db,user,"granted","cohort_review",cohort_id,None)
        db.commit()
    return {"cohort_id":cohort_id,"reviewer_id":reviewer.id}