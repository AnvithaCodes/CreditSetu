"""Local screening of disclosure text against selected official lending clauses."""
from datetime import date
import re

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from .compliance import scoped_task
from .core import current_user, get_db
from .regulatory_corpus import approved_documents, snapshot_key

router = APIRouter()

# These clause locators refer to the indexed commercial-bank chapter.
CHECKS = (
    ("Key Facts Statement", r"\b(?:KFS|key facts? statement)\b", "9(1)",
     r"\bkey facts? statement\b"),
    ("Annual percentage rate", r"\b(?:APR|annual percentage rate)\b", "7(3)",
     r"\bAPR\b"),
    ("Cooling-off period", r"\bcooling[ -]off\b", "11(1)", r"\bcooling[ -]off\b"),
    ("Grievance contact", r"\b(?:grievance|ombudsman|complaints? officer|redressal)\b", "12(2)",
     r"\bcontact details\b"),
)


class ReviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=25, max_length=40_000)
    as_of: date


@router.post("/workflow-tasks/{task_id}/document-screening")
def screen(task_id: int, payload: ReviewInput, db=Depends(get_db), user=Depends(current_user)):
    scoped_task(db, user, task_id)
    when = payload.as_of.isoformat()
    edition = next((doc for doc in approved_documents(snapshot_key())
                    if doc.get("series") == "rbi-commercial-digital-lending"
                    and doc["published"] <= when and (not doc.get("end") or when < doc["end"])), None)
    content = re.sub(r"\s+", " ", payload.text)
    rows = []
    for label, marker, locator, authority_marker in CHECKS:
        clause = next((c for c in edition["clauses"]
                       if c["id"].startswith(edition["id"] + ":" + locator + ":")
                       and re.search(authority_marker, c["text"], re.I)), None) if edition else None
        found = re.search(marker, content, re.I)
        citation = None
        outcome = "no_indexed_clause"
        if clause:
            citation = {"id":clause["id"], "label":clause["label"], "url":edition["url"],
                        "sha256":edition["sha256"], "published":edition["published"]}
            outcome = "term_found" if found else "review_omission"
        rows.append({"label":label, "status":outcome, "citation":citation,
                     "excerpt":content[max(0,found.start()-45):found.end()+65] if found else None})
    return {"as_of":payload.as_of,"checks":rows}

