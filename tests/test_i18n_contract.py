"""i18n contract: explanations and recourse carry stable keys + params alongside
the English text, so the frontend can render any locale without parsing prose."""
import pytest

from src.explain import explain
from src.recourse_engine import FOUND, find_recourse


def _row(fitted, i=0):
    r = fitted.test_df.iloc[i]
    return {f: float(r[f]) for f in fitted.model.features}


def test_contributions_carry_reason_key_and_params(fitted):
    ex = explain(fitted.model, _row(fitted))
    assert ex["contributions"]
    for c in ex["contributions"]:
        assert c["reason_key"].startswith("reason.")
        assert c["reason_key"].endswith(".helps") or c["reason_key"].endswith(".hurts")
        assert "value" in c["params"]
        assert c["reason"]  # English text kept for back-compat


def test_reason_key_matches_effect(fitted):
    ex = explain(fitted.model, _row(fitted))
    for c in ex["contributions"]:
        suffix = "helps" if c["effect"] == "raises" else "hurts"
        assert c["reason_key"].endswith(suffix)


def test_found_recourse_changes_carry_action_key_and_from_to(fitted):
    rejected = fitted.test_df[fitted.test_df["approved"] == 0]
    for _, r in rejected.head(40).iterrows():
        x = {f: float(r[f]) for f in fitted.model.features}
        res = find_recourse(fitted.model, x, fitted.approve_threshold)
        if res["status"] != FOUND:
            continue
        assert res["changes"]
        for c in res["changes"]:
            assert c["action_key"] == f"action.{c['feature']}"
            assert c["params"]["from"] == pytest.approx(c["current"])
            assert c["params"]["to"] == pytest.approx(c["suggested"])
            assert c["plain_text"]  # English text kept for back-compat
        return
    pytest.skip("no FOUND recourse in sample")
