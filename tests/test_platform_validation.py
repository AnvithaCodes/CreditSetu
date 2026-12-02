"""Business rules for the Platform financial registry and analytics.

The API keeps money in ``Decimal`` and validates at the boundary: future postings, reversed
obligation dates, transfers that cross the business/personal boundary and duplicate ledger
rows are rejected before anything is stored.
"""
import uuid

import pytest

ENTERPRISE = {
    "name": "Rules Store",
    "category": "Retail",
    "sector": "Food & grocery",
    "structure": "Proprietorship",
    "established": "2018-06-01",
    "employee_count": 3,
    "state": "Maharashtra",
    "district": "Mumbai Suburban",
    "pin": "400058",
    "address": "9 Market Road",
    "registration": "RULES-1",
    "udyam": "UDYAM-MH-18-0000010",
    "gst_status": "registered",
    "revenue_source": "Sales",
    "operating_model": "hybrid",
    "seasonal": False,
    "description": "Rules test enterprise.",
}

ACCOUNT = {
    "name": "Current account",
    "institution": "Test Bank",
    "category": "bank",
    "purpose": "business",
    "opening_balance": "75000.00",
    "opening_date": "2026-04-01",
    "active": True,
}

FEATURES = {
    "recharge_interval_cv": 0.21,
    "transaction_frequency": 24.0,
    "transaction_amount_stability": 0.44,
    "inventory_turnover_sim": 7.2,
    "digital_engagement_score": 0.63,
    "loan_amount_requested": 150000.0,
    "business_vintage_months": 92.0,
    "age": 41.0,
}


def account(c, key="applicant", enterprise_id=None, **overrides):
    c.login_as(key)
    response = c.post(
        f"/api/platform/enterprises/{enterprise_id or c.enterprise_id}/accounts",
        json={**ACCOUNT, **overrides},
    )
    assert response.status_code == 201, response.text
    return response.json()


def transaction(account_id, **overrides):
    body = {
        "posted_on": "2026-05-01",
        "account_id": account_id,
        "kind": "income",
        "category": "Sales",
        "amount": "1000.00",
        "counterparty": "Customer",
        "method": "upi",
        "description": "Counter sale",
        "recurring": False,
        "reconciled": False,
    }
    body.update(overrides)
    return body


def test_enterprise_field_validation(platform_client):
    c = platform_client
    c.login_as("applicant")
    invalid_pin = c.post(
        "/api/platform/enterprises", json={**ENTERPRISE, "pin": "012345"}
    )
    assert invalid_pin.status_code == 422
    future = c.post(
        "/api/platform/enterprises", json={**ENTERPRISE, "established": "2999-01-01"}
    )
    assert future.status_code == 422
    valid = c.post("/api/platform/enterprises", json=ENTERPRISE)
    assert valid.status_code == 201, valid.text
    assert valid.json()["pin"] == "400058"
    # Only the owner (or an administrator) may edit the profile.
    c.login_as("officer")
    assert c.put(
        f"/api/platform/enterprises/{c.enterprise_id}",
        json={**ENTERPRISE, "name": "Officer rename"},
    ).status_code == 403
    c.login_as("admin")
    edited = c.put(
        f"/api/platform/enterprises/{c.enterprise_id}",
        json={**ENTERPRISE, "name": "Administrator rename"},
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["name"] == "Administrator rename"


def test_transaction_business_rules(platform_client):
    c = platform_client
    business = account(c)
    personal = account(
        c, name="Personal account", purpose="personal", opening_balance="0.00"
    )
    path = f"/api/platform/enterprises/{c.enterprise_id}/transactions"
    c.login_as("applicant")

    assert c.post(path, json=transaction(business["id"], posted_on="2999-01-01")).status_code == 422
    assert c.post(
        path, json=transaction(business["id"], kind="transfer")
    ).status_code == 422
    assert c.post(
        path, json=transaction(business["id"], posted_on="2026-03-01")
    ).status_code == 422
    assert c.post(
        path, json=transaction(business["id"], amount="0.00")
    ).status_code == 422
    assert c.post(
        path,
        json=transaction(
            business["id"],
            kind="transfer",
            destination_account_id=personal["id"],
        ),
    ).status_code == 422

    created = c.post(path, json=transaction(business["id"]))
    assert created.status_code == 201, created.text
    row = created.json()
    assert row["amount"] == 1000.0
    assert len(row["fingerprint"]) == 64
    # The same economic entry cannot be posted twice.
    assert c.post(path, json=transaction(business["id"])).status_code == 409


def test_invoice_and_repayment_business_rules(platform_client):
    c = platform_client
    enterprise_id = c.enterprise_id
    c.login_as("applicant")
    invoice = {
        "reference": "INV-1",
        "counterparty": "Supplier",
        "issued_on": "2026-04-01",
        "due_on": "2026-05-01",
        "amount": "10000.00",
        "paid_amount": "1000.00",
        "description": "Stock purchase",
    }
    path = f"/api/platform/enterprises/{enterprise_id}/invoices"
    assert c.post(path, json={**invoice, "due_on": "2026-03-01"}).status_code == 422
    assert c.post(path, json={**invoice, "paid_amount": "20000.00"}).status_code == 422
    assert c.post(path, json=invoice).status_code == 201
    assert c.post(path, json=invoice).status_code == 409

    loan = {
        "name": "Working capital loan",
        "principal": "150000.00",
        "annual_rate": "12.500",
        "months": 18,
        "first_due": "2026-09-01",
    }
    c.login_as("officer")
    created = c.post(
        f"/api/platform/enterprises/{enterprise_id}/loan-accounts", json=loan
    )
    assert created.status_code == 201, created.text
    loan_id = created.json()["id"]
    repayment = {
        "loan_id": loan_id,
        "amount": "10000.00",
        "paid_on": "2026-09-05",
        "reference": "REPAY-1",
    }
    repay_path = f"/api/platform/enterprises/{enterprise_id}/repayments"
    assert c.post(repay_path, json={**repayment, "paid_on": "2999-01-01"}).status_code == 422
    assert c.post(repay_path, json=repayment).status_code == 201
    assert c.post(repay_path, json=repayment).status_code == 409
    assert c.post(
        repay_path, json={**repayment, "loan_id": 999999, "reference": "REPAY-2"}
    ).status_code == 404


def test_assessment_and_simulation(platform_client):
    c = platform_client
    enterprise_id = c.enterprise_id
    c.login_as("applicant")
    assessment_path = f"/api/platform/enterprises/{enterprise_id}/assessments"
    body = {
        "features": FEATURES,
        "sample_label": "Validation assessment",
        "input_sources": {"transaction_frequency": "manual_entry"},
    }
    created = c.post(assessment_path, json=body)
    assert created.status_code == 201, created.text
    assessment = created.json()
    assert 0 <= assessment["result"]["probability"] <= 1
    assert assessment["result"]["model_version"]
    unknown = c.post(
        assessment_path,
        json={**body, "input_sources": {"not_a_feature": "manual_entry"}},
    )
    assert unknown.status_code == 422

    simulated = c.post(
        f"/api/platform/enterprises/{enterprise_id}/simulations",
        json={
            "name": "Rate stress",
            "amount": "100000.00",
            "annual_rate": "12.000",
            "months": 12,
            "monthly_income": "50000.00",
            "monthly_expense": "30000.00",
            "revenue_shock": "-0.20",
            "expense_shock": "0.10",
            "investment_cost": "0.00",
            "incremental_monthly_income": "0.00",
            "incremental_monthly_expense": "0.00",
        },
    )
    assert simulated.status_code == 201, simulated.text
    assert len(simulated.json()["result"]["schedule"]) == 12
    assert c.post(
        f"/api/platform/enterprises/{enterprise_id}/simulations",
        json={
            "name": "Bad amount",
            "amount": "-1.00",
            "annual_rate": "12.000",
            "months": 12,
            "monthly_income": "50000.00",
            "monthly_expense": "30000.00",
        },
    ).status_code == 422


def test_record_updates_are_optimistically_fenced(platform_client):
    c = platform_client
    business = account(c)
    path = f"/api/platform/enterprises/{c.enterprise_id}/accounts/{business['id']}"
    c.login_as("applicant")
    first = c.put(path, params={"version": 1}, json={**ACCOUNT, "name": "Renamed"})
    assert first.status_code == 200, first.text
    assert first.json()["version"] == 2
    # The old revision cannot be replayed.
    assert c.put(path, params={"version": 1}, json={**ACCOUNT, "name": "Replay"}).status_code == 409
    # Purpose and opening date are locked once ledger activity exists.
    tx = transaction(business["id"])
    assert c.post(
        f"/api/platform/enterprises/{c.enterprise_id}/transactions", json=tx
    ).status_code == 201
    assert c.put(
        path,
        params={"version": 2},
        json={**ACCOUNT, "name": "Renamed", "purpose": "personal"},
    ).status_code == 409


def test_csv_import_preview(platform_client):
    c = platform_client
    business = account(c)
    path = f"/api/platform/enterprises/{c.enterprise_id}/transactions/import"
    c.login_as("applicant")
    csv_text = (
        "posted_on,account_id,kind,amount,category\n"
        f"2026-05-02,{business['id']},income,500.00,Sales\n"
    )
    preview = c.post(path, json={"csv_text": csv_text, "preview": True})
    assert preview.status_code == 200, preview.text
    assert preview.json() == {"accepted": 1, "errors": [], "preview": True}

    missing = c.post(
        path, json={"csv_text": "posted_on,amount\n2026-05-02,500.00\n", "preview": True}
    )
    assert missing.status_code == 422
    duplicate_headers = c.post(
        path,
        json={
            "csv_text": "posted_on,account_id,kind,amount,category,category\n"
            f"2026-05-02,{business['id']},income,500.00,Sales,Sales\n",
            "preview": True,
        },
    )
    assert duplicate_headers.status_code == 422
    committed = c.post(path, json={"csv_text": csv_text, "preview": False})
    assert committed.status_code == 200, committed.text
    assert committed.json()["batch_id"]
    # A non-preview import reports row errors at once instead of committing a partial batch.
    assert c.post(path, json={"csv_text": csv_text, "preview": False}).status_code == 422


def test_cohorts_accept_fixed_members_or_a_filter(platform_client):
    c = platform_client
    c.login_as("applicant")
    path = "/api/platform/cohorts"
    assert c.post(
        path,
        json={
            "name": "Mixed cohort",
            "sector": "Retail",
            "enterprise_ids": [c.enterprise_id],
        },
    ).status_code == 422
    assert c.post(
        path,
        json={"name": "Duplicates", "enterprise_ids": [c.enterprise_id, c.enterprise_id]},
    ).status_code == 422
    created = c.post(path, json={"name": "Fixed cohort", "enterprise_ids": [c.enterprise_id]})
    assert created.status_code == 201, created.text
    cohort_id = created.json()["id"]
    stats = c.get(f"/api/platform/cohorts/{cohort_id}")
    assert stats.status_code == 200, stats.text
    assert stats.json()["count"] == 1
    # Another applicant cannot put someone else's enterprise into a cohort.
    c.login_as("applicant2")
    assert c.post(
        path,
        json={"name": "Borrowed cohort", "enterprise_ids": [c.enterprise_id]},
    ).status_code == 404


def test_submission_keys_are_uuid_shaped(platform_client):
    """The workflow submission key is a UUID at the API boundary, not an arbitrary string."""
    c = platform_client
    c.login_as("applicant")
    body = {
        "enterprise_id": c.enterprise_id,
        "title": "UUID check",
        "requested_amount": "1000.00",
        "tenure_months": 6,
        "submission_key": str(uuid.uuid4()),
    }
    assert c.post("/api/platform/workflows", json=body).status_code == 201
    assert c.post(
        "/api/platform/workflows", json={**body, "submission_key": "not-a-uuid"}
    ).status_code == 422
