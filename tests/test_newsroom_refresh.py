"""Who may refresh the official newsroom sources (POST /api/platform/newsroom/refresh)."""
import pytest

from src.platform_app import newsroom


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    # The refresh worker runs as a background task against the real feed and the app's own
    # database session; these tests cover who may start it, so the worker is a no-op here.
    monkeypatch.setattr(newsroom, "execute_refresh", lambda job_id: None)


def test_bank_staff_can_refresh_and_the_run_is_recorded(platform_client):
    platform_client.login_as("officer")
    r = platform_client.post("/api/platform/newsroom/refresh")
    assert r.status_code == 202, r.text
    assert r.json()["status"] == "running"
    jobs = platform_client.get("/api/platform/newsroom/source-health").json()["jobs"]
    assert jobs and jobs[0]["id"] == r.json()["id"]


def test_a_second_refresh_waits_for_the_cooldown(platform_client):
    platform_client.login_as("supervisor")
    assert platform_client.post("/api/platform/newsroom/refresh").status_code == 202
    assert platform_client.post("/api/platform/newsroom/refresh").status_code == 429


@pytest.mark.parametrize("role", ["applicant", "researcher"])
def test_applicants_and_researchers_cannot_refresh(platform_client, role):
    platform_client.login_as(role)
    assert platform_client.post("/api/platform/newsroom/refresh").status_code == 403
