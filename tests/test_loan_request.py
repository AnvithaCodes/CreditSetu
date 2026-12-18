"""A business owner's loan request, submitted with consent, is scored and reaches everyone who
should see it: the officer queue, the owner's own result, and the review workflow."""
import uuid
from datetime import date, timedelta

from tests.test_guide_logic import account, created, entry, url


def submit(c, amount="75000.00", consent=True, **extra):
    body = {"enterprise_id": c.enterprise_id, "title": "Diwali stock top-up", "requested_amount": amount,
            "tenure_months": 12, "purpose": "Festival stock", "submission_key": str(uuid.uuid4()), **extra}
    if consent is not None:
        body["consent"] = {"decision": consent, "human_review": True, "research": False}
    return c.post("/api/platform/workflows", json=body)


def books(c, rows=24):
    """Two months of bank activity, ending yesterday."""
    c.login_as("applicant")
    bank = account(c, "Shop current account", opening="20000.00")
    start = date.today() - timedelta(days=60)
    for i in range(rows):
        day = (start + timedelta(days=i * 60 // rows)).isoformat()
        entry(c, bank["id"], "income" if i % 3 else "expense", f"{1000 + 250 * (i % 5)}.00", day=day)
    return bank


def queue(c):
    c.login_as("officer")
    return {row["reference"]: row for row in c.get("/api/applicants?limit=500").json()}


def test_a_request_with_consent_is_scored_from_the_amount_and_the_books_and_reaches_the_queue(platform_client):
    c = platform_client
    books(c)
    r = submit(c)
    assert r.status_code == 201, r.text
    scoring = r.json()["scoring"]
    assert scoring["decision"] in {"APPROVE", "REFER", "REJECT"}
    sources = scoring["input_sources"]
    assert sources["loan_amount_requested"] == "applicant_entry"
    assert sources["business_vintage_months"] == "enterprise_profile"
    assert sources["transaction_frequency"] == sources["transaction_amount_stability"] == "enterprise_books"
    assert {sources[k] for k in ("recharge_interval_cv", "inventory_turnover_sim",
                                 "digital_engagement_score")} == {"connected_source"}

    mine = c.get("/api/me/applicant").json()                    # the owner's Home and My result
    assert mine["applicant_id"] == scoring["applicant_id"]
    assert mine["features"]["loan_amount_requested"] == 75000
    assert mine["features"]["transaction_frequency"] > 2
    assert mine["consents"][-1]["purposes"]["decision"] is True

    row = next(v for k, v in queue(c).items() if k.startswith("Diwali stock top-up"))
    assert row["applicant_id"] == scoring["applicant_id"] and row["latest"]["decision"] == scoring["decision"]

    c.login_as("officer")                                        # the review team sees the link
    workflow = c.get(f"/api/platform/workflows/{r.json()['id']}").json()
    assert workflow["assessment_id"] == scoring["assessment_id"]
    assert workflow["case_id"] == scoring["applicant_id"]       # links to the queue case
    saved = c.get(url(c, "/assessments")).json()
    assert any(a["id"] == scoring["assessment_id"] and a["result"]["input_sources"] == sources for a in saved)


def test_thin_books_fall_back_to_connected_sources_and_say_why(platform_client):
    c = platform_client
    c.login_as("applicant")
    scoring = created(submit(c))["scoring"]
    assert scoring["input_sources"]["transaction_frequency"] == "connected_source"
    assert any("bank or wallet transactions" in note for note in scoring["notes"])


def test_an_amount_the_model_cannot_score_is_refused_and_nothing_is_written(platform_client):
    c = platform_client
    c.login_as("applicant")
    before = len(c.get("/api/platform/workflows", params={"enterprise_id": c.enterprise_id}).json())
    for amount in ("200000.00", "1000.00"):
        r = submit(c, amount=amount)
        assert r.status_code == 422 and "₹5,000" in r.text
    assert len(c.get("/api/platform/workflows", params={"enterprise_id": c.enterprise_id}).json()) == before


def test_scoring_needs_the_owners_consent(platform_client):
    c = platform_client
    c.login_as("applicant")
    assert submit(c, consent=False).status_code == 422
    c.login_as("officer")
    assert submit(c).status_code == 422                          # staff cannot consent for an owner


def test_without_consent_the_application_is_filed_but_not_scored(platform_client):
    c = platform_client
    c.login_as("applicant")
    r = submit(c, consent=None)
    assert r.status_code == 201 and "scoring" not in r.json()
    assert not any(k.startswith("Diwali stock top-up") for k in queue(c))


def test_resubmitting_the_same_scored_request_returns_it_instead_of_a_conflict(platform_client):
    c = platform_client
    c.login_as("applicant")
    key = str(uuid.uuid4())
    first = submit(c, submission_key=key)
    assert first.status_code == 201
    again = submit(c, submission_key=key)
    assert again.status_code in (200, 201) and again.json()["id"] == first.json()["id"]



# ---- per-loan views, officer input correction, read-only model inputs -------------------

def test_the_owner_switches_between_loans_and_only_an_officer_corrects_inputs(platform_client):
    c = platform_client
    books(c)
    first = created(submit(c, amount="60000.00"))["scoring"]["applicant_id"]
    second = created(submit(c, amount="90000.00"))["scoring"]["applicant_id"]
    c.login_as("applicant")
    loans = c.get("/api/me/applications").json()
    assert [l["applicant_id"] for l in loans][:2] == [second, first]
    assert c.get("/api/me/applicant", params={"case": first}).json()["features"]["loan_amount_requested"] == 60000
    assert c.get("/api/me/passport", params={"case": first}).status_code == 200
    assert c.get("/api/me/applicant", params={"case": "NOT-MINE"}).status_code == 404
    feats = c.get("/api/me/applicant", params={"case": first}).json()["features"]
    edit = {"features": {**feats, "loan_amount_requested": 40000}, "reason": "Checked the order book"}
    assert c.post(f"/api/applicants/{first}/inputs", json=edit).status_code == 403   # applicants cannot
    c.login_as("officer")
    r = c.post(f"/api/applicants/{first}/inputs", json=edit)
    assert r.status_code == 200, r.text
    detail = c.get(f"/api/applicants/{first}").json()
    assert detail["features"]["loan_amount_requested"] == 40000 and len(detail["history"]) == 2
    bad = {"features": {**feats, "loan_amount_requested": 10**7}, "reason": "Typo"}
    assert c.post(f"/api/applicants/{first}/inputs", json=bad).status_code == 422


def test_the_enterprise_model_inputs_come_from_its_records_and_exclude_the_amount(platform_client):
    c = platform_client
    books(c)
    r = c.get(f"/api/platform/enterprises/{c.enterprise_id}/model-inputs").json()
    assert r["available"] and "loan_amount_requested" not in {i["feature"] for i in r["inputs"]}
    by = {i["feature"]: i for i in r["inputs"]}
    assert by["transaction_frequency"]["source"] == "enterprise_books"
    assert by["business_vintage_months"]["source"] == "enterprise_profile"
