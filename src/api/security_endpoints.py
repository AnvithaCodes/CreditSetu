"""Two public security endpoints: browser CSP violation reports, and security.txt (RFC 9116).

POST /api/csp-report
    Browsers send Content-Security-Policy violations here through report-uri (application/csp-report,
    one {"csp-report": {...}} object). The Reporting API format (application/reports+json, a list
    of reports) is accepted too, for when report-to is added (see src/api/security_headers.py). Each violation
    is logged as one JSON line on the "creditsetu.csp" logger and never stored. Only the fields
    needed to find the cause are kept: the directive, the blocked resource, the page and the source
    location. URLs lose their query string and fragment (they can carry reset codes or tokens), and
    script samples and the referrer are dropped. Bodies over 16 KB are refused (413) and at most 20
    reports a request are read. No sign-in is needed (the browser sends no session cookie with a
    report). The read-only demo accepts it (config.READ_ONLY_ALLOWED), and the per-client rate
    limit for /api applies. Always 204, so the endpoint tells a caller nothing.

GET /.well-known/security.txt   (and /security.txt, which redirects there)
    Who to tell about a vulnerability. Contact comes from SECURITY_CONTACT (comma-separated https:
    or mailto: URIs; a bare e-mail address becomes mailto:). Without it the file is not served
    (404): a security.txt without a working contact is worse than none. Expires is fixed in
    config.SECURITY_TXT_EXPIRES and must be renewed before it lapses (tests/test_security_endpoints.py
    fails once it has, or when it is set more than a year ahead).
"""
import json
import logging
from urllib.parse import urlsplit

from fastapi import APIRouter, Request
from fastapi.responses import PlainTextResponse, RedirectResponse, Response

from src import config

log = logging.getLogger(__name__)
csp_log = logging.getLogger("creditsetu.csp")

router = APIRouter()

MAX_REPORT_BYTES = 16 * 1024
MAX_REPORTS = 20
MAX_FIELD = 200
POLICY_URL = "https://github.com/AnvithaCodes/CreditSetu/blob/main/SECURITY.md"


# --- CSP violation reports ---------------------------------------------------------------------
def _clip(value) -> str:
    text = " ".join(str(value).split())
    return text[:MAX_FIELD]


def _where(value) -> str:
    """A URL without query string or fragment. CSP keywords ('inline', 'eval', ...) pass through,
    and a data: or blob: URL keeps only its scheme."""
    text = str(value or "").strip()
    if not text:
        return ""
    parts = urlsplit(text)
    if parts.scheme in {"data", "blob"}:
        return parts.scheme
    if parts.scheme in {"http", "https", "ws", "wss"} and parts.netloc:
        return _clip(f"{parts.scheme}://{parts.netloc}{parts.path}")
    return _clip(text.split("?", 1)[0].split("#", 1)[0])


def _violation(report: dict) -> dict | None:
    """The kept fields of one violation, from either report format, or None if it is not one."""
    if not isinstance(report, dict):
        return None
    if isinstance(report.get("csp-report"), dict):                       # report-uri
        r = report["csp-report"]
        fields = {
            "directive": r.get("effective-directive") or r.get("violated-directive"),
            "blocked": _where(r.get("blocked-uri")),
            "document": _where(r.get("document-uri")),
            "source": _where(r.get("source-file")),
            "line": r.get("line-number"), "column": r.get("column-number"),
            "disposition": r.get("disposition"),
        }
    elif report.get("type") == "csp-violation" and isinstance(report.get("body"), dict):   # Reporting API
        b = report["body"]
        fields = {
            "directive": b.get("effectiveDirective"),
            "blocked": _where(b.get("blockedURL")),
            "document": _where(b.get("documentURL") or report.get("url")),
            "source": _where(b.get("sourceFile")),
            "line": b.get("lineNumber"), "column": b.get("columnNumber"),
            "disposition": b.get("disposition"),
        }
    else:
        return None
    kept = {}
    for key, value in fields.items():
        if value in (None, ""):
            continue
        kept[key] = value if isinstance(value, int) and not isinstance(value, bool) else _clip(value)
    return kept if kept.get("directive") else None


async def _read_capped(request: Request) -> bytes | None:
    """The body, or None when it is larger than MAX_REPORT_BYTES (declared or actual)."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > MAX_REPORT_BYTES:
        return None
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_REPORT_BYTES:
            return None
    return bytes(body)


@router.post("/api/csp-report", status_code=204, include_in_schema=False)
async def csp_report(request: Request):
    body = await _read_capped(request)
    if body is None:
        return Response(status_code=413)
    try:
        payload = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError):
        payload = None
    reports = payload if isinstance(payload, list) else [payload]
    violations = [v for v in map(_violation, reports[:MAX_REPORTS]) if v]
    for violation in violations:
        csp_log.warning("CSP violation %s", json.dumps(violation, sort_keys=True))
    if not violations:
        csp_log.info("CSP report ignored: no violation in %d bytes", len(body))
    return Response(status_code=204)


# --- security.txt --------------------------------------------------------------------------------
def contacts() -> list[str]:
    """SECURITY_CONTACT as RFC 9116 Contact URIs (https: or mailto:); anything else is skipped."""
    found = []
    for raw in config.security_contact().split(","):
        value = raw.strip()
        if not value:
            continue
        if "@" in value and ":" not in value:
            value = f"mailto:{value}"
        if value.startswith("mailto:") or (value.startswith("https://") and urlsplit(value).netloc):
            found.append(value)
        else:
            log.warning("SECURITY_CONTACT entry skipped (use https: or mailto:): %r", value)
    return found


def security_txt() -> str | None:
    found = contacts()
    if not found:
        return None
    lines = [f"Contact: {c}" for c in found]
    lines.append(f"Expires: {config.SECURITY_TXT_EXPIRES}")
    origin = config.public_origin()
    if origin.startswith("https://"):
        lines.append(f"Canonical: {origin}/.well-known/security.txt")
    lines += [f"Policy: {POLICY_URL}", "Preferred-Languages: en"]
    return "\n".join(lines) + "\n"


def log_startup_status() -> None:
    if not contacts():
        log.info("security.txt is not served: set SECURITY_CONTACT (https: or mailto:) to publish it")


@router.get("/.well-known/security.txt", include_in_schema=False)
def well_known_security_txt():
    text = security_txt()
    if text is None:
        return PlainTextResponse("security.txt is not configured on this server (SECURITY_CONTACT).\n",
                                 status_code=404)
    return PlainTextResponse(text, headers={"Cache-Control": "max-age=86400"})


@router.get("/security.txt", include_in_schema=False)
def legacy_security_txt():
    return RedirectResponse("/.well-known/security.txt", status_code=301)
