"""Build the legal retrieval corpus from locally captured official publications."""

from datetime import date
from functools import lru_cache
from hashlib import sha256
import re

from bs4 import BeautifulSoup

from .intelligence import DATA, corpus

_EDITION_URL = "https://www.rbi.org.in/Scripts/NotificationPreVersion.aspx?Id=13156&Histid="
CURRENT_CREDIT_FACILITIES = "https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=13156&Mode=0"
RECENT_EDITIONS = (
    ("rbi-cf-2025-11", "2025-11-28", "2026-04-01", _EDITION_URL + "19"),
    ("rbi-cf-2026-04", "2026-04-01", "2026-06-23", _EDITION_URL + "142"),
    ("rbi-cf-2026-06", "2026-06-23", "2026-07-01", _EDITION_URL + "198"),
    ("rbi-cf-2026-07-01", "2026-07-01", "2026-07-15", _EDITION_URL + "214"),
    ("rbi-cf-2026-07-15", "2026-07-15", "2026-10-01", _EDITION_URL + "271"),
    ("rbi-cf-2026-10", "2026-10-01", None, CURRENT_CREDIT_FACILITIES),
)
FILES = ("legal.json", "rbi-dl-2022.html", *(edition[0] + ext for edition in RECENT_EDITIONS for ext in (".html", ".pdf")))
CREDIT_FACILITIES_SCOPE = (
    "Digital lending chapter for commercial banks. This edition does not cover all lender classes."
)
ORIGINAL_DIRECTIONS_SCOPE = (
    "Original May 2025 text. RBI subsequently consolidated instructions under entity-specific "
    "Credit Facilities Directions. This index uses the original text for the period before November 28, 2025."
)
GUIDELINES_SCOPE = (
    "RBI's archived edition. The circular distinguishes new and fresh loans from existing "
    "loans during the transition. RBI labels this circular repealed from May 8, 2025."
)
COMMITTEE_SCOPE = "Committee recommendations and research context."
RULES_SCOPE = "Gazette snapshot with phased commencement. Schedules are outside this clause index."


def _paragraphs(raw):
    soup = BeautifulSoup(raw, "html.parser")
    body = soup.select("p")
    return [paragraph.get_text(" ", strip=True) for paragraph in body]


def _archived_lending(raw):
    in_annex = False
    clauses = []
    for paragraph in _paragraphs(raw):
        if paragraph == "Annex I":
            in_annex = True
        elif re.match(r"^Annex[- ]?II\b", paragraph, re.I):
            break
        elif in_annex and len(paragraph) >= 55:
            locator = re.match(r"^(\d+(?:\.\d+)*)(?:\.|\s)\s*", paragraph)
            if locator:
                ref = locator.group(1)
                clauses.append((ref, f"Annex I §{ref}", paragraph))
    return clauses


PARAGRAPH_START = re.compile(r"^(?:Chapter\s+[IVXL]+\b|\(\d+\)\s|\(?[a-z]\)\s|\d+[A-Z]?\.\s|[A-Z]\.\s|Annex)")


def pdf_paragraphs(path):
    """Paragraphs of an RBI PDF edition (pypdf text). Lines are joined until the next line opens a
    chapter, a numbered section, a sub-clause "(n)" or an item "(a)", so the paragraph shapes match
    the HTML editions and the same parser applies."""
    from pypdf import PdfReader
    lines = []
    for page in PdfReader(str(path)).pages:
        lines.extend(line.strip() for line in (page.extract_text() or "").splitlines())
    return lines_to_paragraphs(lines)


def lines_to_paragraphs(lines):
    paragraphs = []
    for line in lines:
        if not line or re.fullmatch(r"\d{1,4}", line):          # blank lines and bare page numbers
            continue
        if not paragraphs or PARAGRAPH_START.match(line):
            paragraphs.append(line)
        else:
            paragraphs[-1] += " " + line
    return paragraphs


def _credit_facilities(raw):
    return _credit_facility_clauses(_paragraphs(raw))


def _credit_facility_clauses(paragraphs):
    heading = None
    in_chapter = False
    clauses = []
    ordinal = 0
    for paragraph in paragraphs:
        if re.match(r"^Chapter III\s*[-–]\s*Digital Lending", paragraph, re.I):
            in_chapter = True
            continue
        if not in_chapter:
            continue
        if re.match(r"^Chapter IV\b", paragraph, re.I):
            break
        numbered = re.match(r"^(\d+[A-Z]?)\.\s+(.+)$", paragraph)
        if numbered:
            heading = numbered.groups()
            ordinal = 0
            continue
        if heading and len(paragraph) >= 48:
            ordinal += 1
            subclause = re.match(r"^\((\d+)\)\s+", paragraph)
            number, title = heading
            locator = f"{number}({subclause[1]})" if subclause else number
            clauses.append((f"{locator}:{ordinal}", f"§{locator} · {title}", paragraph))
    return clauses


def _snapshot(document, title, url, published, end, scope, series, parse, archived=False, pdf_parse=None):
    """An edition from platform_data/<document>.html, or from <document>.pdf when the HTML capture
    holds no clauses (RBI publishes some editions only as PDF, e.g. the 28 Nov 2025 edition)."""
    clauses, raw = [], b""
    path = DATA / (document + ".html")
    if path.exists():
        raw = path.read_bytes()
        clauses = parse(raw)
    pdf = DATA / (document + ".pdf")
    if len(clauses) < 10 and pdf_parse and pdf.exists():
        raw = pdf.read_bytes()
        clauses = pdf_parse(pdf_paragraphs(pdf))
    if len(clauses) < 10:
        return None
    return {
        "id": document,
        "title": title,
        "url": url,
        "authority": "RBI",
        "published": published,
        "end": end,
        "status": "Archived edition" if archived else "Directions snapshot",
        "scope": scope,
        "series": series,
        "sha256": sha256(raw).hexdigest(),
        "clauses": [
            {"id": f"{document}:{key}", "anchor": key, "label": label, "text": text,
             "page": None, "effective": published}
            for key, label, text in clauses
        ],
    }


def _base_document(document):
    doc = dict(document)
    if doc["id"] == "rbi-dl-2025":
        doc.update(series="rbi-digital-lending-history", end="2025-11-28", scope=ORIGINAL_DIRECTIONS_SCOPE,
                   status="Original May 2025 snapshot")
    elif doc["id"] == "rbi-free-ai":
        doc["scope"] = COMMITTEE_SCOPE
    elif doc["id"] == "dpdp-rules-2025":
        doc["scope"] = RULES_SCOPE
        # Original extraction covers schedules with nearby rule labels. Keep the body and its true locators.
        body = []
        for clause in doc["clauses"]:
            if clause.get("page", 0) > 32:
                break
            before, sep, _ = clause["text"].partition("FIRST SCHEDULE")
            if before.strip():
                body.append({**clause, "text": before.strip()})
            if sep:
                break
        doc["clauses"] = body
    return doc


def snapshot_key():
    """Return a cheap change token suitable for a process-local retrieval cache."""
    parts = []
    for name in FILES:
        path = DATA / name
        if path.exists():
            metadata = path.stat()
            parts.append((name, metadata.st_size, metadata.st_mtime_ns))
    return tuple(parts)


@lru_cache(maxsize=2)
def approved_documents(_key):
    base, _, _, _ = corpus()
    docs = [_base_document(d) for d in base]
    historic = _snapshot(
        "rbi-dl-2022", "Guidelines on Digital Lending (2022)",
        "https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12382",
        "2022-09-02", "2025-05-08", GUIDELINES_SCOPE, "rbi-digital-lending-history",
        _archived_lending, archived=True,
    )
    if historic:
        docs.append(historic)
    for identifier, start, stop, url in RECENT_EDITIONS:
        label = f"Commercial Banks – Credit Facilities Directions · {date.fromisoformat(start):%d %b %Y} edition"
        edition = _snapshot(
            identifier, label, url, start, stop, CREDIT_FACILITIES_SCOPE,
            "rbi-commercial-digital-lending", _credit_facilities, archived=bool(stop),
            pdf_parse=_credit_facility_clauses,
        )
        if edition:
            docs.append(edition)
    return docs


def resolve_clause(clause_id):
    for doc in approved_documents(snapshot_key()):
        for clause in doc["clauses"]:
            if clause["id"] == clause_id:
                return {
                    **clause,
                    "document": doc["id"],
                    "title": doc["title"],
                    "authority": doc["authority"],
                    "status": doc["status"],
                    "published": doc["published"],
                    "end": doc.get("end"),
                    "url": doc["url"],
                    "sha256": doc["sha256"],
                    "scope": doc.get("scope"),
                }
    return None

