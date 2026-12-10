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
"""
import json
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from src import config  # noqa: E402
from src.api import main as api_main  # noqa: E402
from src.api.main import app  # noqa: E402
from src.api.service import get_service  # noqa: E402
from src.db.session import get_db, init_db, make_engine  # noqa: E402
from src.demo_seed import seed  # noqa: E402

OUT = ROOT / "frontend" / "public" / "demo" / "fixtures.json"
# The tour's what-if beat moves this slider to this fraction of its range (src/demo/script.ts).
WHATIF_FEATURE, WHATIF_FRACTION = "transaction_frequency", 0.3


def canonical(body: dict) -> str:
    def norm(v):
        f = round(float(v), 6)
        return int(f) if f.is_integer() else f
    return json.dumps({k: norm(v) for k, v in sorted(body.items())}, separators=(",", ":"))


def key(method: str, url: str) -> str:
    parts = urlsplit(url)
    query = urlencode(sorted(parse_qsl(parts.query)))
    return f"{method} {parts.path}{'?' + query if query else ''}"


def main() -> int:
    # Demo sign-in exists only in demo mode (B7); the recorder writes nothing but what-ifs.
    os.environ.setdefault("DEMO_MODE", "1")
    os.environ.setdefault("READ_ONLY", "0")
    os.environ.setdefault("RATE_LIMIT_PER_MIN", "0")
    tmp = Path(tempfile.mkdtemp(prefix="creditsetu-demo-"))
    engine = make_engine(f"sqlite:///{tmp / 'demo.db'}")
    init_db(engine)
    Session = sessionmaker(bind=engine, autoflush=False)
    svc = get_service()
    db = Session()
    seed(db, svc)
    db.close()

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
                    "/api/research/claims", "/api/research/provenance", "/api/ledger/verify",
                    "/api/ledger/entries?limit=60&table=score_logs", "/api/ledger/entries?limit=60&table=audit_events",
                    "/api/ledger/entries?limit=60&table=consent_events", "/api/ledger/entries?limit=60&table=case_events"):
            get(url)
        get("/api/ledger/entries?limit=60&table=auth_events")
        sign_in("asha")
        me = get("/api/me/applicant").json()
        passport = get("/api/me/passport").json()
        get(f"/api/verify/{passport['verification_code']}")
        get("/api/me/timeline")
        get("/api/me/data-sources")
        # The passport page lists the applicant's businesses (none in the core seed): offline it gets [].
        if get("/api/platform/enterprises").status_code != 200:
            responses[key("GET", "/api/platform/enterprises")] = []
        get(f"/api/applicants/{me['applicant_id']}/passport")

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
