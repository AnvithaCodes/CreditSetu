"""Enterprise financing shortlist with published PMMY band checks."""
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import ForeignKey, String, UniqueConstraint, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from .core import Base, audit, can_access, current_user, get_db
from .intelligence import schemes

router = APIRouter()


class FinancingOption(Base):
    __tablename__ = "platform_financing_options"
    __table_args__ = (UniqueConstraint("enterprise_id", "scheme"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    enterprise_id: Mapped[int] = mapped_column(ForeignKey("enterprises.id"), index=True)
    scheme: Mapped[str] = mapped_column(String(32))
    amount: Mapped[int]
    repaid_tarun: Mapped[bool]
    stage: Mapped[str] = mapped_column(String(32))
    note: Mapped[str] = mapped_column(String(500))
    updated_at: Mapped[str] = mapped_column(String(40))


class OptionInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    amount: int = Field(ge=1, le=100_000_000)
    repaid_tarun: bool = False
    stage: Literal["researching", "collecting_documents", "contacted_lender", "archived"] = "researching"
    note: str = Field(default="", max_length=500)


def _match_rule(scheme: str, rules: list[dict]) -> dict:
    """Match current scheme ids and legacy migrated prefixes like pmmy_kishor."""
    normalized = scheme.removeprefix("pmmy_").replace("_", "-")
    match = next((r for r in rules if r["id"] in {scheme, normalized}), None)
    if match is not None:
        return match
    return {"source": "", "id": scheme, "name": scheme.replace("_", " ").title(),
            "ceiling": 0, "floor": 0, "prior": False, "matches": False}


def view(row, rule):
    return {**rule, "amount": row.amount, "repaid_tarun": row.repaid_tarun, "stage": row.stage,
            "note": row.note, "updated_at": row.updated_at}


@router.get("/enterprises/{enterprise_id}/financing-options")
def options(enterprise_id: int, db=Depends(get_db), user=Depends(current_user)):
    can_access(db, user, enterprise_id)
    rows = db.scalars(select(FinancingOption).where(FinancingOption.enterprise_id == enterprise_id)
                      .order_by(FinancingOption.updated_at.desc()))
    return [view(row, _match_rule(row.scheme, schemes(row.amount, row.repaid_tarun))) for row in rows]


@router.put("/enterprises/{enterprise_id}/financing-options/{scheme}")
def save(enterprise_id: int, scheme: str, body: OptionInput, db=Depends(get_db),
         user=Depends(current_user)):
    can_access(db, user, enterprise_id)
    rule = next((rule for rule in schemes(body.amount, body.repaid_tarun) if rule["id"] == scheme), None)
    if rule is None:
        raise HTTPException(404, "Scheme band not found")
    row = db.scalar(select(FinancingOption).where(FinancingOption.enterprise_id == enterprise_id,
                                                  FinancingOption.scheme == scheme))
    if row is None:
        row = FinancingOption(enterprise_id=enterprise_id, scheme=scheme)
        db.add(row)
    for field, value in body.model_dump().items():
        setattr(row, field, value)
    row.updated_at = datetime.now(timezone.utc).isoformat()
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "This band was saved in another session. Reload and try again.") from exc
    audit(db, user, "saved", "financing_option", row.id, enterprise_id)
    db.commit()
    return view(row, rule)

