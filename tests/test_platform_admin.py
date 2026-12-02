"""Administrator catalogue, audited changes and first-admin bootstrap."""
import pytest
from sqlalchemy import select

from src.db.models import Organization, User as DesktopUser


def detail(c, slug, row_id):
    response = c.get(f"/api/platform/admin/tables/{slug}/{row_id}")
    assert response.status_code == 200, response.text
    return response.json()


def action(c, slug, row_id, **body):
    return c.post(
        f"/api/platform/admin/tables/{slug}/{row_id}/actions",
        json={
            "reason": "An audited administrator change for this test.",
            **body,
        },
    )


def test_admin_catalogue_is_admin_or_read_only_researcher(platform_client):
    c = platform_client
    c.login_as("admin")
    catalogue = c.get("/api/platform/admin/tables")
    assert catalogue.status_code == 200
    rows = catalogue.json()
    slugs = {row["id"] for row in rows}
    assert {"users", "enterprises", "transactions", "workflows", "admin-changes"} <= slugs
    assert all(isinstance(row["count"], int) for row in rows)
    enterprise = next(row for row in rows if row["id"] == "enterprises")
    assert "name" in enterprise["columns"]

    c.login_as("researcher")
    assert c.get("/api/platform/admin/tables").status_code == 200
    listing = c.get("/api/platform/admin/tables/enterprises")
    assert listing.status_code == 200
    assert len(listing.json()["rows"]) >= 2
    record = detail(c, "enterprises", c.enterprise_id)
    assert record["actions"] == {}
    assert action(
        c,
        "enterprises",
        c.enterprise_id,
        action="update",
        revision=record["revision"],
        changes={"name": "Researcher rename"},
    ).status_code == 403

    for role in ("officer", "supervisor", "compliance", "applicant"):
        c.login_as(role)
        assert c.get("/api/platform/admin/tables").status_code == 403, role


def test_admin_update_requires_the_current_revision(platform_client):
    c = platform_client
    c.login_as("admin")
    before = detail(c, "enterprises", c.enterprise_id)
    updated = action(
        c,
        "enterprises",
        c.enterprise_id,
        action="update",
        revision=before["revision"],
        changes={"name": "Admin corrected name"},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["record"]["name"] == "Admin corrected name"
    # The revision is a row hash: replaying the old one is refused.
    replay = action(
        c,
        "enterprises",
        c.enterprise_id,
        action="update",
        revision=before["revision"],
        changes={"name": "Replay"},
    )
    assert replay.status_code == 409

    # The change and its reason are audited in the same transaction.
    db = c.session_factory()
    try:
        from src.platform_app.admin import AdminChange

        change = db.scalar(
            select(AdminChange).where(AdminChange.catalog == "enterprises").order_by(AdminChange.id.desc())
        )
        assert change is not None
        assert change.action == "update"
        assert "name" in change.fields
    finally:
        db.close()


def test_admin_can_archive_and_restore_a_user(platform_client):
    c = platform_client
    c.login_as("admin")
    user_id = c.profile_id("applicant2")
    before = detail(c, "users", user_id)
    assert "archive" in before["actions"]
    archived = action(
        c,
        "users",
        user_id,
        action="archive",
        revision=before["revision"],
    )
    assert archived.status_code == 200, archived.text
    assert archived.json()["record"]["active"] is False
    after = detail(c, "users", user_id)
    assert "restore" in after["actions"]
    restored = action(
        c,
        "users",
        user_id,
        action="restore",
        revision=after["revision"],
    )
    assert restored.status_code == 200, restored.text
    assert restored.json()["record"]["active"] is True

    # An administrator cannot archive their own login through the catalogue.
    own = detail(c, "users", c.profile_id("admin"))
    assert "archive" not in own["actions"]
    assert action(
        c, "users", c.profile_id("admin"), action="archive", revision=own["revision"]
    ).status_code == 409


def test_unused_accounts_can_be_deleted_but_linked_ones_cannot(platform_client):
    c = platform_client
    c.login_as("applicant")
    unused = c.post(
        f"/api/platform/enterprises/{c.enterprise_id}/accounts",
        json={
            "name": "Empty account",
            "institution": "Test Bank",
            "category": "bank",
            "purpose": "business",
            "opening_balance": "0.00",
            "opening_date": "2026-04-01",
            "active": True,
        },
    )
    assert unused.status_code == 201, unused.text
    unused_id = unused.json()["id"]

    c.login_as("admin")
    before = detail(c, "accounts", unused_id)
    archived = action(
        c, "accounts", unused_id, action="archive", revision=before["revision"]
    )
    assert archived.status_code == 200, archived.text
    ready = detail(c, "accounts", unused_id)
    assert "delete" in ready["actions"]
    deleted = action(c, "accounts", unused_id, action="delete", revision=ready["revision"])
    assert deleted.status_code == 200, deleted.text
    assert deleted.json() == {"deleted": True}
    assert c.get(f"/api/platform/admin/tables/accounts/{unused_id}").status_code == 404

    # An account with ledger activity cannot be deleted.
    c.login_as("applicant")
    used = c.post(
        f"/api/platform/enterprises/{c.enterprise_id}/accounts",
        json={
            "name": "Used account",
            "institution": "Test Bank",
            "category": "bank",
            "purpose": "business",
            "opening_balance": "0.00",
            "opening_date": "2026-04-01",
            "active": True,
        },
    )
    used_id = used.json()["id"]
    posted = c.post(
        f"/api/platform/enterprises/{c.enterprise_id}/transactions",
        json={
            "posted_on": "2026-05-01",
            "account_id": used_id,
            "kind": "income",
            "category": "Sales",
            "amount": "100.00",
            "counterparty": "Customer",
            "method": "cash",
            "description": "Sale",
        },
    )
    assert posted.status_code == 201, posted.text
    c.login_as("admin")
    before = detail(c, "accounts", used_id)
    archived = action(
        c, "accounts", used_id, action="archive", revision=before["revision"]
    )
    assert archived.status_code == 200, archived.text
    ready = detail(c, "accounts", used_id)
    assert "delete" not in ready["actions"]
    assert action(
        c, "accounts", used_id, action="delete", revision=ready["revision"]
    ).status_code == 409


def test_unknown_admin_table_is_not_found(platform_client):
    c = platform_client
    c.login_as("admin")
    assert c.get("/api/platform/admin/tables/not-a-table").status_code == 404
    assert c.get("/api/platform/admin/tables/not-a-table/1").status_code == 404


def first_admin(platform_client, monkeypatch, **env):
    from src.platform_app import core

    for key in (
        "FIRST_ADMIN_EMAIL",
        "FIRST_ADMIN_PASSWORD",
        "FIRST_ADMIN_NAME",
        "FIRST_ADMIN_EMPLOYEE_ID",
    ):
        monkeypatch.delenv(key, raising=False)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    return core.ensure_first_admin()


def test_first_admin_bootstrap_is_idempotent(platform_client, monkeypatch):
    from src.platform_app import core

    result = first_admin(
        platform_client,
        monkeypatch,
        FIRST_ADMIN_EMAIL="First.Admin@CreditSetu.Local",
        FIRST_ADMIN_PASSWORD="StrongPassw0rd",
        FIRST_ADMIN_NAME="First Administrator",
        FIRST_ADMIN_EMPLOYEE_ID="admin-900",
    )
    assert result["email"] == "first.admin@creditsetu.local"
    again = core.ensure_first_admin()
    assert again == result

    db = platform_client.session_factory()
    try:
        account = db.scalar(
            select(DesktopUser).where(
                DesktopUser.email == "first.admin@creditsetu.local"
            )
        )
        assert account is not None
        assert account.role == "officer"
        assert account.employee_id == "ADMIN-900"
        mapping = db.get(core.IdentityLink, account.id)
        assert mapping is not None
        profile = db.get(core.User, mapping.platform_user_id)
        assert profile.role == "admin"
        assert profile.active is True
        org = db.scalar(select(Organization).where(Organization.id == account.org_id))
        assert org is not None
    finally:
        db.close()


@pytest.mark.parametrize(
    "env",
    [
        {"FIRST_ADMIN_EMAIL": "admin2@creditsetu.local"},
        {"FIRST_ADMIN_PASSWORD": "StrongPassw0rd"},
        {
            "FIRST_ADMIN_EMAIL": "admin3@creditsetu.local",
            "FIRST_ADMIN_PASSWORD": "short",
        },
    ],
)
def test_incomplete_or_weak_first_admin_fails_loudly(platform_client, monkeypatch, env):
    with pytest.raises(RuntimeError):
        first_admin(platform_client, monkeypatch, **env)


def test_first_admin_must_be_a_staff_account(platform_client, monkeypatch):
    with pytest.raises(RuntimeError, match="non-staff"):
        first_admin(
            platform_client,
            monkeypatch,
            FIRST_ADMIN_EMAIL="researcher.test@creditsetu.local",
            FIRST_ADMIN_PASSWORD="StrongPassw0rd",
        )
