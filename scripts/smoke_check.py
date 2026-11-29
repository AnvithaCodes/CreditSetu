"""
Smoke-check a running CreditSetu deployment (the CI `compose` job runs it against
`docker compose up`; it works against any base URL):

    python scripts/smoke_check.py --base http://localhost:8000 [--wait 180]

Asserts: /api/health is healthy with the model loaded; signed-out requests to /api are 401;
"Try demo" sign-in as the researcher (Meera; the demo users come from scripts/seed_demo.py)
works; /api/model-card names a model version; /api/research/claims is backed by the FULL run
(source == "full") and every registered claim passes (34/34 today). Standard library only.
Exits 1 with the reason on the first failure.

The session cookies are Secure (COOKIE_SECURE=1), which a client must not send back over plain
http; this script is the client, so it reads Set-Cookie and sends the Cookie header itself.
"""
import argparse
import json
import sys
import time
import urllib.error
import urllib.request

EXPECTED_CLAIMS = 34


def get(base: str, path: str, cookie: str | None = None) -> dict:
    req = urllib.request.Request(f"{base}{path}", headers={"Cookie": cookie} if cookie else {})
    with urllib.request.urlopen(req, timeout=10) as res:
        if res.status != 200:
            raise AssertionError(f"{path}: HTTP {res.status}")
        return json.load(res)


def status(base: str, path: str) -> int:
    try:
        with urllib.request.urlopen(f"{base}{path}", timeout=10) as res:
            return res.status
    except urllib.error.HTTPError as exc:
        return exc.code


def demo_login(base: str, persona: str) -> str:
    """Sign in as a seeded demo user; returns the Cookie header carrying the access token."""
    req = urllib.request.Request(f"{base}/api/auth/demo-login", method="POST",
                                 data=json.dumps({"persona": persona}).encode(),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            cookies = res.headers.get_all("Set-Cookie") or []
    except urllib.error.HTTPError as exc:
        raise AssertionError(f"demo sign-in as {persona}: HTTP {exc.code} {exc.read()[:200]!r}") from exc
    access = next((c.split(";", 1)[0] for c in cookies if c.startswith("cs_access=")), None)
    assert access, "demo sign-in set no cs_access cookie"
    return access


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", default="http://localhost:8000")
    ap.add_argument("--wait", type=float, default=0, help="seconds to wait for /api/health first")
    ap.add_argument("--persona", default="meera", help="demo user to sign in as (asha | rohan | meera)")
    a = ap.parse_args(argv)
    base = a.base.rstrip("/")

    deadline = time.monotonic() + a.wait
    while True:
        try:
            health = get(base, "/api/health")
            if health.get("model_loaded"):
                break
            reason = f"model not loaded: {health}"
        except Exception as exc:  # noqa: BLE001
            reason = str(exc)
        if time.monotonic() >= deadline:
            print(f"FAIL /api/health: {reason}")
            return 1
        time.sleep(3)

    try:
        assert health["status"] == "healthy", f"/api/health status {health['status']!r}"
        code = status(base, "/api/research/claims")
        assert code == 401, f"signed-out /api/research/claims answered {code}, expected 401"
        cookie = demo_login(base, a.persona)
        card = get(base, "/api/model-card", cookie)
        assert card.get("model_version"), "/api/model-card has no model_version"
        claims = get(base, "/api/research/claims", cookie)
        assert claims["source"] == "full", f"claims backed by the {claims['source']!r} run, expected 'full'"
        passed = sum(1 for c in claims["claims"] if c["status"] == "PASS")
        total = len(claims["claims"])
        assert total == EXPECTED_CLAIMS, f"{total} claims registered, expected {EXPECTED_CLAIMS}"
        assert passed == total, f"only {passed}/{total} claims pass"
    except AssertionError as exc:
        print(f"FAIL {exc}")
        return 1
    print(f"OK health={health['status']} signed-out=401 signed-in={a.persona} model={card['model_version']} "
          f"claims source={claims['source']} file={claims['file']} {passed}/{total} PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
