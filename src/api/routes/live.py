"""Live decision stream (Server-Sent Events) and the seeded demo simulator."""

import asyncio
import json
from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from src import config
from src.api.schemas import LiveStreamFrame, SimStart, SimStatus
from src.api.service import get_service
from src.db.session import get_db, session_from_dependency
from src.live import Event, bus, publish_summary, summary_payload
from src.simulator import SimulatorBusy, SimulatorDisabled, simulator

router = APIRouter(tags=["live"])

PING_INTERVAL_S = 15.0       # keep-alive comment after this long without an event
# Uvicorn's graceful shutdown waits for open connections BEFORE the lifespan shutdown runs,
# so a lifespan hook can never end an open stream. Instead every stream ends after this
# long; EventSource reconnects by itself after RETRY_MS. Shutdown waits at most this long.
MAX_STREAM_S = 300.0
RETRY_MS = 3000
DISABLED_DETAIL = "Simulator disabled; set LIVE_SIM=1"


class EventStreamResponse(StreamingResponse):
    media_type = "text/event-stream"


def sse_frame(event: Event) -> str:
    data = json.dumps(event.data, separators=(",", ":"), ensure_ascii=False)
    return f"id: {event.id}\nevent: {event.event}\ndata: {data}\n\n"


def _db_dependency(app):
    return app.dependency_overrides.get(get_db, get_db)


def _summary_from_db(app) -> dict:
    with session_from_dependency(_db_dependency(app)) as db:
        return summary_payload(db)


STREAM_DESCRIPTION = f"""
Server-Sent Events feed of decisions as they are committed (live API traffic **and** the
seeded simulator). `text/event-stream`; send `Accept: text/event-stream`. Officer-side
operational view only: every number comes from the database rows just written.

**Frame format** (exactly):

```
id: <n>
event: <name>
data: <compact JSON>

```

`id` increases monotonically per server process. Every {PING_INTERVAL_S:g} s without an event
the server sends a keep-alive comment `: ping` (a line starting with `:`, ignored by
EventSource). On connect the stream immediately sends one `summary` computed from the
database, then relays events. Single process: each API worker has its own bus.

**Events** (payload schemas: `DecisionEvent`, `OverrideEvent`, `SummaryEvent`):

* `decision` -- a score row was committed (`POST /api/score`, `/rescore`, or the simulator):
  `{{score_id, applicant_id, reference, decision, probability, model_version, scored_at, source}}`;
  `source` is `live`, `simulation`, or null (legacy live).
* `override` -- an officer override was committed:
  `{{event_id, applicant_id, decision, previous_decision, actor, created_at}}`.
* `summary` -- sent on connect and after every decision / override:
  `{{at, total_scores, live_scores, simulation_scores, by_decision: {{APPROVE, REFER, REJECT}},
  simulation_running}}`; `by_decision` counts each applicant's LATEST score.

A slow client never blocks the server: each subscriber buffers at most 100 events and the
oldest are dropped on overflow (reconnect and use the `summary` to resynchronise).

`limit` (1-1000) closes the stream after that many events, the initial summary included
(for scripts and tests). Otherwise the stream runs until the client disconnects or for at
most {MAX_STREAM_S:g} s, whichever comes first; the first line is `retry: {RETRY_MS}`, so a
browser EventSource reconnects by itself (and gets a fresh `summary`). The bounded lifetime
also means a server shutdown never waits on an open stream for longer than that.
"""

STREAM_EXAMPLE = ('id: 1\nevent: summary\ndata: {"at":"2026-11-25T09:00:00+00:00","total_scores":3,'
                  '"live_scores":3,"simulation_scores":0,"by_decision":{"APPROVE":1,"REFER":1,'
                  '"REJECT":1},"simulation_running":false}\n\n')


async def _event_source(request: Request, limit: Optional[int], max_s: Optional[float] = None,
                        transform=None):
    """`transform(event) -> event | None` rewrites or drops frames (the public stream)."""
    keep = transform or (lambda e: e)
    max_s = MAX_STREAM_S if max_s is None else max_s       # read at call time (tests patch it)
    sub = bus.subscribe()        # before the summary, so nothing committed after it is missed
    # Reserve the summary's id BEFORE querying: any event published while the query runs
    # gets a larger id and is queued behind the summary, so ids on the wire only increase.
    summary_id = bus.next_id()
    loop = asyncio.get_running_loop()
    deadline = loop.time() + max_s
    try:
        summary = await asyncio.to_thread(_summary_from_db, request.app)
        yield f"retry: {RETRY_MS}\n\n"
        yield sse_frame(keep(Event(summary_id, "summary", summary)))
        sent = 1
        while limit is None or sent < limit:
            if await request.is_disconnected():
                break
            remaining = deadline - loop.time()
            if remaining <= 0:
                break            # bounded lifetime; the client reconnects after RETRY_MS
            wait_s = min(PING_INTERVAL_S, remaining)
            try:
                event = await sub.get(timeout=wait_s)
            except TimeoutError:
                if remaining <= PING_INTERVAL_S:
                    break
                yield ": ping\n\n"
                continue
            event = keep(event)
            if event is None:
                continue
            yield sse_frame(event)
            sent += 1
    finally:
        bus.unsubscribe(sub)


@router.get(
    "/stream/decisions",
    summary="Live decision stream (Server-Sent Events)",
    description=STREAM_DESCRIPTION,
    response_class=EventStreamResponse,
    responses={200: {
        "model": LiveStreamFrame,
        "description": "An endless text/event-stream of `decision`, `override` and `summary` "
                       "frames (schema: one frame, parsed). See the endpoint description.",
        "content": {"text/event-stream": {"example": STREAM_EXAMPLE}},
    }},
)
async def stream_decisions(
        request: Request,
        limit: Optional[int] = Query(None, ge=1, le=1000,
                                     description="Close the stream after this many events "
                                                 "(the initial summary counts)")):
    return EventStreamResponse(
        _event_source(request, limit), media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def drop_string_type_from_stream_schema(openapi: dict) -> None:
    """See src/api/main.py _openapi: leave the 200 text/event-stream schema as the $ref."""
    for path, item in openapi.get("paths", {}).items():
        if path.endswith("/stream/decisions"):
            schema = (item.get("get", {}).get("responses", {}).get("200", {})
                      .get("content", {}).get("text/event-stream", {}).get("schema", {}))
            if "$ref" in schema:
                schema.pop("type", None)


# --- simulator --------------------------------------------------------------------------
SIM_NOTE = (" Simulated rows are tagged source='simulation', live only in the operational "
            "database and never feed experiments or research claims. Requires LIVE_SIM=1 "
            "on the server; otherwise 403.")


@router.post(
    "/sim/start", response_model=SimStatus,
    summary="Start the seeded decision simulator",
    description="Start ONE background task that draws seeded synthetic applicants "
                "(`generate(seed=seed + batch_no, n=200)`, rows in order) and runs each through "
                "the real scoring path (`ScoringService.score` + `persist_score`), one every "
                "`interval_s` seconds, until stopped or `max_events` decisions are written. "
                "References are `SIM-<seed>-<k>`. Every decision appears on "
                "/api/stream/decisions." + SIM_NOTE + " 409 if already running.",
    responses={403: {"description": DISABLED_DETAIL},
               409: {"description": "Simulator already running"}},
)
async def sim_start(request: Request, body: SimStart = SimStart()):
    if not config.live_sim_enabled():
        raise HTTPException(403, DISABLED_DETAIL)
    if simulator.running:
        raise HTTPException(409, "Simulator already running; POST /api/sim/stop first")
    service = request.app.dependency_overrides.get(get_service, get_service)()
    try:
        simulator.start(service=service, db_dependency=_db_dependency(request.app),
                        interval_s=body.interval_s, seed=body.seed, max_events=body.max_events)
    except SimulatorDisabled:
        raise HTTPException(403, DISABLED_DETAIL)
    except SimulatorBusy as exc:
        raise HTTPException(409, str(exc))
    return simulator.status()


@router.post(
    "/sim/stop", response_model=SimStatus,
    summary="Stop the simulator",
    description="Cancel the simulator task and wait for it to finish (an in-flight decision "
                "completes its commit first). Idempotent when nothing is running." + SIM_NOTE,
    responses={403: {"description": DISABLED_DETAIL}},
)
async def sim_stop(request: Request):
    if not config.live_sim_enabled():
        raise HTTPException(403, DISABLED_DETAIL)
    if await simulator.stop():
        dependency = _db_dependency(request.app)

        def _publish():
            with session_from_dependency(dependency) as db:
                publish_summary(db)
        await asyncio.to_thread(_publish)
    return simulator.status()


@router.get(
    "/sim/status", response_model=SimStatus,
    summary="Simulator status",
    description="Whether the simulator is enabled (LIVE_SIM=1) and running, with the seed, "
                "interval, number of decisions written and start time of the current or last "
                "run. Always answers, even when disabled.",
)
async def sim_status():
    return simulator.status()
