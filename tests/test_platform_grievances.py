"""Grievance flow: the owner raises it, reviewers respond, everyone reads the outcome."""

BASE = "/api/platform/enterprises/{}/grievances"


def raise_one(client, subject="Loan decision unclear", detail="I was not told why the request was declined."):
    client.login_as("applicant")
    r = client.post(BASE.format(client.enterprise_id), json={"subject": subject, "detail": detail})
    assert r.status_code == 201, r.text
    return r.json()


def test_owner_raises_and_it_starts_open(platform_client):
    row = raise_one(platform_client)
    assert row["status"] == "open" and row["resolution"] == ""


def test_staff_cannot_raise_on_behalf_of_the_owner(platform_client):
    platform_client.login_as("compliance")
    r = platform_client.post(BASE.format(platform_client.enterprise_id), json={"subject": "Hello there", "detail": "x" * 12})
    assert r.status_code == 403


def test_officer_cannot_review_but_compliance_and_supervisor_can(platform_client):
    row = raise_one(platform_client)
    url = BASE.format(platform_client.enterprise_id) + f"/{row['id']}/review"
    body = {"version": row["version"], "status": "under_review", "resolution": "We are checking the file."}
    platform_client.login_as("officer")
    assert platform_client.put(url, json=body).status_code == 403
    platform_client.login_as("compliance")
    r = platform_client.put(url, json=body)
    assert r.status_code == 200, r.text
    platform_client.login_as("supervisor")
    row2 = [g for g in platform_client.get(BASE.format(platform_client.enterprise_id)).json() if g["id"] == row["id"]][0]
    assert row2["status"] == "under_review" and row2["version"] == row["version"] + 1


def test_applicant_reads_the_response_and_a_resolved_request_is_final(platform_client):
    row = raise_one(platform_client)
    url = BASE.format(platform_client.enterprise_id) + f"/{row['id']}/review"
    platform_client.login_as("compliance")
    ok = platform_client.put(url, json={"version": row["version"], "status": "resolved",
                                        "resolution": "The decision letter has been re-issued."})
    assert ok.status_code == 200, ok.text
    platform_client.login_as("applicant")
    mine = platform_client.get(BASE.format(platform_client.enterprise_id)).json()[0]
    assert mine["status"] == "resolved" and "re-issued" in mine["resolution"]
    platform_client.login_as("compliance")
    again = platform_client.put(url, json={"version": mine["version"], "status": "under_review",
                                           "resolution": "Reopening the request now."})
    assert again.status_code == 409


def test_stale_version_is_a_conflict_not_a_silent_overwrite(platform_client):
    row = raise_one(platform_client)
    url = BASE.format(platform_client.enterprise_id) + f"/{row['id']}/review"
    platform_client.login_as("compliance")
    platform_client.put(url, json={"version": row["version"], "status": "under_review", "resolution": "First response here."})
    stale = platform_client.put(url, json={"version": row["version"], "status": "under_review", "resolution": "Second response here."})
    assert stale.status_code == 409


def test_another_applicant_cannot_see_the_request(platform_client):
    raise_one(platform_client)
    platform_client.login_as("applicant2")
    assert platform_client.get(BASE.format(platform_client.enterprise_id)).status_code == 404
