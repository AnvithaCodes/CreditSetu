"""PMMY band boundaries (Ministry of Finance, PIB 29 Oct 2024): floor < amount <= ceiling."""
import pytest

from src.platform_app.intelligence import schemes


def matched(amount, repaid=False):
    return [rule["id"] for rule in schemes(amount, repaid) if rule["matches"]]


@pytest.mark.parametrize("amount, expected", [
    (1, ["shishu"]), (50_000, ["shishu"]), (50_001, ["kishor"]), (500_000, ["kishor"]),
    (500_001, ["tarun"]), (1_000_000, ["tarun"]),
])
def test_every_amount_falls_in_exactly_one_band(amount, expected):
    assert matched(amount) == expected and matched(amount, True) == expected


def test_tarun_plus_needs_a_repaid_tarun_loan():
    assert matched(1_000_001) == [] and matched(2_000_000) == []
    assert matched(1_000_001, True) == ["tarun-plus"] and matched(2_000_000, True) == ["tarun-plus"]
    reason = next(r for r in schemes(1_500_000, False) if r["id"] == "tarun-plus")["reason"]
    assert "repaid a previous Tarun" in reason


def test_above_the_highest_published_limit_matches_nothing_and_says_so():
    rules = schemes(2_000_001, True)
    assert not any(r["matches"] for r in rules) and all(r["above_published_limit"] for r in rules)
    assert all(r["reason"] for r in rules)


def test_the_source_is_the_ministry_of_finance_note():
    assert "PRID=2069170" in schemes(100)[0]["source"]
