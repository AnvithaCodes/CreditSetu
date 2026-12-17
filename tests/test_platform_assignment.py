"""A new applicant's enterprise must reach the review team, not sit invisible to staff."""
import uuid

from tests.conftest import PLATFORM_ENTERPRISE


def register(c, name="Fresh Textiles"):
    c.login_as("applicant")
    payload = {**PLATFORM_ENTERPRISE, "name": name, "established": "2020-01-01", "registration": "NEW-001"}
    r = c.post("/api/platform/enterprises", json=payload)
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


def apply(c, enterprise_id):
    r = c.post("/api/platform/workflows", json={
        "enterprise_id": enterprise_id, "title": "Working capital", "requested_amount": "90000.00",
        "tenure_months": 12, "submission_key": str(uuid.uuid4())})
    assert r.status_code == 201, r.text
    return r.json()


def names(c, key):
    c.login_as(key)
    return {e["name"] for e in c.get("/api/platform/enterprises").json()}


def test_a_new_enterprise_is_hidden_from_staff_until_it_applies(platform_client):
    register(platform_client)
    assert "Fresh Textiles" not in names(platform_client, "officer")
    assert "Fresh Textiles" not in names(platform_client, "supervisor")


def test_applying_gives_the_review_team_access_and_audits_it(platform_client):
    eid = register(platform_client)
    apply(platform_client, eid)
    for key in ("officer", "supervisor", "compliance", "admin"):
        assert "Fresh Textiles" in names(platform_client, key), key
    platform_client.login_as("officer")
    assert platform_client.get("/api/platform/workflows", params={"enterprise_id": eid}).status_code == 200
    platform_client.login_as("admin")
    audit = platform_client.get(f"/api/platform/enterprises/{eid}/audit").json()
    assert sum(1 for row in audit if row["action"] == "assigned") >= 3


def test_applying_twice_does_not_duplicate_assignments_and_other_staff_stay_out(platform_client):
    eid = register(platform_client)
    apply(platform_client, eid)
    apply(platform_client, eid)
    platform_client.login_as("admin")
    members = platform_client.get(f"/api/platform/enterprises/{eid}/members").json()
    assert len(members) == len({m["id"] for m in members})
    assert "Fresh Textiles" not in names(platform_client, "applicant2")
