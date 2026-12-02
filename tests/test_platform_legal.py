"""Official-document corpus, date windows, clause lookup and read-only chat behaviour.

The legal assistant is only as trustworthy as the snapshot it reads: a passage must not be
visible before publication or after its replacement, a clause must resolve to its source
metadata, and a read-only deployment must answer without writing a conversation.
"""
from __future__ import annotations

import pytest
from sqlalchemy import select

from src.platform_app import legal_chat
from src.platform_app.regulatory_corpus import approved_documents, snapshot_key


def test_documents_are_the_nine_approved_snapshots(platform_client):
    c = platform_client
    c.login_as("researcher")
    response = c.get("/api/platform/legal/chat/documents")
    assert response.status_code == 200, response.text
    rows = response.json()
    assert len(rows) == 9
    assert {row["id"] for row in rows} == {
        "rbi-dl-2022",
        "rbi-dl-2025",
        "rbi-free-ai",
        "dpdp-rules-2025",
        "rbi-cf-2026-04",
        "rbi-cf-2026-06",
        "rbi-cf-2026-07-01",
        "rbi-cf-2026-07-15",
        "rbi-cf-2026-10",
    }
    assert "rbi-cf-2025-11" not in {row["id"] for row in rows}
    for row in rows:
        assert row["count"] >= 10
        assert len(row["sha256"]) == 64
        assert row["url"].startswith("https://")
        assert row["published"]


@pytest.mark.parametrize(
    ("as_of", "document", "visible"),
    [
        # The 2022 guidelines end on 8 May 2025; the original directions begin that day.
        ("2025-05-07", "rbi-dl-2022", True),
        ("2025-05-08", "rbi-dl-2022", False),
        ("2025-05-08", "rbi-dl-2025", True),
        ("2025-11-27", "rbi-dl-2025", True),
        # ... and the original directions end on 28 November 2025.
        ("2025-11-28", "rbi-dl-2025", False),
        # The local commercial-bank chapter starts with the April 2026 edition.
        ("2026-04-01", "rbi-cf-2026-04", True),
        ("2026-04-01", "rbi-cf-2026-10", False),
    ],
)
def test_ask_honours_publication_and_replacement_windows(
    platform_client, as_of, document, visible
):
    c = platform_client
    c.login_as("applicant")
    response = c.post(
        "/api/platform/legal/chat/ask",
        json={
            "question": "What does this direction say about consent and disclosure?",
            "as_of": as_of,
            "document": document,
        },
    )
    assert response.status_code == 200, response.text
    evidence = response.json()["answer"]["evidence"]
    documents = {item["document"] for item in evidence}
    if visible:
        assert documents == {document}, (as_of, document, documents)
        assert all(item["published"] <= as_of for item in evidence)
        assert all(not item.get("end") or as_of < item["end"] for item in evidence)
    else:
        assert evidence == [], (as_of, document, evidence)
        assert response.json()["answer"]["mode"] == "no-evidence"


def test_clause_lookup_returns_its_source_metadata(platform_client):
    c = platform_client
    c.login_as("researcher")
    documents = approved_documents(snapshot_key())
    clause = next(
        row
        for document in documents
        if document["id"] == "dpdp-rules-2025"
        for row in document["clauses"]
    )
    response = c.get(f"/api/platform/legal/chat/clause/{clause['id']}")
    assert response.status_code == 200, response.text
    resolved = response.json()
    assert resolved["id"] == clause["id"]
    assert resolved["document"] == "dpdp-rules-2025"
    assert resolved["text"] == clause["text"]
    assert resolved["published"] == "2025-11-13"
    assert resolved["end"] is None
    assert len(resolved["sha256"]) == 64
    assert c.get("/api/platform/legal/chat/clause/not-a-clause").status_code == 404


def test_compare_accepts_one_ordered_pair_from_the_same_series(platform_client):
    c = platform_client
    c.login_as("researcher")
    path = "/api/platform/legal/chat/compare"
    valid = c.get(path, params={"earlier": "rbi-cf-2026-04", "later": "rbi-cf-2026-06"})
    assert valid.status_code == 200, valid.text
    body = valid.json()
    assert body["earlier"]["id"] == "rbi-cf-2026-04"
    assert body["later"]["id"] == "rbi-cf-2026-06"
    assert body["count"] == len(body["changes"])
    assert body["method"].startswith("Exact word diff")

    assert c.get(
        path, params={"earlier": "rbi-cf-2026-06", "later": "rbi-cf-2026-04"}
    ).status_code == 422
    assert c.get(
        path, params={"earlier": "rbi-cf-2026-04", "later": "rbi-cf-2026-04"}
    ).status_code == 422
    # The archived original directions are a different series.
    assert c.get(
        path, params={"earlier": "rbi-dl-2025", "later": "rbi-cf-2026-04"}
    ).status_code == 422


def test_read_only_chat_answers_without_storing_a_conversation(
    platform_client, monkeypatch
):
    c = platform_client
    monkeypatch.setenv("READ_ONLY", "1")
    c.login_as("applicant")
    response = c.post(
        "/api/platform/legal/chat/ask",
        json={
            "question": "What does the digital lending direction say about consent?",
            "as_of": "2026-11-01",
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["conversation_id"] is None
    assert body["answer"]["evidence"]

    db = c.session_factory()
    try:
        assert db.scalar(select(legal_chat.Conversation.id)) is None
        assert db.scalar(select(legal_chat.Turn.id)) is None
    finally:
        db.close()
    assert c.get("/api/platform/legal/chat/conversations").json() == []


def test_status_reports_whether_a_generation_provider_is_configured(
    platform_client, monkeypatch
):
    c = platform_client
    c.login_as("researcher")
    monkeypatch.setattr(
        legal_chat, "_provider", lambda: ("gemini-3.1-flash-lite", "test-key")
    )
    configured = c.get("/api/platform/legal/chat/status")
    assert configured.status_code == 200
    assert configured.json() == {
        "provider_configured": True,
        "model": "gemini-3.1-flash-lite",
        "free_tier_verified": False,
    }

    monkeypatch.setattr(legal_chat, "_provider", lambda: ("gemini-3.1-flash-lite", ""))
    unconfigured = c.get("/api/platform/legal/chat/status")
    assert unconfigured.status_code == 200
    assert unconfigured.json()["provider_configured"] is False
    assert unconfigured.json()["model"] is None
