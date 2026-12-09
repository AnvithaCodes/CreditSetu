"""Public demo: reset to the seeded state, plus the read-only guard and the rate limiter."""

import asyncio
import threading
import time

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session
from starlette.middleware.base import BaseHTTPMiddleware

from src import config
from src import demo_review_requests
from src.api.service import ScoringService, get_service
from src.db.session import get_db
from src.demo_seed import seed
from src.live import publish_summary
from src.simulator import simulator

router = APIRouter(tags=["demo"])
_last_reset = {"at": 0.0}
_reset_lock = threading.Lock()


@router.post(
    "/demo/reset",
    summary="Reset the public demo to its seeded state (DEMO_MODE only)",
    description="Stops the simulator, empties every application table and re-seeds the twelve demo "
                "applicants with fixed inputs and timestamps (src/demo_seed.py), so the ledger is "
                "the same as after a fresh `scripts/seed_demo.py`. Exists only when the server runs "
                "with DEMO_MODE=1 (404 otherwise); at most once per DEMO_RESET_COOLDOWN_S (429).",
    responses={404: {"description": "Not a demo deployment"}, 429: {"description": "Reset too soon"}},
)
async def demo_reset(db: Session = Depends(get_db), svc: ScoringService = Depends(get_service)):
    if not config.demo_mode():
        raise HTTPException(404, "Not found")
    with _reset_lock:
        wait = config.DEMO_RESET_COOLDOWN_S - (time.monotonic() - _last_reset["at"])
        if _last_reset["at"] and wait > 0:
            raise HTTPException(429, f"The demo was reset a moment ago; try again in {wait:.0f} s",
                                headers={"Retry-After": str(int(wait) + 1)})
        _last_reset["at"] = time.monotonic()
    await simulator.stop()
    summary = await asyncio.to_thread(seed, db, svc, True)
    demo_review_requests.clear_review_requests()
    try:
        publish_summary(db)
    except Exception:                                   # noqa: BLE001 - never fail the reset
        pass
    return summary


class ReadOnlyMiddleware(BaseHTTPMiddleware):
    """Block writes in read-only mode, except explicitly safe demo operations."""

    async def dispatch(self, request: Request, call_next):
        temporary_review = (
            config.demo_mode()
            and config.read_only()
            and request.method == "POST"
            and request.url.path == "/api/me/review-request"
        )

        temporary_copilot_chat = (
          config.demo_mode()
          and config.read_only()
          and request.method == "POST"
          and request.url.path == "/api/assistant/chat"
        )

        if (
            config.read_only()
            and request.method in ("POST", "PUT", "PATCH", "DELETE")
            and request.url.path.startswith("/api/")
            and request.url.path not in config.READ_ONLY_ALLOWED
            and not temporary_review
            and not temporary_copilot_chat
        ):
            return JSONResponse(
                status_code=403,
                content={
                    "detail": "This is a read-only public demo: changes are not saved. "
                              "Run CreditSetu locally to try overrides, consent and scoring."
                },
            )

        return await call_next(request)


class RateLimitMiddleware(BaseHTTPMiddleware):
    """Token bucket per client (the peer address; uvicorn --proxy-headers resolves it from
    X-Forwarded-For only for trusted proxies, FORWARDED_ALLOW_IPS):
    RATE_LIMIT_PER_MIN requests a minute, bursts up to that many. 0 turns it off."""

    def __init__(self, app):
        super().__init__(app)
        self.buckets: dict[str, tuple[float, float]] = {}
        self.lock = threading.Lock()

    def _client(self, request: Request) -> str:
        # Never trust a client-supplied X-Forwarded-For here; see the class docstring.
        return request.client.host if request.client else "unknown"

    async def dispatch(self, request: Request, call_next):
        limit = config.rate_limit_per_min()
        if limit <= 0 or not request.url.path.startswith("/api/"):
            return await call_next(request)
        now = time.monotonic()
        key = self._client(request)
        with self.lock:
            tokens, last = self.buckets.get(key, (float(limit), now))
            tokens = min(float(limit), tokens + (now - last) * limit / 60.0)
            if tokens < 1.0:
                retry = max(1, int((1.0 - tokens) * 60.0 / limit) + 1)
                self.buckets[key] = (tokens, now)
                return JSONResponse(status_code=429, headers={"Retry-After": str(retry)},
                                    content={"detail": f"Too many requests; try again in {retry} s"})
            self.buckets[key] = (tokens - 1.0, now)
            if len(self.buckets) > 10_000:              # forget idle clients (their buckets are full)
                for k in [k for k, (_, t) in self.buckets.items() if now - t > 60.0]:
                    del self.buckets[k]
        return await call_next(request)
