"""The landing's "Our impact" counters come from the API, never from the page: decisions scored,
claims verified (every registered claim re-checked against the stored results) and the
ledger's live status."""
from src.api.routes import public
from tests.test_ledger import _raw, _seed


def _landing(client):
    client.login_as(None)
    r = client.get("/api/public/landing")
    assert r.status_code == 200
    return r.json()


def test_landing_reports_decisions_claims_and_a_valid_ledger(client, bundle):
    public._ledger_cache.clear()
    _seed(client, bundle, n=3)
    body = _landing(client)
    assert body["summary"]["total_scores"] == 3
    ledger = body["ledger"]
    assert ledger["valid"] is True
    assert ledger["chains"] >= 3                      # decisions, audit events, consent events
    assert ledger["rows"] >= 4                        # 3 scores + 1 override audit event
    claims = body["claims_summary"]
    if claims is not None:                            # needs a research results file
        assert isinstance(claims["total"], int) and claims["total"] > 0
        assert 0 <= claims["verified"] <= claims["total"]
        assert claims["source"] in {"full", "quick"}


def test_a_tampered_row_turns_the_ledger_status_invalid(client, bundle):
    _seed(client, bundle, n=3)
    _raw(client, "UPDATE score_logs SET calibrated_score = 0.99 WHERE id = 2")
    public._ledger_cache.clear()
    assert _landing(client)["ledger"]["valid"] is False


def test_the_ledger_walk_is_cached_briefly(client, bundle, monkeypatch):
    public._ledger_cache.clear()
    _seed(client, bundle, n=1)
    calls = []
    real = public.verify_table
    monkeypatch.setattr(public, "verify_table", lambda *a, **k: calls.append(1) or real(*a, **k))
    _landing(client)
    first = len(calls)
    _landing(client)
    assert first > 0 and len(calls) == first          # second request within the TTL: no re-walk
