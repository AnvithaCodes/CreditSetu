"""The published role matrix must match what the server really enforces."""
import pytest

from src.platform_app import intelligence, newsroom
from src.platform_app.roles import CAPABILITIES, PROFILES, can

ROLES = ["applicant", "officer", "supervisor", "compliance", "admin"]


@pytest.fixture(autouse=True)
def quiet_worker(monkeypatch):
    monkeypatch.setattr(newsroom, "execute_refresh", lambda job_id: None)


def test_every_capability_names_known_roles_and_every_role_has_a_profile():
    assert set(PROFILES) == set(ROLES)
    for item in CAPABILITIES:
        assert set(item["roles"]) <= set(ROLES)


def test_matrix_endpoint_returns_the_signed_in_role(platform_client):
    platform_client.login_as("compliance")
    body = platform_client.get("/api/platform/roles").json()
    assert body["you"] == "compliance" and body["capabilities"] and body["profiles"]["compliance"]["label"]


def allowed(status):
    return status not in (401, 403)


def probe_refresh(c):
    return c.post("/api/platform/newsroom/refresh").status_code


def probe_publish_policy(c):
    return c.post("/api/platform/policies", json={
        "name": "Probe policy " + c.cookies.get("probe", "x"), "version": "1", "description": "Probe policy description text",
        "effective_on": "2026-01-01"}).status_code


def probe_manage_staff(c):
    return c.get("/api/platform/auth/staff").status_code


def probe_assign_staff(c):
    return c.post(f"/api/platform/enterprises/{c.enterprise_id}/members", json={"user_id": c.profile_id("officer")}).status_code


def probe_review_grievance(c):
    c.login_as("applicant")
    row = c.post(f"/api/platform/enterprises/{c.enterprise_id}/grievances",
                 json={"subject": "Probe subject", "detail": "Probe detail text"}).json()
    return row


PROBES = {
    "refresh_sources": probe_refresh,
    "publish_policies": probe_publish_policy,
    "manage_staff": probe_manage_staff,
    "assign_staff": probe_assign_staff,
}


@pytest.mark.parametrize("capability", sorted(PROBES))
@pytest.mark.parametrize("role", ROLES)
def test_server_agrees_with_the_matrix(platform_client, capability, role):
    platform_client.login_as(role)
    if capability == "publish_policies":
        platform_client.cookies.set("probe", role)
    status = PROBES[capability](platform_client)
    assert allowed(status) == can(role, capability), (role, capability, status)


@pytest.mark.parametrize("role", ROLES)
def test_grievance_review_agrees_with_the_matrix(platform_client, role):
    row = probe_review_grievance(platform_client)
    platform_client.login_as(role)
    r = platform_client.put(
        f"/api/platform/enterprises/{platform_client.enterprise_id}/grievances/{row['id']}/review",
        json={"version": row["version"], "status": "under_review", "resolution": "Probe response text"})
    assert allowed(r.status_code) == can(role, "review_grievances"), (role, r.status_code)
