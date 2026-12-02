"""B1: applicants cannot score self-chosen inputs; staff scoring is unchanged and persisted."""
import pytest

CONSENT = {"consent": {"decision": True, "human_review": True, "research": False}}


def _features(bundle):
    return dict(bundle.samples[0]["features"])


@pytest.mark.parametrize("key", ["applicant", "researcher"])
def test_non_staff_cannot_score(client, bundle, key):
    client.login_as(key)
    r = client.post("/api/score", json={"reference": "SELF", "features": _features(bundle)})
    assert r.status_code == 403
    client.login_as("officer")
    refs = [a["reference"] for a in client.get("/api/applicants", params={"limit": 500}).json()]
    assert "SELF" not in refs, "a refused score must not create an application"


def test_signed_out_cannot_score(client, bundle):
    client.login_as(None)
    assert client.post("/api/score", json={"features": _features(bundle)}).status_code == 401


def test_officer_scoring_is_unchanged_and_persisted(client, bundle):
    client.login_as("officer")
    r = client.post("/api/score", json={"reference": "OFF-1", "features": _features(bundle)})
    assert r.status_code == 200
    body = r.json()
    assert 0.0 <= body["probability"] <= 1.0 and body["decision"] in {"APPROVE", "REFER", "REJECT"}
    listed = {a["reference"]: a for a in client.get("/api/applicants", params={"limit": 500}).json()}
    assert listed["OFF-1"]["applicant_id"] == body["applicant_id"]
    detail = client.get(f"/api/applicants/{body['applicant_id']}").json()
    assert len(detail["history"]) == 1
    assert detail["history"][-1]["probability"] == pytest.approx(body["probability"])
    assert client.get("/api/ledger/verify").json()["ok"] is True


@pytest.mark.parametrize("key", ["supervisor", "compliance", "admin"])
def test_governance_staff_can_score(platform_client, bundle, key):
    platform_client.login_as(key)
    r = platform_client.post("/api/score", json={"reference": f"GOV-{key}", "features": _features(bundle)})
    assert r.status_code == 200, r.text


def test_applicant_has_exactly_one_application_and_whatif_persists_nothing(client, bundle):
    client.login_as("applicant")
    first = client.post("/api/me/application", json=CONSENT)
    assert first.status_code == 201
    assert client.post("/api/me/application", json=CONSENT).status_code == 409
    before = client.get("/api/me/applicant").json()
    w = client.post("/api/whatif", json=_features(bundle))
    assert w.status_code == 200
    after = client.get("/api/me/applicant").json()
    assert after["applicant_id"] == before["applicant_id"] == first.json()["applicant_id"]
    client.login_as("officer")
    mine = [a for a in client.get("/api/applicants", params={"limit": 500}).json()
            if a["applicant_id"] == first.json()["applicant_id"]]
    assert len(mine) == 1 and mine[0]["n_scores"] == 1, "what-if must not add a score"
