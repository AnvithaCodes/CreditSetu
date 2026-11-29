"""
CreditSetu -- In-process event bus for the live decision stream (SSE)

    from src.live import bus
    sub = bus.subscribe()            # inside a running asyncio loop
    event = await sub.get(timeout=15)
    bus.unsubscribe(sub)

    bus.publish("decision", {...})   # from ANY thread (sync endpoints run in a threadpool)

Each subscriber owns an asyncio.Queue bound to the loop it subscribed on (maxsize 100).
publish() is thread-safe: it hands the event to each subscriber's loop with
loop.call_soon_threadsafe, and subscribers whose loop has closed are skipped (and
dropped). A slow subscriber never blocks a publisher: on overflow the OLDEST queued event
is discarded and the new one enqueued (the stream is a live view, not a delivery log --
the database is the record). Every event gets a monotonically increasing integer id.

Single process only: with several API workers each process has its own bus. That is the
honest scope of a demo stream; a broker (e.g. PostgreSQL LISTEN/NOTIFY) would be needed
to fan out across workers.

Event names and payloads (models in src/api/schemas.py):
  decision  DecisionEvent  -- a ScoreLog row was committed
  override  OverrideEvent  -- an officer override was committed
  summary   SummaryEvent   -- counts from the database (after every decision / override)
"""

import asyncio
import itertools
import logging
import threading
from dataclasses import dataclass, field
from datetime import datetime, timezone

from sqlalchemy import func, select

from src.api.schemas import DecisionCounts, DecisionEvent, OverrideEvent, SummaryEvent
from src.db.models import ScoreLog

log = logging.getLogger(__name__)

QUEUE_MAXSIZE = 100

# Serialises "publish event, compute summary from the DB, publish summary" across threads,
# so the last summary any client sees was computed after every earlier publisher's commit.
_publish_lock = threading.Lock()


@dataclass(frozen=True)
class Event:
    id: int
    event: str
    data: dict


@dataclass(eq=False)
class Subscription:
    loop: asyncio.AbstractEventLoop
    queue: asyncio.Queue
    dropped: int = 0
    closed: bool = field(default=False)

    def _deliver(self, event: Event) -> None:
        """Runs on the subscriber's own loop (scheduled via call_soon_threadsafe)."""
        if self.closed:
            return
        if self.queue.full():
            try:
                self.queue.get_nowait()          # drop the oldest
                self.dropped += 1
            except asyncio.QueueEmpty:           # pragma: no cover - single-threaded loop
                pass
        self.queue.put_nowait(event)

    async def get(self, timeout: float | None = None) -> Event:
        """Next event; raises TimeoutError after `timeout` seconds (None = wait forever)."""
        if timeout is None:
            return await self.queue.get()
        return await asyncio.wait_for(self.queue.get(), timeout)


class EventBus:
    def __init__(self, maxsize: int = QUEUE_MAXSIZE):
        self.maxsize = maxsize
        self._subs: list[Subscription] = []
        self._lock = threading.Lock()
        self._ids = itertools.count(1)

    def next_id(self) -> int:
        with self._lock:
            return next(self._ids)

    @property
    def subscriber_count(self) -> int:
        with self._lock:
            return len(self._subs)

    def subscribe(self) -> Subscription:
        """Must be called from inside a running event loop; the queue is bound to it."""
        sub = Subscription(loop=asyncio.get_running_loop(), queue=asyncio.Queue(self.maxsize))
        with self._lock:
            self._subs.append(sub)
        return sub

    def unsubscribe(self, sub: Subscription) -> None:
        sub.closed = True
        with self._lock:
            if sub in self._subs:
                self._subs.remove(sub)

    def publish(self, event: str, data: dict) -> Event:
        """Thread-safe fan-out. Never raises because of a subscriber."""
        dead = []
        # Assign the id AND schedule delivery under one lock: call_soon_threadsafe only
        # appends to the loop's FIFO (it never blocks), so every subscriber receives events
        # in id order even when several threads publish at once.
        with self._lock:
            ev = Event(next(self._ids), event, data)
            for sub in self._subs:
                if sub.loop.is_closed():
                    dead.append(sub)
                    continue
                try:
                    sub.loop.call_soon_threadsafe(sub._deliver, ev)
                except RuntimeError:             # loop closed between the check and the call
                    dead.append(sub)
        for sub in dead:
            self.unsubscribe(sub)
        return ev


bus = EventBus()


# --- payloads ---------------------------------------------------------------------------
def iso(dt: datetime | None) -> str | None:
    """ISO 8601 in UTC. SQLite hands timezone-aware columns back naive; every timestamp is
    written as UTC (models.utcnow), so a naive value is UTC."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat()


def decision_payload(log_row: ScoreLog, reference: str | None) -> dict:
    return DecisionEvent(
        score_id=log_row.id, applicant_id=log_row.applicant.public_id, reference=reference,
        decision=log_row.decision, probability=log_row.calibrated_score,
        model_version=log_row.model_version, scored_at=iso(log_row.scored_at),
        source=log_row.source,
    ).model_dump(mode="json")


def override_payload(ev) -> dict:
    return OverrideEvent(
        event_id=ev.id, applicant_id=ev.applicant.public_id, decision=ev.decision,
        previous_decision=(ev.detail or {}).get("previous_decision"), actor=ev.actor,
        created_at=iso(ev.created_at),
    ).model_dump(mode="json")


def summary_payload(db) -> dict:
    """Operational counts straight from the database (never from research outputs)."""
    from src.simulator import simulator          # lazy: simulator imports this module

    total = db.scalar(select(func.count()).select_from(ScoreLog)) or 0
    simulated = db.scalar(select(func.count()).select_from(ScoreLog)
                          .where(ScoreLog.source == "simulation")) or 0
    latest_ids = select(func.max(ScoreLog.id)).group_by(ScoreLog.applicant_id)
    counts = dict(db.execute(select(ScoreLog.decision, func.count())
                             .where(ScoreLog.id.in_(latest_ids))
                             .group_by(ScoreLog.decision)).all())
    return SummaryEvent(
        at=iso(datetime.now(timezone.utc)), total_scores=total, live_scores=total - simulated,
        simulation_scores=simulated, by_decision=DecisionCounts(**counts),
        simulation_running=simulator.running,
    ).model_dump(mode="json")


def publish_summary(db) -> None:
    """Publish a fresh 'summary' (e.g. when the simulator stops); never raises."""
    try:
        if bus.subscriber_count:
            with _publish_lock:
                bus.publish("summary", summary_payload(db))
    except Exception:                            # noqa: BLE001
        log.exception("live: failed to publish summary")


def publish_safely(db, event: str, data_fn) -> None:
    """Publish `event` (payload from data_fn()) and then a fresh 'summary'. For use after a
    commit: any failure is logged and swallowed, so publishing can never break a request.
    Skipped entirely while nobody is listening (the summary costs a few queries)."""
    try:
        if bus.subscriber_count == 0:
            return
        with _publish_lock:
            bus.publish(event, data_fn())
            bus.publish("summary", summary_payload(db))
    except Exception:                            # noqa: BLE001 - must never fail the caller
        log.exception("live: failed to publish %r", event)
