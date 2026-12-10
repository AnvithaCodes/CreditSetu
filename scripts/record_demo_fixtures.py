"""
Record the offline-demo fixtures from the seeded scenario.

Seeds a temporary database with scripts/seed_demo.py's twelve applicants, then calls -- through
the real FastAPI app and the served model -- every endpoint the 90-second demo's pages read, and
writes the answers to frontend/public/demo/fixtures.json. When /api/health fails, the frontend
answers /api/* from this file instead (src/demo/offline.ts) and says "Offline demo data".

    python scripts/record_demo_fixtures.py

Keys are "METHOD /path?sorted=query"; a what-if POST is keyed by its canonical body
(sorted keys, numbers rounded to 6 decimals) -- the same canonical form offline.ts computes.
Each page is recorded signed in as the demo user who sees it ("Try demo": Rohan for the officer
and research pages, Asha for her own); "GET /api/auth/me#<persona>" holds each account, so the
offline frontend can sign in without a server.

The Platform / Enterprise workspace (/api/platform/*) is seeded too (src/platform_seed.py) and
recorded once per demo account -- Asha, Rohan, Dr. Meera and the governance admin AD-100 -- as
"KEY#<persona>", because each sees different businesses; the offline lookup tries the signed-in
persona's answer first. Date-valued query parameters (as_of=YYYY-MM-DD) are left out of the key.
"""
import json
import os
import re
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
# A throwaway database, set before src.* is imported: the Platform module binds its engine at import.
TMP = Path(tempfile.mkdtemp(prefix="creditsetu-demo-"))
os.environ["DATABASE_URL"] = f"sqlite:///{(TMP / 'demo.db').as_posix()}"

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from src import config  # noqa: E402
from src.api import main as api_main  # noqa: E402
from src.api.main import app  # noqa: E402
from src.api.service import get_service  # noqa: E402
from src.db.session import get_db, init_db, make_engine  # noqa: E402
from src.demo_seed import seed  # noqa: E402
from src.platform_app import core as platform_core  # noqa: E402
from src.platform_seed import seed as seed_platform  # noqa: E402

OUT = ROOT / "frontend" / "public" / "demo" / "fixtures.json"
# The tour's what-if beat moves this slider to this fraction of its range (src/demo/script.ts).
WHATIF_FEATURE, WHATIF_FRACTION = "transaction_frequency", 0.3

# The Platform pages' reads, per demo account (what each role's pages request: the officer and
# admin see every seeded business, Asha her own). {E} is the first enterprise the account sees.
PLATFORM_COMMON = ["/api/platform/auth/me", "/api/platform/enterprises", "/api/platform/legal/chat/status",
                   "/api/platform/legal/chat/documents", "/api/platform/legal/chat/conversations",
                   "/api/platform/newsroom/feed", "/api/platform/newsroom/bookmarks"]
PLATFORM_ENTERPRISE = ["overview", "location", "accounts", "repayments", "portfolio", "assessments",
                       "simulations", "loans", "optimisations", "financing-options", "map/review-options",
                       "map/visits", "grievances", "members", "consents", "audit"]
PLATFORM_STAFF = ["/api/platform/model-card", "/api/platform/workflow-templates?enterprise_id={E}",
                  "/api/platform/workflows?enterprise_id={E}", "/api/platform/cohort-reviews/shared",
                  "/api/platform/cohorts", "/api/platform/samples", "/api/platform/map/regions",
                  "/api/platform/model-lab", "/api/platform/model-lab?sample=0&tree=0",
                    "/api/platform/policies", "/api/platform/auth/staff", "/api/platform/admin/tables",
                    "/api/platform/admin/tables/enterprises?q=&page=1&limit=50&sort=id&order=desc",
                    "/api/platform/indicators", "/api/platform/newsroom/watchlists", "/api/platform/newsroom/source-health",
                    "/api/platform/schemes?amount=50000&repaid_tarun=false"]
PLATFORM_RESEARCH = ["/api/platform/samples", "/api/platform/model-lab", "/api/platform/model-lab?sample=0&tree=0",
                     "/api/platform/admin/tables",
                     "/api/platform/admin/tables/enterprises?q=&page=1&limit=50&sort=id&order=desc"]
PLATFORM_APPLICANT = ["/api/platform/schemes?amount=50000&repaid_tarun=false"]
# The observatory's first surface (src/platform/Observatory.tsx): the default answer offline.
OBSERVATORY_BODY = {"name": "surface", "x": "transaction_frequency", "y": "recharge_interval_cv", "resolution": 15,
                    "budget": 0.8, "max_changes": 2, "ranges": {},
                    "weights": {"probability": 4, "cost": 0.08, "sparsity": 0.005, "feasibility": 1}}


def canonical(body: dict) -> str:
    def norm(v):
        f = round(float(v), 6)
        return int(f) if f.is_integer() else f
    return json.dumps({k: norm(v) for k, v in sorted(body.items())}, separators=(",", ":"))


def key(method: str, url: str) -> str:
    parts = urlsplit(url)
    # Dates change every day; the offline lookup drops them too (src/demo/offlineFixtures.ts).
    query = urlencode(sorted((k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True)
                             if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", v)))
    return f"{method} {parts.path}{'?' + query if query else ''}"


def dedupe(responses: dict) -> dict:
    """Per-persona answers that are the same for every account that read them are stored once,
    without the "#persona" suffix (the offline lookup falls back to it)."""
    scoped: dict[str, dict[str, object]] = {}
    for k, v in responses.items():
        base, _, persona = k.partition("#")
        if persona and base.startswith("GET /api/platform/"):
            scoped.setdefault(base, {})[persona] = v
    out = dict(responses)
    for base, answers in scoped.items():
        first = json.dumps(next(iter(answers.values())), sort_keys=True)
        if len(answers) > 1 and all(json.dumps(v, sort_keys=True) == first for v in answers.values()):
            for persona in answers:
                del out[f"{base}#{persona}"]
            out[base] = next(iter(answers.values()))
    return out


def main() -> int:
    # Demo sign-in exists only in demo mode (B7); the recorder writes nothing but what-ifs.
    os.environ.setdefault("DEMO_MODE", "1")
    os.environ.setdefault("READ_ONLY", "0")
    os.environ.setdefault("RATE_LIMIT_PER_MIN", "0")
    engine = make_engine(os.environ["DATABASE_URL"])
    init_db(engine)
    Session = sessionmaker(bind=engine, autoflush=False)
    svc = get_service()
    db = Session()
    seed(db, svc)
    db.close()
    platform_core.init_platform_db()
    with platform_core.SessionLocal() as pdb:
        seed_platform(pdb)

    def _db():
        s = Session()
        try:
            yield s
        finally:
            s.close()

    api_main.init_db = lambda: init_db(engine)
    config.COOKIE_SECURE = False          # the in-process client speaks plain http
    app.dependency_overrides[get_db] = _db
    responses: dict[str, object] = {}

    with TestClient(app) as c:
        def get(url):
            r = c.get(url)
            if r.status_code == 200:
                responses[key("GET", url)] = r.json()
            return r

        def sign_in(persona):
            c.cookies.clear()
            r = c.post("/api/auth/demo-login", json={"persona": persona})
            assert r.status_code == 200, r.text
            responses[f"GET /api/auth/me#{persona}"] = r.json()

        c.cookies.clear()
        get("/api/public/landing")
        get("/api/public/summary")
        for persona in ("meera", "asha"):
            sign_in(persona)
        sign_in("rohan")
        applicants = get("/api/applicants?limit=10000").json()
        for limit in (50, 100, 200, 500):
            get(f"/api/applicants?limit={limit}")
        for a in applicants:
            get(f"/api/applicants/{a['applicant_id']}")
        for url in ("/api/portfolio/summary", "/api/officer/attention", "/api/audit?limit=20", "/api/audit?limit=300",
                    "/api/model-card", "/api/sim/status", "/api/constellation", "/api/research/results",
                    "/api/research/claims", "/api/research/provenance", "/api/research/comprehension",
                    "/api/ledger/verify",
                    "/api/ledger/entries?limit=60&table=score_logs", "/api/ledger/entries?limit=60&table=audit_events",
                    "/api/ledger/entries?limit=60&table=consent_events", "/api/ledger/entries?limit=60&table=case_events"):
            get(url)
        get("/api/ledger/entries?limit=60&table=auth_events")
        sign_in("asha")
        me = get("/api/me/applicant").json()
        passport = get("/api/me/passport").json()
        get(f"/api/verify/{passport['verification_code']}")
        get(f"/api/public/verify/{passport['verification_code']}")
        get("/api/me/timeline")
        get("/api/me/data-sources")
        # The passport page lists the applicant's businesses (none in the core seed): offline it gets [].
        if get("/api/platform/enterprises").status_code != 200:
            responses[key("GET", "/api/platform/enterprises")] = []
        get(f"/api/applicants/{me['applicant_id']}/passport")

        # The Platform workspace, once per demo account.
        def platform(persona, urls, staff_sign_in=None):
            if staff_sign_in:
                c.cookies.clear()
                r = c.post("/api/auth/demo-staff", json={"employee_id": staff_sign_in})
                assert r.status_code == 200, r.text
                responses[f"GET /api/auth/me#{persona}"] = r.json()
            else:
                sign_in(persona)
            listed = c.get("/api/platform/enterprises")
            rows = listed.json() if listed.status_code == 200 else []
            first = rows[0]["id"] if rows else None
            wanted = list(PLATFORM_COMMON) + list(urls)
            if first is not None:
                wanted += [f"/api/platform/enterprises/{e['id']}/{part}" for e in rows for part in PLATFORM_ENTERPRISE]
                wanted += [f"/api/platform/workflows?enterprise_id={e['id']}" for e in rows]
                wanted += [f"/api/platform/workflow-templates?enterprise_id={e['id']}" for e in rows]
            editions = ["rbi-cf-2026-04", "rbi-cf-2026-06", "rbi-cf-2026-07-01", "rbi-cf-2026-07-15", "rbi-cf-2026-10"]
            wanted += [f"/api/platform/legal/chat/compare?earlier={e1}&later={e2}"
                       for i, e1 in enumerate(editions) for e2 in editions[i + 1:]]
            for url in dict.fromkeys(wanted):
                url = url.replace("{E}", str(first))
                r = c.get(url)
                if r.status_code == 200:
                    responses[f"{key('GET', url)}#{persona}"] = r.json()
            if first is not None and persona != "asha":
                workflows = c.get(f"/api/platform/workflows?enterprise_id={first}")
                for w in (workflows.json() if workflows.status_code == 200 else [])[:3]:
                    r = c.get(f"/api/platform/workflows/{w['id']}")
                    if r.status_code == 200:
                        responses[f"GET /api/platform/workflows/{w['id']}#{persona}"] = r.json()
                cohorts = c.get("/api/platform/cohorts")
                for cohort in (cohorts.json() if cohorts.status_code == 200 else [])[:3]:
                    for url in (f"/api/platform/cohorts/{cohort['id']}", f"/api/platform/cohort-reviews?cohort_id={cohort['id']}"):
                        r = c.get(url)
                        if r.status_code == 200:
                            responses[f"{key('GET', url)}#{persona}"] = r.json()
            samples = c.get("/api/platform/samples")
            if samples.status_code == 200 and samples.json() and "POST /api/platform/observatory/explore" not in responses:
                sample = samples.json()[2 if len(samples.json()) > 2 else 0]
                r = c.post("/api/platform/observatory/explore", json={**OBSERVATORY_BODY, "features": sample["features"]})
                if r.status_code == 200:
                    responses["POST /api/platform/observatory/explore"] = r.json()

        platform("asha", PLATFORM_APPLICANT)
        platform("rohan", PLATFORM_STAFF)
        platform("meera", PLATFORM_RESEARCH)
        platform("AD-100", PLATFORM_STAFF, staff_sign_in="AD-100")
        sign_in("asha")

        # What-if: every applicant's own inputs (base position + neighbours), and the tour's move.
        card = responses[key("GET", "/api/model-card")]
        info = next(f for f in card["features"] if f["feature"] == WHATIF_FEATURE)
        step = (info["max"] - info["min"]) / 100
        moved = dict(me["features"])
        moved[WHATIF_FEATURE] = info["min"] + round(WHATIF_FRACTION * 100) * step
        bodies = [responses[key("GET", f"/api/applicants/{a['applicant_id']}")]["features"] for a in applicants] + [moved]
        # /improve estimates each suggested change on its own: Asha's inputs with one change.
        mine = responses[key("GET", f"/api/applicants/{me['applicant_id']}")]
        latest = (mine.get("history") or [{}])[0]
        for change in ((latest.get("recourse") or {}).get("changes") or [])[:3]:
            bodies.append({**me["features"], change["feature"]: change["suggested"]})
        for body in bodies:
            r = c.post("/api/whatif", json=body)
            responses[f"POST /api/whatif#{canonical(body)}"] = r.json()
        responses["POST /api/whatif"] = responses[f"POST /api/whatif#{canonical(me['features'])}"]

    app.dependency_overrides.clear()
    responses = dedupe(responses)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    doc = {
        "recorded_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "model_version": svc.version,
        "seed": "scripts/seed_demo.py (src/demo_seed.py, 12 applicants, fixed timestamps)",
        "note": "Answers recorded from the seeded demo through the real API. Offline demo data, not live.",
        "whatif_move": {"feature": WHATIF_FEATURE, "fraction": WHATIF_FRACTION},
        "responses": responses,
    }
    OUT.write_text(json.dumps(doc, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(responses)} responses, {OUT.stat().st_size // 1024} KB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
