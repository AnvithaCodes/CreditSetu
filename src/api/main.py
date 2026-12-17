"""
CreditSetu API

    uvicorn src.api.main:app --reload

Serves the JSON API under /api and, when frontend/dist exists (npm run build), the React
dashboard at / -- so the full demo is one process.
"""

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.openapi.docs import get_redoc_html, get_swagger_ui_html
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
import logging

from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from src import config
from fastapi import Depends

from src import security
from src.api.deps import current_user, require
from src.api.origin_guard import OriginGuardMiddleware
from src.api.security_headers import SecurityHeadersMiddleware
from src.api import security_endpoints
from src.api.routes import auth, constellation, demo, identity, ledger, live, me, officer, public, research, score, voice
from src.assistant import router as assistant_router
from src.api.service import ModelNotTrainedError, get_service
from src.db.session import init_db
from src.simulator import simulator
from src.platform_app import (
    admin, compliance, core, document_review, financing, geography, importer, intelligence,
    legal_chat, model_lab, newsroom, recovery, registry, roles, science, scoring, translation, workflow, workspace_records,
)


# Start-up warm-up state, reported by /api/health ("off" | "warming" | "ready" | "failed").
WARMUP = {"regulatory_index": "off"}


def _warm_regulatory_index() -> None:
    """Parse the official-document corpus and build the retrieval index in the background, so
    the first regulatory request after a deploy does not wait ~30 s (cold parse + index on a
    laptop). The API is healthy immediately; CREDITSETU_WARM_LEGAL=0 turns this off (tests)."""
    import os
    import threading
    if os.getenv("CREDITSETU_WARM_LEGAL", "1").strip() == "0":
        WARMUP["regulatory_index"] = "off"
        return
    WARMUP["regulatory_index"] = "warming"

    def warm():
        try:
            from src.platform_app import legal_chat, regulatory_corpus
            legal_chat._index(regulatory_corpus.snapshot_key())
            WARMUP["regulatory_index"] = "ready"
        except Exception:                                   # warming is best effort only
            WARMUP["regulatory_index"] = "failed"
            logging.getLogger(__name__).exception("regulatory index warm-up failed")

    threading.Thread(target=warm, name="warm-regulatory-index", daemon=True).start()


@asynccontextmanager
async def lifespan(app: FastAPI):
    security.check_production_config()      # fail fast: production needs a strong SECRET_KEY
    from src.otp.providers import log_startup_status
    log_startup_status()                    # loud warning when sign-up codes cannot be sent
    security_endpoints.log_startup_status() # says so when security.txt is not served
    init_db()
    core.init_platform_db()
    core.ensure_first_admin()
    _warm_regulatory_index()
    try:
        yield
    finally:
        await simulator.stop()        # never leave the demo simulator running past shutdown


class _StreamSafeGZipMiddleware(GZipMiddleware):
    """Compress HTML, CSS, JS and JSON without buffering SSE event streams."""

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            headers = dict(scope.get("headers") or ())
            accept = headers.get(b"accept", b"").decode("latin-1")
            path = scope.get("path", "")
            if "text/event-stream" in accept or path.startswith(
                ("/api/public/stream", "/api/stream/", "/api/assistant/chat")
            ):
                return await self.app(scope, receive, send)
        return await super().__call__(scope, receive, send)


# The docs routes are registered below and checked per request (config.api_docs_enabled), so
# APP_ENV=production answers 404 for /docs, /redoc and /openapi.json.
app = FastAPI(
    title="CreditSetu API",
    version="2.0",
    description="Calibrated, explainable alternative-credit decision support "
                "(research prototype on synthetic data).",
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    telemetry={
        "tracing": False,
        "metrics": False,
        "logs": False,
    },
)
app.add_middleware(demo.ReadOnlyMiddleware)
app.add_middleware(demo.RateLimitMiddleware)      # outermost after CORS: limits every /api call
app.add_middleware(
    CORSMiddleware,
    allow_origins=config.CORS_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=True,
)
app.add_middleware(_StreamSafeGZipMiddleware, minimum_size=500)
app.add_middleware(OriginGuardMiddleware)         # CSRF: unsafe /api methods only from allowed origins
app.add_middleware(SecurityHeadersMiddleware)     # outermost: every response, including errors and 429s
# Every /api route needs a signed-in account (cookie session), except: /api/health, the
# sign-in endpoints (/api/auth/*), public passport verification (/api/verify/{code}) and the
# public landing facts (/api/public/landing). Roles and ownership are checked per route
# (src/api/deps.py); router-level guards below are the floor, not the whole rule.
SIGNED_IN = [Depends(current_user)]
OFFICERS = [Depends(require("officer"))]
RESEARCH_STAFF = [Depends(require("researcher", "officer"))]

app.include_router(security_endpoints.router)     # POST /api/csp-report, /.well-known/security.txt
app.include_router(auth.router, prefix="/api")
app.include_router(public.router, prefix="/api")
app.include_router(identity.public_router, prefix="/api")
app.include_router(score.router, prefix="/api", dependencies=SIGNED_IN)
app.include_router(research.router, prefix="/api", dependencies=SIGNED_IN)
app.include_router(constellation.router, prefix="/api", dependencies=SIGNED_IN)
app.include_router(live.router, prefix="/api", dependencies=OFFICERS)
app.include_router(ledger.router, prefix="/api", dependencies=RESEARCH_STAFF)
app.include_router(identity.router, prefix="/api", dependencies=SIGNED_IN)
app.include_router(voice.router, prefix="/api", dependencies=SIGNED_IN)
app.include_router(me.router, prefix="/api", dependencies=SIGNED_IN)
app.include_router(officer.router, prefix="/api", dependencies=OFFICERS)
app.include_router(assistant_router.router, prefix="/api", dependencies=SIGNED_IN)
app.include_router(demo.router, prefix="/api", dependencies=SIGNED_IN)
for platform_module in (core, admin, financing, geography, intelligence, newsroom, model_lab,
                        science, workflow, compliance, document_review, legal_chat,
                        workspace_records, scoring, translation, importer, registry, roles):
    app.include_router(platform_module.router, prefix="/api/platform", dependencies=SIGNED_IN)
app.include_router(workflow.websocket_router, prefix="/api/platform")
app.include_router(registry.public_router, prefix="/api/public")



_default_openapi = app.openapi


def _openapi():
    """FastAPI gives a non-JSON response class the schema {"type": "string"} and then merges
    the documented frame model into it ({"type": "string", "$ref": ...}, unsatisfiable).
    The SSE route's 200 body is documented by its frame model alone."""
    if app.openapi_schema is None:
        schema = _default_openapi()
        live.drop_string_type_from_stream_schema(schema)
    return app.openapi_schema


app.openapi = _openapi


def _docs_or_404() -> None:
    if not config.api_docs_enabled():
        raise HTTPException(status_code=404, detail="Not Found")


@app.get("/openapi.json", include_in_schema=False)
def openapi_json():
    _docs_or_404()
    return JSONResponse(app.openapi())


@app.get("/docs", include_in_schema=False)
def swagger_docs():
    _docs_or_404()
    return get_swagger_ui_html(openapi_url="/openapi.json", title=f"{app.title} - Swagger UI")


@app.get("/redoc", include_in_schema=False)
def redoc_docs():
    _docs_or_404()
    return get_redoc_html(openapi_url="/openapi.json", title=f"{app.title} - ReDoc")


@app.exception_handler(ModelNotTrainedError)
async def _no_model(request: Request, exc: ModelNotTrainedError):
    return JSONResponse(status_code=503, content={"detail": str(exc)})


@app.get("/api/health")
def health(request: Request):
    try:
        getter = request.app.dependency_overrides.get(get_service, get_service)
        svc = getter()
        version = svc.version if svc else None
    except ModelNotTrainedError:
        version = None
    return {"status": "healthy" if version else "degraded", "model_loaded": version is not None,
            "model_version": version,
            "demo": {"mode": config.demo_mode(), "read_only": config.read_only(),
                     "rate_limit_per_min": config.rate_limit_per_min()},
            # CPU-heavy start-up work still running: benchmarks (CI Lighthouse) wait for "ready".
            "warmup": dict(WARMUP),
            # Which deployment answers: the deploy smoke check waits for the pushed commit.
            "release": {"env": config.app_env(), "commit": config.release_commit()}}


if config.FRONTEND_DIST.exists():
    app.mount("/assets", StaticFiles(directory=config.FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        candidate = config.FRONTEND_DIST / path
        if path and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(config.FRONTEND_DIST / "index.html")
