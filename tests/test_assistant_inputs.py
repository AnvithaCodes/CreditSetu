"""The assistant knows the applicant's own application inputs, including the loan amount
requested (it used to answer that no loan amount existed)."""
from src.assistant import llm as llm_mod
from src.assistant.lite import _normalise, INTENT_WORDS
from src.assistant.safety import rate_limiter
from src.assistant.tools import format_feature_value
from src.assistant.verifier import verify_answer_numbers
from tests.test_assistant import _parse_sse, _seed_app


def _offline(monkeypatch):
    llm_mod.set_llm_client(None)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)


def test_offline_answer_quotes_the_loan_amount_requested(client, bundle, monkeypatch):
    rate_limiter.reset()
    aid = _seed_app(client, bundle, reference="LOAN-ASK")
    loan = client.get(f"/api/applicants/{aid}").json()["features"]["loan_amount_requested"]
    prev = llm_mod._override_client
    try:
        _offline(monkeypatch)
        r = client.post("/api/assistant/chat", json={"message": "How much loan did I ask for?", "language": "en"})
        assert r.status_code == 200
        done = [d for ev, d in _parse_sse(r.text) if ev == "done"][0]
        assert format_feature_value("loan_amount_requested", loan) in done["content"]
        assert "Transaction frequency" in done["content"]
        assert "no loan amount" not in done["content"].lower()
    finally:
        llm_mod.set_llm_client(prev)


def test_the_result_tool_carries_the_inputs_so_a_model_can_quote_them(client, bundle, monkeypatch):
    rate_limiter.reset()
    _seed_app(client, bundle, reference="LOAN-TOOL")
    prev = llm_mod._override_client
    try:
        _offline(monkeypatch)
        r = client.post("/api/assistant/chat", json={"message": "what are my application details", "language": "en"})
        done = [d for ev, d in _parse_sse(r.text) if ev == "done"][0]
        assert "Your application asked for a loan of ₹" in done["content"]
    finally:
        llm_mod.set_llm_client(prev)


def test_a_model_answer_quoting_the_loan_amount_passes_the_number_check():
    tool = {"application_inputs": [{"feature": "loan_amount_requested", "label": "Loan amount requested",
                                     "value": 55000.0, "display": "₹55,000"}]}
    ok, bad = verify_answer_numbers("You applied for a loan of ₹55,000.", [("get_my_result", tool)])
    assert ok, bad


def test_loan_questions_route_to_the_inputs_but_what_if_keeps_its_tool():
    assert any(w in _normalise("How much loan did I ask for?") for w in INTENT_WORDS["inputs"])
    assert any(w in _normalise("kitna loan maanga maine") for w in INTENT_WORDS["inputs"])
    assert any(w in _normalise("what if I change my loan amount") for w in INTENT_WORDS["whatif"])
