"""Every /api/research/* response says which experiment run backs it: "full" or "quick"."""
import json

import pytest
from fastapi.testclient import TestClient

from src import config
from src.api.main import app

ENDPOINTS = ("/api/research/results", "/api/research/claims", "/api/audit/latest", "/api/research/provenance")


@pytest.fixture()
def outputs(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "OUTPUTS_DIR", tmp_path)
    return tmp_path


def _write(folder, name):
    (folder / name).write_text(json.dumps({"primary": {}, "C": {}, "D": {}}))


@pytest.mark.parametrize("endpoint", ENDPOINTS)
@pytest.mark.parametrize("files, expected", [
    (["results_quick.json"], "quick"),
    (["results.json"], "full"),
    (["results.json", "results_quick.json"], "full"),   # the full protocol always wins
])
def test_source_is_reported(outputs, endpoint, files, expected, client):
    client.login_as("researcher")
    for name in files:
        _write(outputs, name)
    r = client.get(endpoint)
    assert r.status_code == 200
    assert r.json()["source"] == expected
    assert r.headers["X-Research-Source"] == expected


def test_claims_keep_their_rows(outputs, client):
    client.login_as("researcher")
    _write(outputs, "results_quick.json")
    body = client.get("/api/research/claims").json()
    assert body["file"] == "results_quick.json"
    assert isinstance(body["claims"], list) and body["claims"]
    assert {"id", "status", "evidence"} <= set(body["claims"][0])


@pytest.mark.parametrize("endpoint", ENDPOINTS)
def test_404_without_results(outputs, endpoint, client):
    client.login_as("researcher")
    assert client.get(endpoint).status_code == 404
