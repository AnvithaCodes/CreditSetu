"""B6: the researcher Data Explorer masks PII, caps rows, aggregates, and denies by default."""
import re

import pytest

from src.platform_app import admin

ACCOUNT = {"name": "Kumar household account", "institution": "Demo Bank", "category": "bank",
           "purpose": "business", "opening_balance": 1000, "opening_date": "2026-04-01"}
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}")


@pytest.fixture()
def data(platform_client):
    c = platform_client
    c.login_as("applicant")
    eid = c.enterprise_id
    acc = c.post(f"/api/platform/enterprises/{eid}/accounts", json=ACCOUNT).json()
    for i in range(3):
        r = c.post(f"/api/platform/enterprises/{eid}/transactions",
                   json={"posted_on": "2026-10-01", "account_id": acc["id"], "kind": "income",
                         "category": "Sales", "amount": 100 + i, "counterparty": "Ramesh Kumar +919812345678"})
        assert r.status_code == 201, r.text
    c.put(f"/api/platform/enterprises/{eid}/location",
          json={"latitude": 19.0712, "longitude": 72.8712, "purpose": "Shopfront", "share_on_map": True})
    c.login_as("researcher")
    return c


def test_catalogue_lists_only_opened_tables_with_masking_stated(data):
    tables = {t["id"]: t for t in data.get("/api/platform/admin/tables").json()}
    assert set(tables) == set(admin.RESEARCH) & set(admin.TABLES)
    for slug in ("cohort-notes", "admin-changes", "economic-refresh", "review-templates"):
        assert slug not in tables
        assert data.get(f"/api/platform/admin/tables/{slug}").status_code == 404
    assert "counterparty" in tables["transactions"]["masked"]
    assert tables["users"]["mode"] == "aggregate" and tables["users"]["columns"] == ["role", "active", "count"]


def test_new_tables_are_denied_by_default(data, monkeypatch):
    monkeypatch.setitem(admin.TABLES, "brand-new", admin.TABLES["policies"])
    assert data.get("/api/platform/admin/tables/brand-new").status_code == 404
    assert "brand-new" not in {t["id"] for t in data.get("/api/platform/admin/tables").json()}
    data.login_as("admin")
    assert data.get("/api/platform/admin/tables/brand-new").status_code == 200


def test_pii_is_masked_for_researchers_but_not_for_admins(data):
    rows = data.get("/api/platform/admin/tables/transactions", params={"limit": 100}).json()
    assert rows["rows"] and all(r.get("counterparty", "[masked]") == "[masked]" for r in rows["rows"])
    detail = data.get(f"/api/platform/admin/tables/transactions/{rows['rows'][0]['id']}").json()
    assert detail["record"]["counterparty"] == "[masked]" and detail["actions"] == {} and detail["revision"] is None
    ent = data.get("/api/platform/admin/tables/enterprises").json()["rows"][0]
    assert ent["name"] == "[masked]" and ent["district"] != "[masked]"         # analysable, not identifying
    data.login_as("admin")
    raw = data.get(f"/api/platform/admin/tables/transactions/{rows['rows'][0]['id']}").json()
    assert raw["record"]["counterparty"].startswith("Ramesh")


def test_gps_and_people_are_aggregated(data):
    loc = data.get("/api/platform/admin/tables/locations").json()
    assert loc["mode"] == "aggregate" and all(set(r) == {"purpose", "provenance", "count"} for r in loc["rows"])
    users = data.get("/api/platform/admin/tables/users").json()
    assert users["mode"] == "aggregate" and sum(r["count"] for r in users["rows"]) >= 6
    assert data.get("/api/platform/admin/tables/users/1").status_code == 404


def test_masked_columns_cannot_be_searched_or_sorted(data):
    hits = data.get("/api/platform/admin/tables/transactions", params={"q": "Ramesh"}).json()
    assert hits["rows"] == []                                  # counterparty is not searched for researchers
    assert data.get("/api/platform/admin/tables/accounts", params={"sort": "name"}).status_code == 422
    data.login_as("admin")
    assert data.get("/api/platform/admin/tables/transactions", params={"q": "Ramesh"}).json()["rows"]


def test_rows_are_capped(data):
    page = data.get("/api/platform/admin/tables/audit", params={"limit": 100}).json()
    assert page["limit"] == admin.RESEARCH_PAGE_LIMIT and len(page["rows"]) <= admin.RESEARCH_PAGE_LIMIT
    beyond = data.get("/api/platform/admin/tables/audit",
                      params={"limit": 25, "page": admin.RESEARCH_ROW_CAP // 25 + 1}).json()
    assert beyond["rows"] == [] and beyond["total"] <= admin.RESEARCH_ROW_CAP


def test_no_email_or_phone_reaches_a_researcher(data):
    for t in data.get("/api/platform/admin/tables").json():
        body = data.get(f"/api/platform/admin/tables/{t['id']}", params={"limit": 25}).text
        assert not EMAIL.search(body), t["id"]
        assert "9812345678" not in body and "19.0712" not in body, t["id"]


def test_researchers_still_cannot_edit(data):
    r = data.post("/api/platform/admin/tables/enterprises/1/actions",
                  json={"action": "update", "revision": "0" * 64, "reason": "researcher edit", "changes": {"name": "x"}})
    assert r.status_code == 403
