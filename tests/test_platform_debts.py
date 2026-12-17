"""A debt is tracked as a loan account: totals, schedule and repayments stay in step."""
import pytest

DEBT = {"name": "Canara Bank working-capital loan", "principal": "150000.00", "annual_rate": "11.5",
        "monthly_payment": "6800.00", "opened_on": "2025-08-01"}


def url(c, tail=""):
    return f"/api/platform/enterprises/{c.enterprise_id}{tail}"


def add_debt(c, **over):
    c.login_as("applicant")
    r = c.post(url(c, "/debts"), json={**DEBT, **over})
    assert r.status_code == 201, r.text
    return r.json()


def portfolio(c):
    return c.get(url(c, "/portfolio")).json()


def overview(c):
    for path in ("/overview", "/finance-summary", "/summary"):
        r = c.get(url(c, path))
        if r.status_code == 200 and "debt_outstanding" in r.json():
            return r.json()
    pytest.fail("overview endpoint not found")


def test_adding_a_debt_creates_a_linked_loan_account_at_once(platform_client):
    debt = add_debt(platform_client)
    assert debt["loan_id"]
    loans = platform_client.get(url(platform_client, "/loan-accounts")).json()
    loan = next(row for row in loans if row["id"] == debt["loan_id"])
    assert loan["principal"] == 150000 and loan["annual_rate"] == 11.5 and 24 <= loan["months"] <= 30
    row = portfolio(platform_client)["accounts"][0]
    assert row["source_debt_id"] == debt["id"] and row["overdue"] == 0
    assert row["outstanding_principal"] == 150000


def test_a_debt_with_no_payment_or_an_unpayable_one_has_no_schedule(platform_client):
    assert add_debt(platform_client, monthly_payment="0")["loan_id"] is None
    assert add_debt(platform_client, name="Interest only gap", monthly_payment="100.00")["loan_id"] is None
    assert portfolio(platform_client)["accounts"] == []


def test_owner_repayments_reduce_outstanding_everywhere(platform_client):
    debt = add_debt(platform_client)
    r = platform_client.post(url(platform_client, "/repayments"), json={
        "loan_id": debt["loan_id"], "amount": "6800.00", "paid_on": "2026-12-01", "reference": "UPI-1"})
    assert r.status_code == 201, r.text
    book = portfolio(platform_client)
    assert book["repayments_recorded"] == 6800
    assert 0 < book["outstanding_principal"] < 150000
    assert abs(overview(platform_client)["debt_outstanding"] - book["outstanding_principal"]) < 0.01


def test_owner_cannot_record_repayments_on_a_bank_loan_but_staff_can(platform_client):
    platform_client.login_as("officer")
    loan = platform_client.post(url(platform_client, "/loan-accounts"), json={
        "name": "Bank term loan", "principal": "100000", "annual_rate": "12", "months": 12, "first_due": "2026-10-01"})
    assert loan.status_code == 201, loan.text
    body = {"loan_id": loan.json()["id"], "amount": "5000", "paid_on": "2026-12-01", "reference": "R1"}
    platform_client.login_as("applicant")
    assert platform_client.post(url(platform_client, "/repayments"), json=body).status_code == 403
    platform_client.login_as("officer")
    assert platform_client.post(url(platform_client, "/repayments"), json=body).status_code == 201


def test_a_form_sends_the_loan_as_text_and_the_owner_is_still_allowed(platform_client):
    """Browser selects post "7", not 7: the owner check must read it like the schema does,
    and a bank loan stays staff-only however its id is written."""
    debt = add_debt(platform_client)
    body = {"loan_id": str(debt["loan_id"]), "amount": "6800", "paid_on": "2026-12-01", "reference": "UPI-DEMO-001"}
    assert platform_client.post(url(platform_client, "/repayments"), json=body).status_code == 201
    assert platform_client.post(url(platform_client, "/repayments"), json=body).status_code == 409
    platform_client.login_as("officer")
    bank = platform_client.post(url(platform_client, "/loan-accounts"), json={
        "name": "Bank term loan", "principal": "100000", "annual_rate": "12", "months": 12, "first_due": "2026-10-01"})
    platform_client.login_as("applicant")
    assert platform_client.post(url(platform_client, "/repayments"), json={
        **body, "loan_id": str(bank.json()["id"]), "reference": "R2"}).status_code == 403


def test_overpaying_the_schedule_is_rejected(platform_client):
    debt = add_debt(platform_client, principal="10000.00", monthly_payment="1000.00", annual_rate="0")
    body = {"loan_id": debt["loan_id"], "amount": "10000.00", "paid_on": "2026-12-01", "reference": "ALL"}
    assert platform_client.post(url(platform_client, "/repayments"), json=body).status_code == 201
    over = platform_client.post(url(platform_client, "/repayments"), json={**body, "amount": "500", "reference": "MORE"})
    assert over.status_code == 422
    assert portfolio(platform_client)["outstanding_principal"] == 0


def test_editing_terms_resyncs_the_loan_until_repayments_exist(platform_client):
    debt = add_debt(platform_client)
    r = platform_client.put(url(platform_client, f"/debts/{debt['id']}"),
                            json={**DEBT, "monthly_payment": "10000.00", "version": debt["version"]})
    assert r.status_code == 200, r.text
    first_months = portfolio(platform_client)["accounts"][0]["months"]
    assert first_months < 24
    fresh = r.json()
    platform_client.post(url(platform_client, "/repayments"), json={
        "loan_id": fresh["loan_id"], "amount": "10000.00", "paid_on": "2026-12-01", "reference": "P1"})
    locked = platform_client.put(url(platform_client, f"/debts/{fresh['id']}"),
                                 json={**DEBT, "monthly_payment": "9000.00", "version": fresh["version"]})
    assert locked.status_code == 409


def test_deleting_a_debt_removes_its_unused_loan_but_not_one_with_repayments(platform_client):
    free = add_debt(platform_client, name="Unused")
    assert platform_client.delete(url(platform_client, f"/debts/{free['id']}")).status_code == 204
    assert portfolio(platform_client)["accounts"] == []
    used = add_debt(platform_client, name="Used")
    platform_client.post(url(platform_client, "/repayments"), json={
        "loan_id": used["loan_id"], "amount": "6800.00", "paid_on": "2026-12-01", "reference": "U1"})
    assert platform_client.delete(url(platform_client, f"/debts/{used['id']}")).status_code == 409


def test_unscheduled_debt_stays_at_principal_in_totals(platform_client):
    add_debt(platform_client, monthly_payment="0")
    assert overview(platform_client)["debt_outstanding"] == 150000
