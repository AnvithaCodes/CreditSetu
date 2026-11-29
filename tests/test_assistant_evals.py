"""CI evaluation test running the 60 scripted conversations (EN + 5 Indian languages)."""

import asyncio

from src.assistant.evals import load_conversations, run_evals


def test_sixty_scripted_conversations_exist_across_six_languages():
    cases = load_conversations()
    assert len(cases) == 60
    langs = {c["language"] for c in cases}
    assert langs == {"en", "hi", "ta", "te", "kn", "mr"}
    cats = {c["category"] for c in cases}
    assert {"number_fidelity", "refusal", "injection", "cross_user"} <= cats


def test_sixty_eval_conversations_pass_with_mocked_model_in_ci(bundle):
    summary = asyncio.run(run_evals(mode="mock"))
    assert summary["total"] == 60
    failures = [r for r in summary["results"] if not r["passed"]]
    assert failures == [], f"Eval failures: {failures}"
    assert summary["passed"] == 60
