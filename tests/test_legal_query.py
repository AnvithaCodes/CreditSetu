"""B10 building blocks: typo tolerance, lending synonyms, clause headings, PDF editions."""
import pytest

from src.platform_app import regulatory_corpus as rc
from src.platform_app.legal_query import correct_tokens, damerau_levenshtein, expand, heading, rewrite

VOCAB = tuple(sorted({"period", "digital", "grievance", "redressal", "officer", "ticket", "breach",
                      "statement", "cooling", "world"}))


@pytest.mark.parametrize("a,b,d", [("perod", "period", 1), ("digtal", "digital", 1), ("grievence", "grievance", 1),
                                   ("form", "from", 1), ("cricket", "ticket", 2)])
def test_damerau_levenshtein(a, b, d):
    assert damerau_levenshtein(a, b, 3) == d


def test_typos_are_corrected_but_real_words_are_not_bent():
    fixes = correct_tokens(["perod", "digitl", "grievence", "redresal", "oficer", "cricket"], VOCAB, lambda t: 1.0)
    assert fixes == {"perod": "period", "digitl": "digital", "grievence": "grievance",
                     "redresal": "redressal", "oficer": "officer"}            # cricket stays cricket


@pytest.mark.parametrize("word,needle", [("contacts", "contact list"), ("media", "file media"),
                                         ("breach", "intimation of personal data breach"),
                                         ("parental", "verifiable consent"), ("cooloff", "cooling-off"),
                                         ("kfs", "key fact statement")])
def test_lending_synonyms(word, needle):
    assert any(needle in terms for terms in expand([word]))


def test_rewrite_keeps_the_question_and_adds_corrections():
    text, fixes, _ = rewrite("section 9 perod in 2025", VOCAB, lambda t: 1.0)
    assert text.startswith("section 9 perod in 2025") and "period" in text and fixes == {"perod": "period"}


def test_headings_come_from_labels_or_rule_titles():
    dpdp = {"document": "dpdp-rules-2025", "label": "Rule 7 · PDF p. 26",
            "text": "7. Intimation of personal data breach. — (1) On becoming aware of any personal data breach..."}
    assert "Intimation of personal data breach" in heading(dpdp)
    rbi = {"document": "rbi-cf-2026-10", "label": "§11(1) · Cooling-off period", "text": "(1) The borrower shall..."}
    assert heading(rbi) == "§11(1) · Cooling-off period"


CHAPTER = ["Chapter III - Digital Lending Guidelines", "9. Disclosures to borrowers",
           "(1) A bank shall provide a Key Fact Statement to the", "borrower before the contract is executed.",
           "12", "(2) The digital loan agreement shall be shared with the borrower on", "the registered e-mail.",
           "11. Cooling-off period", "(1) The borrower shall be given an explicit option to exit a digital",
           "loan during a cooling-off period of not less than one day.", "Chapter IV - Gold loans"]


def test_pdf_lines_become_the_same_paragraphs_as_html():
    paragraphs = rc.lines_to_paragraphs(CHAPTER)
    assert "(1) A bank shall provide a Key Fact Statement to the borrower before the contract is executed." in paragraphs
    assert "12" not in paragraphs                                            # page numbers dropped
    clauses = rc._credit_facility_clauses(paragraphs)
    assert [c[0] for c in clauses] == ["9(1):1", "9(2):2", "11(1):1"]
    assert clauses[2][1] == "§11(1) · Cooling-off period"


def test_an_edition_published_only_as_pdf_is_indexed(tmp_path, monkeypatch):
    (tmp_path / "rbi-cf-2025-11.html").write_text("<html><p>navigation only</p></html>", encoding="utf-8")
    (tmp_path / "rbi-cf-2025-11.pdf").write_bytes(b"%PDF-1.4 stub")
    monkeypatch.setattr(rc, "DATA", tmp_path)
    long_chapter = ["Chapter III - Digital Lending Guidelines", "9. Disclosures to borrowers"]
    for n in range(1, 13):
        long_chapter += [f"({n}) A bank shall disclose item number {n} to every digital borrower", "in writing."]
    monkeypatch.setattr(rc, "pdf_paragraphs", lambda path: rc.lines_to_paragraphs(long_chapter + ["Chapter IV - Gold"]))
    doc = rc._snapshot("rbi-cf-2025-11", "Nov 2025 edition", "https://rbi", "2025-11-28", "2026-04-01",
                       rc.CREDIT_FACILITIES_SCOPE, "rbi-commercial-digital-lending", rc._credit_facilities,
                       archived=True, pdf_parse=rc._credit_facility_clauses)
    assert doc is not None and len(doc["clauses"]) >= 10
    assert doc["clauses"][0]["id"].startswith("rbi-cf-2025-11:9(1)")


def test_the_gap_is_explained_until_the_edition_is_captured():
    from datetime import date
    from src.platform_app.legal_chat import Ask, retrieve
    result = retrieve(Ask(question="What must a Key Fact Statement include?", as_of=date(2026, 1, 15)))
    assert "platform_data/rbi-cf-2025-11.pdf" in result["coverage"]


def test_the_regulatory_index_is_warmed_at_start_up_unless_switched_off(monkeypatch):
    import threading
    from fastapi.testclient import TestClient
    from src.api.main import app
    from src.platform_app import legal_chat
    called = threading.Event()
    monkeypatch.setattr(legal_chat, "_index", lambda key: called.set())
    monkeypatch.setenv("CREDITSETU_WARM_LEGAL", "0")
    with TestClient(app) as c:
        assert not called.wait(0.5)
        assert c.get("/api/health").json()["warmup"] == {"regulatory_index": "off"}
    monkeypatch.setenv("CREDITSETU_WARM_LEGAL", "1")
    with TestClient(app) as c:
        assert called.wait(10), "start-up must warm the regulatory index in the background"
        import time
        for _ in range(50):                                   # the thread flips the state when done
            if c.get("/api/health").json()["warmup"]["regulatory_index"] == "ready":
                break
            time.sleep(0.05)
        assert c.get("/api/health").json()["warmup"]["regulatory_index"] == "ready"
