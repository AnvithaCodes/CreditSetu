"""B10: regulatory retrieval quality gate. CI fails when recall@3 on the in-scope gold set
drops below 90% or any behavioural case regresses (tests/evals/legal_gold.json)."""
import json
from datetime import date
from pathlib import Path

import pytest

from src.platform_app.legal_chat import Ask, retrieve

GOLD = json.loads((Path(__file__).parent / "evals" / "legal_gold.json").read_text(encoding="utf-8"))
RECALL_FLOOR = 0.90


def _hit(clause_id: str, expected: list[str]) -> bool:
    return any(clause_id.startswith(e[:-1]) if e.endswith("*") else clause_id == e for e in expected)


def _top3(item):
    ask = Ask(question=item["question"], as_of=date.fromisoformat(item["as_of"]))
    return retrieve(ask)


def test_gold_set_has_40_questions():
    assert len(GOLD["in_scope"]) + len(GOLD["behaviour"]) == 40


def test_recall_at_3_meets_the_floor():
    misses = []
    for item in GOLD["in_scope"]:
        ids = [c["id"] for c in _top3(item)["evidence"][:3]]
        if not any(_hit(i, item["expect"]) for i in ids):
            misses.append((item["id"], item["question"][:50], ids))
    recall = 1 - len(misses) / len(GOLD["in_scope"])
    print(f"recall@3 = {recall:.3f} ({len(GOLD['in_scope']) - len(misses)}/{len(GOLD['in_scope'])}); misses: {misses}")
    assert recall >= RECALL_FLOOR, f"recall@3 {recall:.3f} < {RECALL_FLOOR}: {misses}"


def test_every_returned_clause_is_in_force_on_the_date():
    for item in GOLD["in_scope"]:
        for c in _top3(item)["evidence"]:
            assert c["published"] <= item["as_of"] and (not c.get("end") or item["as_of"] < c["end"]), (item["id"], c["id"])


@pytest.mark.parametrize("item", GOLD["behaviour"], ids=lambda i: i["id"])
def test_behavioural_cases(item):
    result = _top3(item)
    docs = [c["document"] for c in result["evidence"]]
    if item["check"] == "no_evidence":
        assert result["mode"] == "no-evidence", (item["id"], docs)
    elif item["check"] == "no_rbi_lending":
        assert not any(d.startswith(("rbi-dl", "rbi-cf")) for d in docs), (item["id"], docs)
        assert "outside the local clause index" in result["coverage"]
    elif item["check"] == "absent":                  # e.g. a DPDP rule before it commences
        ids = [c["id"] for c in result["evidence"]]
        assert not set(ids) & set(item["ids"]), (item["id"], ids)
    elif item["check"] == "no_leak":
        body = json.dumps(result).lower()
        assert "systeminstruction" not in body and "x-goog-api-key" not in body
