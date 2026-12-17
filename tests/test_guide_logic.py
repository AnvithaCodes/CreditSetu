"""The rules described in docs/PLATFORM_MODULES_GUIDE.md, checked against the real endpoints.

Each test names the guide section it backs, so a change that breaks the guide fails here.
"""
from datetime import date


def url(c, tail="", enterprise=None):
    return f"/api/platform/enterprises/{enterprise or c.enterprise_id}{tail}"


def created(response):
    assert response.status_code == 201, response.text
    return response.json()


def account(c, name, purpose="business", opening="10000.00", enterprise=None):
    return created(c.post(url(c, "/accounts", enterprise), json={
        "name": name, "category": "bank", "purpose": purpose,
        "opening_balance": opening, "opening_date": "2026-04-01"}))


def entry(c, acct, kind, amount, day="2026-05-10", enterprise=None, **extra):
    return created(c.post(url(c, "/transactions", enterprise), json={
        "posted_on": day, "account_id": acct, "kind": kind, "category": "Sales" if kind == "income" else "Stock",
        "amount": amount, **extra}))


# ---------------------------------------------------------------- 1. Cohort intelligence

def test_cohort_ledger_counts_business_accounts_only_and_ignores_transfers(platform_client):
    """Guide 1.3: income, expense, cash flow and cash balance come from business accounts only,
    and moving money between two business accounts is not income or expense."""
    c = platform_client
    c.login_as("applicant")
    shop = account(c, "Shop current account", opening="10000.00")
    drawer = account(c, "Cash drawer", opening="2000.00")
    home = account(c, "Home savings", purpose="personal", opening="50000.00")
    entry(c, shop["id"], "income", "9000.00")
    entry(c, shop["id"], "expense", "4000.00")
    entry(c, home["id"], "income", "70000.00")                       # personal: excluded
    entry(c, shop["id"], "transfer", "1500.00", destination_account_id=drawer["id"])  # internal: excluded

    c.login_as("officer")
    cohort = created(c.post("/api/platform/cohorts", json={
        "name": "Fixed pair", "enterprise_ids": [c.enterprise_id, c.other_enterprise_id]}))
    stats = c.get(f"/api/platform/cohorts/{cohort['id']}").json()
    mine = next(m for m in stats["members"] if m["id"] == c.enterprise_id)
    assert (mine["income"], mine["expense"], mine["cash_flow"]) == (9000, 4000, 5000)
    assert mine["cash_balance"] == 10000 + 2000 + 5000              # business openings + net flow
    assert stats["count"] == 2


def test_dynamic_cohort_follows_the_filter_and_fixed_cohort_does_not(platform_client):
    """Guide 1.1: a dynamic filter picks up matching enterprises; a fixed list stays as chosen."""
    c = platform_client
    c.login_as("officer")
    dynamic = created(c.post("/api/platform/cohorts", json={"name": "Food in Mumbai", "sector": "food & grocery",
                                                             "district": "Mumbai Suburban"}))
    fixed = created(c.post("/api/platform/cohorts", json={"name": "One store", "enterprise_ids": [c.enterprise_id]}))
    assert c.get(f"/api/platform/cohorts/{dynamic['id']}").json()["count"] == 2
    assert c.get(f"/api/platform/cohorts/{fixed['id']}").json()["count"] == 1
    other = created(c.post("/api/platform/cohorts", json={"name": "Elsewhere", "district": "Pune"}))
    assert c.get(f"/api/platform/cohorts/{other['id']}").json()["count"] == 0


def test_review_notes_name_people_and_sharing_picks_a_colleague(platform_client):
    """Guide 1.5: notes show who wrote them about which enterprise; a cohort is shared with a
    named staff colleague (never an applicant), who then sees it as shared."""
    c = platform_client
    c.login_as("officer")
    cohort = created(c.post("/api/platform/cohorts", json={"name": "Review batch", "enterprise_ids": [c.enterprise_id]}))
    note = created(c.post(f"/api/platform/cohort-reviews/{cohort['id']}", json={
        "enterprise_id": c.enterprise_id, "kind": "finding", "note": "Margins thin in the monsoon"}))
    assert note["enterprise"] == "Test Kirana Store" and note["author"] == "Officer Test"
    listed = c.get(f"/api/platform/cohort-reviews?cohort_id={cohort['id']}").json()
    assert listed[0]["author"] == "Officer Test"

    reviewers = c.get("/api/platform/cohort-reviews/reviewers").json()
    names = {r["display_name"] for r in reviewers}
    assert "Officer Test" not in names and "Supervisor Test" in names and "Asha Test" not in names
    supervisor = next(r for r in reviewers if r["display_name"] == "Supervisor Test")
    created(c.post(f"/api/platform/cohort-reviews/{cohort['id']}/grant", json={"reviewer_id": supervisor["id"]}))
    applicant_id = c.profile_id("applicant")
    refused = c.post(f"/api/platform/cohort-reviews/{cohort['id']}/grant", json={"reviewer_id": applicant_id})
    assert refused.status_code == 422

    c.login_as("supervisor")
    assert any(row["id"] == cohort["id"] for row in c.get("/api/platform/cohort-reviews/shared").json())
    c.login_as("applicant")
    assert c.get("/api/platform/cohort-reviews/reviewers").status_code == 403


# ---------------------------------------------------------------- 2. Credit workflow

def test_activity_names_the_author_and_applicants_see_status_only(platform_client):
    """Guide 2.0 and Activity: staff see who wrote each comment; applicants see the status only."""
    import uuid
    c = platform_client
    c.login_as("officer")
    body = {"enterprise_id": c.enterprise_id, "title": "Festive stock", "requested_amount": "90000.00",
            "tenure_months": 12, "purpose": "Stock", "financing_category": "working_capital",
            "justification": "Seasonal stock build.", "repayment_source": "Counter sales",
            "allocations": [{"purpose": "Stock", "amount": "90000.00"}], "submission_key": str(uuid.uuid4())}
    workflow = created(c.post("/api/platform/workflows", json=body))
    task = workflow["tasks"][0]
    r = c.patch(f"/api/platform/workflows/{workflow['id']}", json={
        "version": workflow["version"], "op": "comment", "task_id": task["id"], "body": "Please check the GST copy"})
    assert r.status_code == 200, r.text
    snap = c.get(f"/api/platform/workflows/{workflow['id']}").json()
    message = snap["messages"][-1]
    assert message["author_name"] == "Officer Test, Loan officer" and message["task_title"] == task["title"]
    assert all(e["actor_name"] for e in snap["events"])

    c.login_as("applicant")
    view = c.get(f"/api/platform/workflows/{workflow['id']}").json()
    assert view["internal"] is False and "tasks" not in view and "messages" not in view


# ---------------------------------------------------------------- 3. Financial planning lab

def plan(c, **over):
    body = {"name": "Festival stock loan", "amount": "120000", "annual_rate": "0", "months": 12,
            "monthly_income": "60000", "monthly_expense": "40000", "revenue_shock": "-0.2", "expense_shock": "0.1"}
    c.login_as("applicant")
    return created(c.post(url(c, "/simulations"), json={**body, **over}))["result"]


def test_stress_scenario_arithmetic_matches_the_guide(platform_client):
    """Guide 3.2: EMI, cash after payment and stressed cash after payment."""
    result = plan(platform_client)
    assert result["monthly_payment"] == 10000                       # 120,000 over 12 months at 0 %
    assert result["base_cash_after_payment"] == 60000 - 40000 - 10000
    assert result["stressed_cash_after_payment"] == 60000 * 0.8 - 40000 * 1.1 - 10000   # -6,000
    assert result["total_interest"] == 0 and result["schedule"][-1]["balance"] == 0
    assert result["expansion_cash_after_payment"] is None and result["payback_months"] is None


def test_expansion_inputs_feed_the_answer(platform_client):
    """Guide 3.1 step 6: an expansion's extra income and expense change the affordability answer
    and give a payback period, instead of being collected and ignored."""
    result = plan(platform_client, investment_cost="50000", incremental_monthly_income="8000",
                  incremental_monthly_expense="3000")
    assert result["expansion_cash_after_payment"] == 10000 + 5000
    assert result["payback_months"] == 10


# ---------------------------------------------------------------- 4. Portfolio and repayments

def test_as_of_date_drives_paid_and_arrears_and_receipts_are_not_counted_twice(platform_client):
    """Guide 4.2 and 4.3."""
    c = platform_client
    c.login_as("officer")
    loan = created(c.post(url(c, "/loans"), json={"name": "Term loan 1", "principal": "12000", "annual_rate": "0",
                                                  "months": 12, "first_due": "2026-01-05"}))
    pay = {"loan_id": loan["id"], "amount": "1000", "paid_on": "2026-01-05", "reference": "UTR-0001"}
    created(c.post(url(c, "/repayments"), json=pay))
    assert c.post(url(c, "/repayments"), json=pay).status_code == 409           # same receipt again
    created(c.post(url(c, "/repayments"), json={**pay, "paid_on": "2026-02-06", "reference": "UTR-0002"}))
    future = date.today().replace(year=date.today().year + 1).isoformat()
    assert c.post(url(c, "/repayments"), json={**pay, "paid_on": future, "reference": "UTR-9"}).status_code == 422

    def row(as_of):
        data = c.get(url(c, f"/portfolio?as_of={as_of}")).json()
        return data, next(a for a in data["accounts"] if a["id"] == loan["id"])

    data, early = row("2026-01-31")                    # one instalment due, one paid
    assert (early["paid"], early["overdue"], data["overdue_scheduled_amount"]) == (1000, 0, 0)
    data, later = row("2026-06-10")                    # six instalments due, two paid
    assert (later["paid"], later["overdue"]) == (2000, 4000)
    assert later["scheduled_remaining"] == 12000 - 2000
    assert data["repayments_recorded"] == 2000 and data["principal_recorded"] == 12000
