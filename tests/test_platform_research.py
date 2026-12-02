"""A researcher can use every read-only research page without a Platform workspace profile.

The researcher navigation intentionally has no operational workspace links. This test drives
the API routes those pages call under ``READ_ONLY=1`` and asserts none of them answers 403 or
503, including the stateless POST routes that the read-only allow-list names explicitly.
"""
from __future__ import annotations

import json

import joblib

ASSESSMENT_FEATURES = {
    "recharge_interval_cv": 0.21,
    "transaction_frequency": 24.0,
    "transaction_amount_stability": 0.44,
    "inventory_turnover_sim": 7.2,
    "digital_engagement_score": 0.63,
    "loan_amount_requested": 150000.0,
    "business_vintage_months": 92.0,
    "age": 41.0,
}

EXPLORE_BODY = {
    "features": ASSESSMENT_FEATURES,
    "name": "Researcher surface",
    "x": "transaction_frequency",
    "y": "recharge_interval_cv",
    "resolution": 5,
}
FEATURE_SPACE_BODY = dict(ASSESSMENT_FEATURES)


def _fake_release(tmp_path, monkeypatch, bundle):
    from src.platform_app import scoring

    joblib.dump(bundle, tmp_path / "model.joblib")
    scoring.get_service.cache_clear()
    card = {
        "schema": 1,
        "name": "Test frozen Platform model",
        "intended_use": "Test only.",
    }
    results = {
        "meta": {"quick": True, "source": "test"},
        "primary": {},
        "C": {},
        "D": {},
    }
    (tmp_path / "model_card.json").write_text(json.dumps(card), encoding="utf-8")
    (tmp_path / "results.json").write_text(json.dumps(results), encoding="utf-8")
    monkeypatch.setattr(scoring, "RELEASE", tmp_path)
    return results


def test_researcher_can_read_every_navigation_target(platform_client, tmp_path, monkeypatch):
    c = platform_client
    results = _fake_release(tmp_path, monkeypatch, c.service.bundle)
    monkeypatch.setenv("READ_ONLY", "1")
    c.login_as("researcher")

    assert c.get("/api/platform/auth/me").json()["role"] == "researcher"

    documents = c.get("/api/platform/legal/chat/documents")
    assert documents.status_code == 200, documents.text
    assert len(documents.json()) == 9
    assert c.get("/api/platform/legal/chat/status").status_code == 200

    published = c.get("/api/platform/research/results")
    assert published.status_code == 200, published.text
    assert published.json()["meta"]["source"] == results["meta"]["source"]

    samples = c.get("/api/platform/samples")
    assert samples.status_code == 200, samples.text
    assert samples.json()

    card = c.get("/api/platform/model-card")
    assert card.status_code == 200, card.text
    assert card.json()["name"] == "Test frozen Platform model"

    lab = c.get("/api/platform/model-lab")
    assert lab.status_code == 200, lab.text
    assert lab.json()["model_version"]
    assert lab.json()["samples"]

    feed = c.get("/api/platform/newsroom/feed")
    assert feed.status_code == 200, feed.text
    assert "entries" in feed.json()
    assert c.get("/api/platform/indicators").status_code == 200

    tables = c.get("/api/platform/admin/tables")
    assert tables.status_code == 200, tables.text
    assert {"enterprises", "transactions", "workflows"} <= {
        row["id"] for row in tables.json()
    }
    listing = c.get("/api/platform/admin/tables/enterprises")
    assert listing.status_code == 200, listing.text
    assert listing.json()["rows"]

    # These two POSTs are stateless model exploration and are allow-listed in READ_ONLY.
    surface = c.post("/api/platform/observatory/explore", json=EXPLORE_BODY)
    assert surface.status_code == 200, surface.text
    assert surface.json()["candidates"]
    assert surface.json()["enterprise_id"] == 0

    space = c.post("/api/platform/feature-space", json=FEATURE_SPACE_BODY)
    assert space.status_code == 200, space.text
    assert space.json()["points"]
    assert len(space.json()["profile"]["coordinates"]) == 3


def test_researcher_can_ask_the_read_only_regulatory_chat(platform_client, monkeypatch):
    c = platform_client
    monkeypatch.setenv("READ_ONLY", "1")
    c.login_as("researcher")
    response = c.post(
        "/api/platform/legal/chat/ask",
        json={
            "question": "What does the digital lending direction say about consent?",
            "as_of": "2026-11-01",
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["conversation_id"] is None
    assert response.json()["answer"]["evidence"] or response.json()["answer"]["mode"] == "no-evidence"
