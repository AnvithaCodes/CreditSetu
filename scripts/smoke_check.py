"""
Smoke-check a running CreditSetu deployment, end to end, from the outside:

    python scripts/smoke_check.py --base https://creditsetu-demo.onrender.com [--wait 600]
                                  [--expect-commit <sha>] [--summary report.md]

Used by CI twice: the `docker` job runs it against the freshly built image, and the
`deploy-smoke` workflow runs it against the live demo after each deploy (docs/DEPLOY.md).

1. Waits (up to --wait seconds, each request up to 90 s because a sleeping free instance takes
   about a minute to wake) until /api/health is healthy with the model loaded and, with
   --expect-commit, until it reports that commit (release.commit; Render sets RENDER_GIT_COMMIT).
2. Runs every check below and reports each one; exits 1 if any failed.

   * health: healthy, model loaded; which mode (public read-only demo, sandbox, or not a demo)
   * the dashboard page and the bundled demo data the app falls back to while the API is down
   * security headers on the page and on the API (CSP, frame, nosniff, referrer; HSTS on https)
   * a cross-site write is refused (CSRF origin check)
   * signed out, /api answers 401 and is not cacheable
   * API docs: 404 when APP_ENV=production, served otherwise
   * demo deployments: "Try demo" sign-in works, signed-in answers carry Cache-Control: no-store,
     the model card names a version, all registered research claims pass on the full run; on the
     read-only demo a write is refused with 403
   * security.txt: well-formed when published (a warning, not a failure, when it is not set up)

Standard library only. The session cookies are Secure, which a client must not send back over
plain http (the docker job); this script is the client, so it sends the Cookie header itself.
"""
import argparse
import json
import sys
import time
import urllib.error
import urllib.request

EXPECTED_CLAIMS = 34
WAKE_TIMEOUT_S = 90
TIMEOUT_S = 20


class Response:
    def __init__(self, status: int, headers, body: bytes):
        self.status, self.headers, self.body = status, headers, body

    def header(self, name: str) -> str:
        return self.headers.get(name, "") if self.headers else ""

    def json(self):
        return json.loads(self.body)


def request(base: str, path: str, *, method: str = "GET", body: dict | None = None,
            headers: dict | None = None, timeout: float = TIMEOUT_S) -> Response:
    """Any HTTP status comes back as a Response; only a network failure raises."""
    data = json.dumps(body).encode() if body is not None else None
    hdrs = {"User-Agent": "creditsetu-smoke-check", **({"Content-Type": "application/json"} if data else {}),
            **(headers or {})}
    req = urllib.request.Request(f"{base}{path}", data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return Response(res.status, res.headers, res.read())
    except urllib.error.HTTPError as exc:
        return Response(exc.code, exc.headers, exc.read())


class Report:
    def __init__(self):
        self.rows: list[tuple[str, str, str]] = []

    def add(self, result: str, name: str, detail: str = "") -> None:
        self.rows.append((result, name, detail))
        print(f"{result:<4} {name}" + (f": {detail}" if detail else ""), flush=True)

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        self.add("PASS" if ok else "FAIL", name, detail)
        return ok

    @property
    def failed(self) -> list[tuple[str, str, str]]:
        return [r for r in self.rows if r[0] == "FAIL"]

    def markdown(self, base: str) -> str:
        lines = [f"## Smoke check: {base}", "", "| Result | Check | Detail |", "|---|---|---|"]
        lines += [f"| {r} | {n} | {d.replace('|', '/')} |" for r, n, d in self.rows]
        verdict = f"**FAIL**: {len(self.failed)} check(s) failed." if self.failed else "**PASS**: every check passed."
        return "\n".join(lines + ["", verdict, ""])


def wait_for_deploy(base: str, wait_s: float, expect_commit: str | None, report: Report) -> dict | None:
    """The health document once the deployment is up (and is the expected commit), else None."""
    deadline = time.monotonic() + wait_s
    reason, warned = "", False
    while True:
        try:
            res = request(base, "/api/health", timeout=WAKE_TIMEOUT_S)
            health = res.json() if res.status == 200 else None
            commit = ((health or {}).get("release") or {}).get("commit")
            if health is None:
                reason = f"/api/health answered HTTP {res.status}"
            elif not health.get("model_loaded"):
                reason = f"model not loaded yet: status {health.get('status')!r}"
            elif expect_commit and commit and not expect_commit.startswith(commit[:12]) \
                    and not commit.startswith(expect_commit[:12]):
                reason = f"live commit is {commit[:12]}, waiting for {expect_commit[:12]}"
            else:
                if expect_commit and not commit and not warned:
                    report.add("WARN", "deployed commit", "the server does not report its commit "
                               "(no RENDER_GIT_COMMIT / GIT_COMMIT); checking whatever is live")
                    warned = True
                if expect_commit and commit:
                    report.add("PASS", "deployed commit", f"{commit[:12]} is live")
                return health
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            reason = f"/api/health unreachable: {exc}"
        if time.monotonic() >= deadline:
            report.add("FAIL", "deployment up", reason)
            return None
        print(f".... {reason}", flush=True)
        time.sleep(10)


def demo_login(base: str, persona: str) -> tuple[str | None, str]:
    """(Cookie header with the access token, detail)."""
    res = request(base, "/api/auth/demo-login", method="POST", body={"persona": persona})
    if res.status != 200:
        return None, f"HTTP {res.status} {res.body[:160]!r}"
    cookies = res.headers.get_all("Set-Cookie") or []
    access = next((c.split(";", 1)[0] for c in cookies if c.startswith("cs_access=")), None)
    return access, "signed in" if access else "no cs_access cookie was set"


def check_headers(report: Report, label: str, res: Response, https: bool) -> None:
    csp = res.header("Content-Security-Policy")
    problems = []
    if "default-src 'self'" not in csp or "frame-ancestors 'none'" not in csp:
        problems.append("Content-Security-Policy missing or weakened")
    if res.header("X-Frame-Options") != "DENY":
        problems.append("X-Frame-Options is not DENY")
    if res.header("X-Content-Type-Options") != "nosniff":
        problems.append("X-Content-Type-Options is not nosniff")
    if not res.header("Referrer-Policy"):
        problems.append("no Referrer-Policy")
    if https and not res.header("Strict-Transport-Security").startswith("max-age="):
        problems.append("no Strict-Transport-Security on https")
    report.check(f"security headers ({label})", not problems, "; ".join(problems) or "present")


def run_checks(base: str, health: dict, persona: str, report: Report) -> None:
    https = base.startswith("https://")
    demo = health.get("demo") or {}
    release = health.get("release") or {}
    env = release.get("env", "unknown")
    mode = ("public read-only demo" if demo.get("mode") and demo.get("read_only") else
            "sandbox (writable, reseeds on restart)" if demo.get("mode") else "not a demo")
    report.check("health", health.get("status") == "healthy" and bool(health.get("model_loaded")),
                 f"status={health.get('status')} model={health.get('model_version')} env={env} mode={mode}")

    page = request(base, "/")
    report.check("dashboard page", page.status == 200 and b'id="root"' in page.body
                 and "text/html" in page.header("Content-Type"), f"HTTP {page.status}")
    check_headers(report, "page", page, https)
    check_headers(report, "api", request(base, "/api/health"), https)

    fixtures = request(base, "/demo/fixtures.json")
    try:
        recorded = fixtures.json().get("recorded_at", "?") if fixtures.status == 200 else None
    except ValueError:
        recorded = None
    report.check("offline demo data", recorded is not None,
                 f"recorded {recorded}" if recorded else f"/demo/fixtures.json HTTP {fixtures.status}")

    cross = request(base, "/api/auth/logout", method="POST", body={}, headers={"Origin": "https://evil.example"})
    report.check("cross-site write refused", cross.status == 403, f"HTTP {cross.status}")

    anon = request(base, "/api/research/claims")
    report.check("signed out is 401, not cached", anon.status == 401 and anon.header("Cache-Control") == "no-store",
                 f"HTTP {anon.status}, Cache-Control {anon.header('Cache-Control')!r}")

    docs = [request(base, p).status for p in ("/docs", "/redoc", "/openapi.json")]
    if env == "production":
        report.check("API docs hidden in production", docs == [404, 404, 404], f"HTTP {docs}")
    else:
        report.check("API docs served", docs == [200, 200, 200], f"HTTP {docs} (APP_ENV={env})")

    if demo.get("mode"):
        cookie, detail = demo_login(base, persona)
        if report.check(f"Try demo sign-in ({persona})", cookie is not None, detail):
            signed = {"Cookie": cookie}
            card = request(base, "/api/model-card", headers=signed)
            report.check("signed-in answers are not cached", card.header("Cache-Control") == "no-store",
                         f"Cache-Control {card.header('Cache-Control')!r}")
            version = card.json().get("model_version") if card.status == 200 else None
            report.check("model card", bool(version), version or f"HTTP {card.status}")
            claims_res = request(base, "/api/research/claims", headers=signed)
            if claims_res.status == 200:
                claims = claims_res.json()
                passed = sum(1 for c in claims["claims"] if c["status"] == "PASS")
                total = len(claims["claims"])
                report.check("research claims", claims["source"] == "full" and total == EXPECTED_CLAIMS
                             and passed == total, f"{passed}/{total} pass, source {claims['source']!r} "
                             f"(expected {EXPECTED_CLAIMS}/{EXPECTED_CLAIMS} on the full run)")
            else:
                report.check("research claims", False, f"HTTP {claims_res.status}")
            if demo.get("read_only"):
                write = request(base, "/api/me/application", method="POST", body={}, headers=signed)
                report.check("read-only: writes refused", write.status == 403 and b"read-only" in write.body,
                             f"HTTP {write.status}")
            else:
                report.add("SKIP", "read-only: writes refused", "sandbox mode: writes are allowed by design")
    else:
        report.add("SKIP", "demo checks", "not a demo deployment (DEMO_MODE is off)")

    txt = request(base, "/.well-known/security.txt")
    if txt.status == 200:
        text = txt.body.decode("utf-8", "replace")
        report.check("security.txt", "Contact:" in text and "Expires:" in text, "Contact and Expires present")
    else:
        report.add("WARN", "security.txt", f"HTTP {txt.status}: set SECURITY_CONTACT to publish it")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", default="http://localhost:8000")
    ap.add_argument("--wait", type=float, default=0, help="seconds to wait for the deployment first")
    ap.add_argument("--expect-commit", default="", help="wait until /api/health reports this commit")
    ap.add_argument("--persona", default="meera", help="demo user to sign in as (asha | rohan | meera)")
    ap.add_argument("--summary", default="", help="append a Markdown report here (e.g. $GITHUB_STEP_SUMMARY)")
    a = ap.parse_args(argv)
    base = a.base.rstrip("/")
    report = Report()
    health = wait_for_deploy(base, a.wait, a.expect_commit or None, report)
    if health is not None:
        try:
            run_checks(base, health, a.persona, report)
        except (urllib.error.URLError, TimeoutError, OSError, ValueError, KeyError) as exc:
            report.add("FAIL", "smoke check", f"stopped early: {type(exc).__name__}: {exc}")
    if a.summary:
        with open(a.summary, "a", encoding="utf-8") as fh:
            fh.write(report.markdown(base) + "\n")
    if report.failed:
        print(f"FAIL: {len(report.failed)} check(s) failed")
        return 1
    print("OK: every check passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
