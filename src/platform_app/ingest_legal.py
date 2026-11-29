"""Rebuild the dated regulatory catalogue from a fixed official allowlist."""
from datetime import datetime, timezone
from hashlib import sha256
import io
import re

from bs4 import BeautifulSoup
from pypdf import PdfReader

from .intelligence import DATA, fetch, store

SOURCES = [
    ("rbi-dl-2025", "Digital Lending Directions, 2025", "RBI", "2025-05-08", "Directions",
     "https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12848"),
    ("rbi-free-ai", "FREE-AI Committee report", "RBI", "2025-08-13", "Committee recommendations",
     "https://www.rbi.org.in/Scripts/PublicationReportDetails.aspx?ID=1306"),
    ("dpdp-rules-2025", "Digital Personal Data Protection Rules, 2025", "MeitY", "2025-11-13", "Notified rules",
     "https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf"),
]


def directions(raw):
    soup = BeautifulSoup(raw, "html.parser")
    title, number, paragraph = "", 0, 0
    for p in soup.select("p"):
        line = p.get_text(" ", strip=True)
        heading = re.match(r"^(\d{1,2})\.\s+(.+)$", line)
        if heading and len(line) < 145:
            number = int(heading[1])
            title = heading[2]
            paragraph = 0
            continue
        if not 1 <= number <= 30 or len(line) < 55:
            continue
        sub = re.match(r"^\(?([ivxlcdm]+)[.)]\s", line, re.I)
        paragraph += 1
        effective = {6: "2025-11-01", 17: "2025-07-01"}.get(number, "2025-05-08")
        yield f"§{number}{'(' + sub[1] + ')' if sub else ''} · {title}", line, effective, None


def report(raw):
    soup = BeautifulSoup(raw, "html.parser")
    section = None
    for p in soup.select("p"):
        line = p.get_text(" ", strip=True)
        marker = re.match(r"^(\d+(?:\.\d+){1,3})\s+\S", line)
        if marker:
            section = marker[1]
        if section and len(line) >= 145:
            yield f"Report section {section}", line[:2800], None, None


def rules(raw):
    reader = PdfReader(io.BytesIO(raw))
    section = None
    for page_index, page in enumerate(reader.pages, 1):
        text = page.extract_text() or ""
        if section is None and "Short title and commencement" not in text:
            continue
        for block in re.split(r"\n(?=\s*\d{1,2}\.\s+[A-Z])", text):
            match = re.match(r"\s*(\d{1,2})\.\s+[A-Z]", block)
            if match and 1 <= int(match[1]) <= 23:
                section = int(match[1])
            if not section or len(block) < 90:
                continue
            effective = ("2025-11-13" if section in {1, 2, 17, 18, 19, 20, 21} else
                         "2026-11-13" if section == 4 else "2027-05-13")
            cleaned = " ".join(block.split())
            for part in [cleaned[i:i + 1900] for i in range(0, len(cleaned), 1900)]:
                if len(part) > 40:
                    yield f"Rule {section} · PDF p. {page_index}", part, effective, page_index


def main():
    DATA.mkdir(exist_ok=True)
    docs = []
    for source, parser in zip(SOURCES, (directions, report, rules)):
        identifier, title, authority, published, status, url = source
        raw = fetch(url)
        digest = sha256(raw).hexdigest()
        clauses = [{"id": f"{identifier}-{i}", "label": label, "text": text,
                    "effective": effective, "page": page}
                   for i, (label, text, effective, page) in enumerate(parser(raw), 1)]
        if len(clauses) < 5:
            raise RuntimeError(f"Source parsing failed: {title}")
        snapshot = DATA / f"{identifier}{'.pdf' if raw.startswith(b'%PDF') else '.html'}"
        snapshot.write_bytes(raw)
        docs.append(dict(id=identifier, title=title, authority=authority, published=published,
                         status=status, url=url, sha256=digest,
                         retrieved=datetime.now(timezone.utc).isoformat(), clauses=clauses))
        print(identifier, len(clauses))
    store("legal.json", docs)


if __name__ == "__main__":
    main()
