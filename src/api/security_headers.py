"""Security response headers for every response (API and the served dashboard).

* Content-Security-Policy (CSP_MODE=enforce, the default) or -Report-Only (CSP_MODE=report-only,
  for a staged rollout); violations are POSTed to /api/csp-report and logged. The dashboard's
  one inline bootstrap script is allowed by its sha256, computed from frontend/dist/index.html
  at start-up so a rebuild never needs a code change. /docs and /redoc (Swagger and ReDoc load
  from a CDN) get no CSP; every other header still applies.
* X-Content-Type-Options: nosniff; X-Frame-Options: DENY (plus CSP frame-ancestors 'none').
* Referrer-Policy: strict-origin-when-cross-origin.
* Permissions-Policy: microphone for this origin only (voice commands); camera, geolocation,
  payment and USB off.
* Strict-Transport-Security only on https requests (behind a TLS proxy, uvicorn
  --proxy-headers turns X-Forwarded-Proto into the request scheme).
Pure ASGI, so streamed responses (SSE) pass through untouched.
"""
import base64
import hashlib
import logging
import re
from functools import lru_cache

from starlette.datastructures import MutableHeaders

from src import config

log = logging.getLogger(__name__)

TILE_HOSTS = "https://tile.openstreetmap.org"       # Leaflet base map (frontend/src/platform/Geography.tsx)
NO_CSP_PREFIXES = ("/docs", "/redoc")
PERMISSIONS_POLICY = "microphone=(self), camera=(), geolocation=(), payment=(), usb=()"
HSTS = "max-age=31536000; includeSubDomains"


@lru_cache(maxsize=1)
def inline_script_hashes() -> tuple[str, ...]:
    """sha256 sources for the inline <script> blocks of the built dashboard (none if unbuilt)."""
    index = config.FRONTEND_DIST / "index.html"
    if not index.is_file():
        return ()
    html = index.read_text(encoding="utf-8")
    bodies = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>(.*?)</script>", html, re.S)
    return tuple(f"'sha256-{base64.b64encode(hashlib.sha256(b.encode('utf-8')).digest()).decode()}'"
                 for b in bodies if b.strip())


def content_security_policy() -> str:
    scripts = " ".join(("'self'", *inline_script_hashes()))
    return "; ".join((
        "default-src 'self'",
        f"script-src {scripts}",
        # React and the prerendered landing set inline style attributes.
        "style-src 'self' 'unsafe-inline'",
        f"img-src 'self' data: blob: {TILE_HOSTS}",
        "font-src 'self' data:",
        "connect-src 'self'",
        "media-src 'self' blob: data:",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "report-uri /api/csp-report",
    ))


class SecurityHeadersMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope.get("path", "")
        https = scope.get("scheme") == "https"

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                h = MutableHeaders(scope=message)
                h.setdefault("X-Content-Type-Options", "nosniff")
                h.setdefault("X-Frame-Options", "DENY")
                h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
                h.setdefault("Permissions-Policy", PERMISSIONS_POLICY)
                if https:
                    h.setdefault("Strict-Transport-Security", HSTS)
                mode = config.csp_mode()
                if mode != "off" and not path.startswith(NO_CSP_PREFIXES):
                    name = "Content-Security-Policy" + ("-Report-Only" if mode == "report-only" else "")
                    h.setdefault(name, content_security_policy())
            await send(message)

        return await self.app(scope, receive, send_with_headers)
