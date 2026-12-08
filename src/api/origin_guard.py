"""CSRF defence in depth for the whole /api: unsafe methods must come from an allowed origin.

Session cookies are SameSite=Strict, so a browser does not send them on a cross-site request;
this guard adds an explicit check that does not depend on cookie attributes. A POST, PUT,
PATCH or DELETE to /api/* that carries an Origin header is accepted only when the origin is

* the same origin as the request (Origin host:port == Host), or
* listed in CORS_ORIGINS, or equal to CREDITSETU_PUBLIC_ORIGIN (a public origin behind a proxy).

Anything else, including the opaque ``Origin: null``, is refused with 403 before any route
runs. Requests without an Origin header (curl, server-to-server, the test client) are not
browser cross-site requests: modern browsers send Origin on every cross-origin unsafe request.
"""
import json
import os
from urllib.parse import urlsplit

from src import config

UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


def _allowed(origin: str, host: str) -> bool:
    if origin == "null":
        return False
    parsed = urlsplit(origin)
    if parsed.scheme not in {"http", "https"}:
        return False
    if host and parsed.netloc.lower() == host.lower():
        return True
    allow = {o.rstrip("/") for o in config.CORS_ORIGINS}
    public = os.getenv("CREDITSETU_PUBLIC_ORIGIN", "").strip().rstrip("/")
    if public:
        allow.add(public)
    return origin.rstrip("/") in allow


class OriginGuardMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if (scope["type"] == "http" and scope.get("method") in UNSAFE
                and scope.get("path", "").startswith("/api/")):
            headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
            origin = headers.get("origin")
            if scope.get("path", "").startswith("/api/platform/legal/"):
              print(
              f"[OriginGuard DEBUG] "
              f"method={scope.get('method')} "
              f"origin={origin!r} "
              f"host={headers.get('host')!r} "
              f"cors={config.CORS_ORIGINS!r}"
              )
            if origin is not None and not _allowed(origin.strip(), headers.get("host", "")):
                print(
                f"[OriginGuard] BLOCKED | "
                f"method={scope.get('method')} | "
                f"path={scope.get('path')} | "
                f"origin={origin!r} | "
                f"host={headers.get('host')!r} | "
                f"allowed_origins={config.CORS_ORIGINS!r}"
                )
                body = json.dumps({"detail": "Request origin is not allowed"}).encode()
                await send({"type": "http.response.start", "status": 403,
                            "headers": [(b"content-type", b"application/json"),
                                        (b"content-length", str(len(body)).encode())]})
                await send({"type": "http.response.body", "body": body})
                return
        return await self.app(scope, receive, send)
