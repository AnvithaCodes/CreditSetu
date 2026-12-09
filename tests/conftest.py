import os
from datetime import date

# The API warms the regulatory index in a background thread at start-up; tests do not need it.
os.environ.setdefault("CREDITSETU_WARM_LEGAL", "0")

import pytest
from sqlalchemy import event
from sqlalchemy.orm import sessionmaker

from src.constellation import fit_constellation
from src.decision import threshold_sensitivity
from src.model import ModelBundle, make_version, utc_now_iso
from src.pipeline import generate, fit_and_score


class Outbox:
    """An OTP provider that keeps messages in memory (src/otp/providers.OtpProvider). Every
    `client` fixture installs one, so sign-up tests read the code a person would get by email.
    tests/test_onboarding.py drives the real SMTP provider against a local SMTP server instead."""

    name = "email"
    channel = "email"

    def __init__(self):
        self.sent = []

    def status(self):
        from src.otp.providers import Status
        return Status(True)

    def send(self, delivery):
        self.sent.append(delivery)

    def code_for(self, email, kind="register"):
        for delivery in reversed(self.sent):
            if delivery.to == email.strip().lower() and delivery.kind == kind and delivery.code:
                return delivery.code
        raise AssertionError(f"no {kind} code was sent to {email}")


@pytest.fixture(scope="session")
def fitted():
    """A small but real pipeline fit (same code path as the served model, no tuning)."""
    return fit_and_score(generate(seed=7, n=8000))


@pytest.fixture(scope="session")
def bundle(fitted):
    te = fitted.test_df
    samples = [{"label": "test", "features": {f: float(te.iloc[0][f]) for f in fitted.model.features}}]
    return ModelBundle(model=fitted.model, approve_threshold=fitted.approve_threshold,
                       refer_threshold=fitted.refer_threshold,
                       version=make_version(fitted.model, {"test": True}), trained_at=utc_now_iso(),
                       generation_params={"test": True},
                       threshold_sensitivity=threshold_sensitivity(te["probability"], te["Y"]),
                       samples=samples,
                       constellation=fit_constellation(fitted.model, fitted.train_df,
                                                       fitted.approve_threshold, fitted.refer_threshold))


@pytest.fixture()
def client(bundle, tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from src.api import main as api_main
    from src.api.main import app
    from src.api.service import ScoringService, get_service
    from src.db.session import get_db, init_db, make_engine

    engine = make_engine(f"sqlite:///{tmp_path / 'test.db'}")
    init_db(engine)
    TestSession = sessionmaker(bind=engine, autoflush=False)

    def _db():
        db = TestSession()
        try:
            yield db
        finally:
            db.close()

    # The app lifespan calls init_db() on the DEFAULT engine (creditsetu.db). Point it at the
    # temp engine so a test run never migrates or backfills the developer's real database.
    monkeypatch.setattr(api_main, "init_db", lambda: init_db(engine))
    from src.passport import passport_index
    passport_index.clear()           # process-wide code index; test databases reuse ids

    svc = ScoringService(bundle)
    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_service] = lambda: svc

    # Accounts: plain-HTTP test client (no Secure cookies), cheap argon2, a fresh rate limiter.
    from src import config, security
    monkeypatch.setattr(config, "COOKIE_SECURE", False)
    monkeypatch.setattr(config, "ARGON2_TIME_COST", 1)
    monkeypatch.setattr(config, "ARGON2_MEMORY_KIB", 1024)
    monkeypatch.setattr(config, "ARGON2_PARALLELISM", 1)
    monkeypatch.setenv("DEMO_MODE", "0")
    monkeypatch.setenv("READ_ONLY", "0")
    security.login_limiter.clear()
    security.login_backoff.clear()
    from src.otp import providers as otp_providers
    from src.otp import store as otp_store
    otp_store.ip_limiter.clear()
    outbox = Outbox()
    otp_providers.use(outbox)
    with TestClient(app) as c:
        c.session_factory = TestSession
        c.outbox = outbox
        c.users = _make_users(TestSession)

        def login_as(key):
            """Sign the client in as one of c.users (an access cookie, as a real sign-in sets)."""
            c.cookies.clear()
            if key is not None:
                c.cookies.set(security.ACCESS_COOKIE, security.access_token(c.users[key]))
            return c.users.get(key)

        def own_application(features, key="applicant", reference=None):
            """Give an applicant account its own application with these inputs, then sign in as
            the officer. Applicants cannot score themselves over the API (their inputs come from
            connected data sources via POST /api/me/application), so the fixture stores the
            application server-side exactly as that path does, with chosen inputs."""
            from src.api.schemas import ApplicantFeatures
            from src.api.service import log_to_response, persist_score
            from src.db.models import Applicant
            values = ApplicantFeatures(**dict(features)).model_dump()
            owner = c.users[key]
            db = TestSession()
            try:
                a = Applicant(reference=reference, source="live", user_id=owner.id, org_id=owner.org_id, **values)
                db.add(a)
                body = log_to_response(persist_score(db, a, svc.score(values), source="live"))
            finally:
                db.close()
            login_as("officer")
            return body

        def pk(public_id):
            from src.db.models import Applicant
            db = TestSession()
            try:
                return db.query(Applicant.id).filter(Applicant.public_id == public_id).scalar()
            finally:
                db.close()

        c.login_as, c.own_application, c.pk = login_as, own_application, pk
        login_as("officer")
        yield c
    app.dependency_overrides.clear()
    otp_providers.use(None)


def _make_users(TestSession):
    """An officer and a researcher of the default lender, two applicants, and an officer of
    another lender (cross-organisation checks)."""
    from src import config, security
    from src.db.models import Organization, User
    db = TestSession()
    try:
        org = db.query(Organization).filter(Organization.name == config.DEFAULT_ORG_NAME).first()
        other = Organization(name="Other Lender")
        db.add(other)
        db.commit()
        pw = security.hash_password("Passw0rd-test")
        specs = {
            "officer": dict(role="officer", display_name="Officer One", employee_id="RM-1", org_id=org.id),
            "researcher": dict(role="researcher", display_name="Researcher One", employee_id="RS-1", org_id=org.id),
            "applicant": dict(role="applicant", display_name="Asha Test", phone="+919800000001", org_id=org.id),
            "applicant2": dict(role="applicant", display_name="Bina Test", phone="+919800000002", org_id=org.id),
            "other_officer": dict(role="officer", display_name="Officer Elsewhere", employee_id="RM-9", org_id=other.id),
        }
        users = {}
        for key, spec in specs.items():
            u = User(password_hash=pw, **spec)
            db.add(u)
            db.commit()
            db.refresh(u)
            db.expunge(u)
            users[key] = u
        return users
    finally:
        db.close()


# --- Integrated Platform workspace ---------------------------------------------------------
# One temp SQLite file holds BOTH the desktop schema (accounts, organisations) and the
# Platform schema (profiles, identity links, enterprises, workflows). The desktop and
# Platform bases are separate; both create their tables on the same engine.

PLATFORM_USERS = {
    # key: (desktop role, platform role or None, employee id, display name, email)
    "admin": ("officer", "admin", "AD-TEST", "Admin Test", "admin.test@creditsetu.local"),
    "supervisor": ("officer", "supervisor", "SP-TEST", "Supervisor Test", "supervisor.test@creditsetu.local"),
    "compliance": ("officer", "compliance", "CM-TEST", "Compliance Test", "compliance.test@creditsetu.local"),
    "officer": ("officer", "officer", "OF-TEST", "Officer Test", "officer.test@creditsetu.local"),
    "applicant": ("applicant", "applicant", None, "Asha Test", "asha.test@creditsetu.local"),
    "applicant2": ("applicant", "applicant", None, "Bina Test", "bina.test@creditsetu.local"),
    # A researcher has no operational workspace profile: platform routes that need one must
    # not appear in the researcher navigation. Read-only research routes still work.
    "researcher": ("researcher", None, "RS-TEST", "Researcher Test", "researcher.test@creditsetu.local"),
}

PLATFORM_ENTERPRISE = {
    "name": "Test Kirana Store",
    "category": "Retail",
    "sector": "Food & grocery",
    "structure": "Proprietorship",
    "established": date(2019, 4, 1),
    "employee_count": 4,
    "state": "Maharashtra",
    "district": "Mumbai Suburban",
    "pin": "400058",
    "address": "1 Market Road",
    "registration": "TEST-REG-001",
    "udyam": "UDYAM-MH-19-0000001",
    "gst_status": "registered",
    "revenue_source": "Sales",
    "operating_model": "hybrid",
    "seasonal": False,
    "description": "A test enterprise for the Platform workspace.",
}

ASSESSMENT_FEATURES = {
    "recharge_interval_cv": 0.21,
    "transaction_frequency": 24.0,
    "transaction_amount_stability": 0.44,
    "inventory_turnover_sim": 7.2,
    "digital_engagement_score": 0.63,
    "loan_amount_requested": 150000.0,
    "business_vintage_months": 92.0,
    "age": 41.0,
}


@pytest.fixture()
def platform_client(bundle, tmp_path, monkeypatch):
    """A signed-in test client over a temp database containing desktop accounts and Platform
    profiles for every role. Both dependency graphs are pointed at the same temp engine."""
    from types import SimpleNamespace

    from fastapi.testclient import TestClient

    from src import config, security
    from src.api import main as api_main
    from src.api.main import app
    from src.api.service import ScoringService, get_service as desktop_get_service
    from src.db.session import get_db as desktop_get_db, init_db, make_engine
    from src.platform_app import core
    from src.platform_app.scoring import get_service as platform_get_service

    engine = make_engine(f"sqlite:///{tmp_path / 'platform.db'}")

    @event.listens_for(engine, "connect")
    def _foreign_keys(connection, _record):
        connection.execute("PRAGMA foreign_keys = ON")

    init_db(engine)
    TestSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

    # The application lifespan and the Platform helpers use module-level engine/SessionLocal.
    monkeypatch.setattr(core, "engine", engine)
    monkeypatch.setattr(core, "SessionLocal", TestSession)
    monkeypatch.setattr(api_main, "init_db", lambda: init_db(engine))
    # No first-admin bootstrap on startup; the tests that exercise it set the env vars and
    # call core.ensure_first_admin() themselves.
    for name in (
        "FIRST_ADMIN_EMAIL",
        "FIRST_ADMIN_PASSWORD",
        "FIRST_ADMIN_NAME",
        "FIRST_ADMIN_EMPLOYEE_ID",
    ):
        monkeypatch.delenv(name, raising=False)

    # Importing the app already registered every Platform model on core.Base.metadata.
    core.Base.metadata.create_all(engine)
    seeded = _make_platform_workspace(TestSession)

    def _db():
        db = TestSession()
        try:
            yield db
        finally:
            db.close()

    svc = ScoringService(bundle)
    app.dependency_overrides[desktop_get_db] = _db
    app.dependency_overrides[core.get_db] = _db
    app.dependency_overrides[desktop_get_service] = lambda: svc
    # registry/model_lab import this exact function object from .scoring.
    app.dependency_overrides[platform_get_service] = lambda: svc

    monkeypatch.setattr(config, "COOKIE_SECURE", False)
    monkeypatch.setattr(config, "ARGON2_TIME_COST", 1)
    monkeypatch.setattr(config, "ARGON2_MEMORY_KIB", 1024)
    monkeypatch.setattr(config, "ARGON2_PARALLELISM", 1)
    monkeypatch.setenv("DEMO_MODE", "0")
    monkeypatch.setenv("READ_ONLY", "0")
    security.login_limiter.clear()
    security.login_backoff.clear()
    core._attempts.clear()             # legal-chat throttle is process-wide

    with TestClient(app) as c:
        c.session_factory = TestSession
        c.users = seeded["users"]
        c.profiles = seeded["profiles"]
        c.enterprise_id = seeded["enterprise_id"]
        c.other_enterprise_id = seeded["other_enterprise_id"]

        def login_as(key):
            c.cookies.clear()
            if key is not None:
                c.cookies.set(security.ACCESS_COOKIE, security.access_token(c.users[key]))
            return c.users.get(key)

        def profile_id(key):
            return c.profiles[key].id

        c.login_as = login_as
        c.profile_id = profile_id
        c.service = svc
        login_as("admin")
        yield c
    app.dependency_overrides.clear()


def _make_platform_workspace(TestSession):
    """Create one desktop account and (for staff/applicants) a linked Platform profile per
    role, plus an enterprise owned by each applicant and shared with the review staff."""
    from types import SimpleNamespace

    from src import config, security
    from src.db.models import Organization, User
    from src.platform_app import core
    from src.platform_app.registry import Enterprise

    db = TestSession()
    try:
        org = Organization(name=config.DEFAULT_ORG_NAME)
        db.add(org)
        db.flush()
        password_hash = security.hash_password("Passw0rd-test")
        users, profiles = {}, {}
        for key, (role, platform_role, employee_id, display_name, email) in PLATFORM_USERS.items():
            account = User(
                role=role,
                display_name=display_name,
                email=email,
                employee_id=employee_id,
                password_hash=password_hash,
                org_id=org.id,
            )
            db.add(account)
            db.flush()
            users[key] = account
            if platform_role is not None:
                profile = core.User(
                    email=email,
                    password_hash="desktop-managed",
                    display_name=display_name,
                    role=platform_role,
                )
                db.add(profile)
                db.flush()
                db.add(
                    core.IdentityLink(
                        desktop_user_id=account.id, platform_user_id=profile.id
                    )
                )
                profiles[key] = profile

        enterprises = {}
        for key, name in (("applicant", "Test Kirana Store"), ("applicant2", "Bina Traders")):
            enterprise = Enterprise(
                owner_id=profiles[key].id,
                **{**PLATFORM_ENTERPRISE, "name": name},
            )
            db.add(enterprise)
            db.flush()
            enterprises[key] = enterprise
        for key in ("officer", "supervisor", "compliance"):
            for enterprise in enterprises.values():
                db.add(
                    core.EnterpriseMember(
                        enterprise_id=enterprise.id, user_id=profiles[key].id
                    )
                )
        db.commit()

        def detached(rows, attributes):
            return {
                key: SimpleNamespace(**{name: getattr(row, name) for name in attributes})
                for key, row in rows.items()
            }

        user_view = detached(
            users, ("id", "public_id", "role", "org_id", "display_name", "employee_id")
        )
        profile_view = detached(profiles, ("id", "email", "role", "display_name"))
        return {
            "users": user_view,
            "profiles": profile_view,
            "enterprise_id": enterprises["applicant"].id,
            "other_enterprise_id": enterprises["applicant2"].id,
        }
    finally:
        db.close()
