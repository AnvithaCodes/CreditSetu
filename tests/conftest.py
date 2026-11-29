import pytest
from sqlalchemy.orm import sessionmaker

from src.constellation import fit_constellation
from src.decision import threshold_sensitivity
from src.model import ModelBundle, make_version, utc_now_iso
from src.pipeline import generate, fit_and_score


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
    security.login_limiter.clear()
    with TestClient(app) as c:
        c.session_factory = TestSession
        c.users = _make_users(TestSession)

        def login_as(key):
            """Sign the client in as one of c.users (an access cookie, as a real sign-in sets)."""
            c.cookies.clear()
            if key is not None:
                c.cookies.set(security.ACCESS_COOKIE, security.access_token(c.users[key]))
            return c.users.get(key)

        def own_application(features, key="applicant", reference=None):
            """Score an application as an applicant account (it is theirs), then switch back."""
            login_as(key)
            body = c.post("/api/score", json={"reference": reference, "features": dict(features)}).json()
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
