"""Slice 19: research lab -- claim strands and code locations, the stated drift-alert limit,
and provenance read from the results file."""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src import config
from src.api.main import app
from src.claims import CLAIMS, STRANDS, strand_of

ROOT = Path(config.PROJECT_ROOT)


@pytest.fixture()
def outputs(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "OUTPUTS_DIR", tmp_path)
    return tmp_path


RESULTS = {
    "meta": {"quick": False, "n": 20000, "signal_strength": "medium", "started": "2026-11-25 18:42:34",
             "runtime_s": 12.5, "generator_preset": {"window_days": 1460, "temporal_drift": 0.125,
                                                     "seasonality": 0.15, "covariate_drift": 0.075}},
    "primary": {}, "B": {"primary_seed": 42},
    "C": {"by_scenario": {"3": {"seeds": [2003, 2013]}}},
    "D": {"seeds": [1000, 1001]},
    "M": {"3": {"seeds": [{"seed": 5003}, {"seed": 5013}]}},
    "R": {"seeds": [0, 1], "datasets": {"german": {"n": 1000, "source": "Statlog German credit"}}},
}


def test_every_claim_has_a_strand_and_points_at_its_check():
    from src.claims import evaluate_claims
    rows = evaluate_claims(RESULTS)      # a missing result is MISSING, the location still holds
    assert len(rows) == len(CLAIMS) == 34
    for row in rows:
        assert row["strand"] in STRANDS
        code = row["code"]
        lines = (ROOT / code["file"]).read_text(encoding="utf-8").splitlines()
        assert lines[code["line"] - 1].startswith(f"def {code['function']}(")
        assert code["source"].startswith(f"def {code['function']}(")


@pytest.mark.parametrize("section, strand", [
    ("A", "A"), ("B / RQ1", "B"), ("B / drift", "B"), ("C / RQ4", "C"), ("D / RQ5", "D"),
    ("E", "E"), ("M", "M"), ("Real data", "R"), ("F11", "X"), ("Cross-regime", "X")])
def test_strand_mapping(section, strand):
    assert strand_of(section) == strand


def test_results_carry_the_stated_drift_limit(outputs, monkeypatch, client):
    client.login_as("researcher")
    (outputs / "results.json").write_text(json.dumps(RESULTS))
    monkeypatch.setattr(config, "DRIFT_ALERT_GAP", 0.03)
    body = client.get("/api/research/results").json()
    assert body["monitoring"]["calibration_gap_limit"] == 0.03
    assert "exceeds the limit" in body["monitoring"]["rule"]
    assert body["meta"]["n"] == 20000                       # the results themselves untouched


def test_provenance_comes_from_the_results_file(outputs, client):
    client.login_as("researcher")
    (outputs / "results.json").write_text(json.dumps(RESULTS))
    p = client.get("/api/research/provenance").json()
    assert p["source"] == "full" and p["file"] == "results.json"
    assert p["generator"]["temporal_drift"] == 0.125 and p["signal_strength"] == "medium"
    assert p["seeds"] == {
        "B · calibration (primary seed)": [42],
        "C · recourse, scenario 3": [2003, 2013],
        "D · fairness oracle": [1000, 1001],
        "M · mitigation, scenario 3": [5003, 5013],
        "R · real data": [0, 1],
    }
    assert p["real_datasets"] == [{"name": "german", "n": 1000, "source": "Statlog German credit"}]
    assert "Synthetic data" in p["synthetic_label"]
