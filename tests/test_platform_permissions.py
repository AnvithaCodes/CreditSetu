"""Platform permission boundaries and the role-by-endpoint access matrix.

Every route is reachable only through the signed-in desktop session; the Platform profile
then narrows what an account may do. These tests pin both the floor (a signed-in researcher
must not silently become a staff member) and the deliberate read-only exceptions that let a
researcher use the research pages without a 403.
"""
from datetime import date

import pytest

ALL_ROLES = {"admin", "supervisor", "compliance", "officer", "applicant", "researcher"}
PLATFORM_ROLES = ALL_ROLES - {"researcher"}

# GET endpoints that need no enterprise id. The value is the set of roles that must get 200.
READ_MATRIX = {
    "/api/platform/auth/me": ALL_ROLES,
    "/api/platform/legal/chat/documents": ALL_ROLES,
    "/api/platform/model-lab": ALL_ROLES,
    "/api/platform/enterprises": PLATFORM_ROLES,
    "/api/platform/policies": PLATFORM_ROLES,
    # Researchers may inspect every Platform table, but may not change one (see below).
    "/api/platform/admin/tables": {"admin", "researcher"},
}

LOAN = {
    "name": "Working capital",
    "principal": "150000.00",
    "annual_rate": "12.500",
    "months": 18,
    "first_due": "2026-09-01",
}


@pytest.mark.parametrize("path", sorted(READ_MATRIX))
@pytest.mark.parametrize("role", sorted(ALL_ROLES))
def test_read_endpoint_role_matrix(platform_client, role, path):
    c = platform_client
    c.login_as(role)
    response = c.get(path)
    if role in READ_MATRIX[path]:
        assert response.status_code == 200, (role, path, response.status_code, response.text[:300])
    else:
        assert response.status_code == 403, (role, path, response.status_code, response.text[:300])


@pytest.mark.parametrize("role", sorted(PLATFORM_ROLES))
def test_scoped_read_endpoint_role_matrix(platform_client, role):
    c = platform_client
    c.login_as(role)
    enterprise_id = c.enterprise_id
    for path in (
        f"/api/platform/enterprises/{enterprise_id}",
        f"/api/platform/enterprises/{enterprise_id}/overview",
        f"/api/platform/enterprises/{enterprise_id}/accounts",
        f"/api/platform/workflows?enterprise_id={enterprise_id}",
    ):
        response = c.get(path)
        assert response.status_code == 200, (role, path, response.status_code, response.text[:300])


def test_researcher_cannot_use_operations_routes(platform_client):
    """The researcher navigation exposes only read-only research pages; the operational
    workspace routes must stay closed rather than returning a half-working page."""
    c = platform_client
    enterprise_id = c.enterprise_id
    c.login_as("researcher")
    for path in (
        f"/api/platform/enterprises/{enterprise_id}",
        f"/api/platform/enterprises/{enterprise_id}/overview",
        "/api/platform/workflows?enterprise_id=1",
        "/api/platform/policies",
        "/api/platform/legal/chat/conversations",
    ):
        assert c.get(path).status_code == 403, path
    response = c.post(
        "/api/platform/enterprises",
        json={**PLATFORM_ENTERPRISE_BODY, "name": "Researcher Store"},
    )
    assert response.status_code == 403


PLATFORM_ENTERPRISE_BODY = {
    "name": "Boundary Store",
    "category": "Retail",
    "sector": "Food & grocery",
    "structure": "Proprietorship",
    "established": "2019-04-01",
    "employee_count": 4,
    "state": "Maharashtra",
    "district": "Mumbai Suburban",
    "pin": "400058",
    "address": "1 Market Road",
    "registration": "BOUNDARY-1",
    "udyam": "UDYAM-MH-19-0000009",
    "gst_status": "registered",
    "revenue_source": "Sales",
    "operating_model": "hybrid",
    "seasonal": False,
    "description": "A boundary test enterprise.",
}


def test_only_applicants_register_enterprises(platform_client):
    c = platform_client
    for role in ("admin", "supervisor", "compliance", "officer", "researcher"):
        c.login_as(role)
        response = c.post("/api/platform/enterprises", json=PLATFORM_ENTERPRISE_BODY)
        assert response.status_code == 403, (role, response.text[:200])
    c.login_as("applicant")
    response = c.post("/api/platform/enterprises", json=PLATFORM_ENTERPRISE_BODY)
    assert response.status_code == 201, response.text
    assert response.json()["name"] == "Boundary Store"


def test_cross_enterprise_reads_are_not_found(platform_client):
    c = platform_client
    c.login_as("applicant2")
    enterprise_id = c.enterprise_id          # owned by the first applicant
    assert c.get(f"/api/platform/enterprises/{enterprise_id}").status_code == 404
    assert c.get(f"/api/platform/enterprises/{enterprise_id}/accounts").status_code == 404
    assert c.put(
        f"/api/platform/enterprises/{enterprise_id}",
        json={**PLATFORM_ENTERPRISE_BODY, "name": "Hijacked"},
    ).status_code == 404


def test_loan_accounts_repayments_are_staff_only(platform_client):
    """Regression: ``loan-accounts`` is an alias for ``loans`` and must be staff-only too."""
    c = platform_client
    enterprise_id = c.enterprise_id
    c.login_as("applicant")
    for collection in ("loan-accounts", "loans", "repayments"):
        response = c.post(
            f"/api/platform/enterprises/{enterprise_id}/{collection}", json=LOAN
        )
        assert response.status_code == 403, (collection, response.text[:200])

    c.login_as("officer")
    created = c.post(f"/api/platform/enterprises/{enterprise_id}/loan-accounts", json=LOAN)
    assert created.status_code == 201, created.text
    loan = created.json()
    repayment = {
        "loan_id": loan["id"],
        "amount": "10000.00",
        "paid_on": "2026-09-05",
        "reference": "BOUNDARY-REPAY-1",
    }
    assert c.post(
        f"/api/platform/enterprises/{enterprise_id}/repayments", json=repayment
    ).status_code == 201
    # Staff in a different role still passes; an applicant never does.
    c.login_as("compliance")
    assert c.post(
        f"/api/platform/enterprises/{enterprise_id}/loan-accounts",
        json={**LOAN, "name": "Compliance review loan"},
    ).status_code == 201


def test_only_admin_can_invite_staff(platform_client):
    c = platform_client
    body = {
        "email": "new.officer@creditsetu.local",
        "password": "NewOfficer-2026",
        "display_name": "New Officer",
        "employee_id": "OF-NEW",
        "role": "officer",
    }
    for role in ("supervisor", "compliance", "officer", "applicant", "researcher"):
        c.login_as(role)
        assert c.post("/api/platform/auth/staff", json=body).status_code == 403, role
    c.login_as("admin")
    response = c.post("/api/platform/auth/staff", json=body)
    assert response.status_code == 201, response.text
    assert response.json()["role"] == "officer"
    assert response.json()["employee_id"] == "OF-NEW"


def test_policy_versions_are_compliance_or_admin_only(platform_client):
    c = platform_client
    for index, role in enumerate(
        ("supervisor", "officer", "applicant", "researcher")
    ):
        c.login_as(role)
        response = c.post(
            "/api/platform/policies",
            json={
                "name": f"Denied policy {index}",
                "version": "1",
                "description": "A policy that this role may not publish.",
                "effective_on": "2026-01-01",
            },
        )
        assert response.status_code == 403, (role, response.text[:200])
    for role in ("compliance", "admin"):
        c.login_as(role)
        response = c.post(
            "/api/platform/policies",
            json={
                "name": f"Policy by {role}",
                "version": "1",
                "description": "A policy that this role may publish.",
                "effective_on": "2026-01-01",
            },
        )
        assert response.status_code == 201, (role, response.text[:200])


def test_workflow_writes_require_staff(platform_client):
    c = platform_client
    body = {
        "enterprise_id": c.enterprise_id,
        "title": "Permission boundary",
        "requested_amount": "50000.00",
        "tenure_months": 12,
        "purpose": "Stock",
        "financing_category": "working_capital",
        "justification": "Boundary test.",
        "repayment_source": "Sales",
        "allocations": [],
    }
    # A researcher has no workspace profile at all.
    c.login_as("researcher")
    assert c.post("/api/platform/workflows", json=body).status_code == 403
    # An applicant may submit an application for their own enterprise, but the response is
    # the applicant view: no internal tasks or staff discussion.
    c.login_as("applicant")
    created = c.post("/api/platform/workflows", json=body)
    assert created.status_code == 201, created.text
    assert created.json()["internal"] is False
    assert "tasks" not in created.json()
    workflow_id = created.json()["id"]
    assert c.patch(
        f"/api/platform/workflows/{workflow_id}",
        json={"version": 1, "op": "comment", "body": "Applicants cannot edit the DAG."},
    ).status_code == 403
    c.login_as("officer")
    assert c.patch(
        f"/api/platform/workflows/{workflow_id}",
        json={"version": 1, "op": "comment", "body": "Staff may comment on the review."},
    ).status_code == 200


def test_admin_actions_are_administrator_only(platform_client):
    c = platform_client
    c.login_as("admin")
    detail = c.get(
        f"/api/platform/admin/tables/enterprises/{c.enterprise_id}"
    ).json()
    action = {
        "action": "update",
        "revision": detail["revision"],
        "reason": "Boundary check for administrator-only writes.",
        "changes": {"name": "Admin rename"},
    }
    for role in ("officer", "supervisor", "compliance", "applicant", "researcher"):
        c.login_as(role)
        response = c.post(
            f"/api/platform/admin/tables/enterprises/{c.enterprise_id}/actions",
            json=action,
        )
        assert response.status_code == 403, (role, response.text[:200])


def test_legal_history_is_per_account(platform_client):
    c = platform_client
    c.login_as("applicant")
    response = c.post(
        "/api/platform/legal/chat/ask",
        json={"question": "What does the digital lending direction say about consent?", "as_of": "2026-11-01"},
    )
    assert response.status_code == 200, response.text
    conversation_id = response.json()["conversation_id"]
    assert conversation_id
    assert c.get(f"/api/platform/legal/chat/conversations/{conversation_id}").status_code == 200
    c.login_as("applicant2")
    assert c.get(f"/api/platform/legal/chat/conversations/{conversation_id}").status_code == 404
    assert c.delete(f"/api/platform/legal/chat/conversations/{conversation_id}").status_code == 404
