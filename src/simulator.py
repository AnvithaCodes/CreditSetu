"""
CreditSetu -- Seeded live-decision simulator (demo traffic for the SSE stream)

Enabled only when the server runs with LIVE_SIM=1 (src/config.py). One asyncio task on
the app's loop draws synthetic applicants and pushes each through the REAL scoring path
(ScoringService.score + persist_score) into the OPERATIONAL database:

  * rows: src.pipeline.generate(seed=seed + batch_no, n=200) for batch_no = 0, 1, 2, ...,
    taken in order, so the whole sequence is fully determined by `seed`;
  * each row -> the 7 MODEL_FEATURES + age (context only) -> score -> persist;
  * Applicant.source = ScoreLog.source = 'simulation'; reference 'SIM-<seed>-<k>' where k
    is the 1-based position in that sequence (so SIM-7-3 always means the same inputs);
  * scoring and the DB write run in asyncio.to_thread with their own short session, resolved
    from the app's get_db override, so the event loop (and the SSE stream) never block.

Simulated rows are operational demo data only. Research results and claims are computed
from outputs/results.json and never read the database (tests/test_live.py checks this).
"""

import asyncio
import itertools
import logging
from datetime import datetime, timezone

from src import config
from src.api.service import persist_score
from src.db.models import Applicant
from src.db.session import session_from_dependency
from src.live import publish_summary
from src.synthetic_generator import MODEL_FEATURES

log = logging.getLogger(__name__)

BATCH_N = 200
SIM_FEATURES = list(MODEL_FEATURES) + ["age"]
SIMULATION = "simulation"


class SimulatorDisabled(RuntimeError):
    pass


class SimulatorBusy(RuntimeError):
    pass


def simulated_rows(seed: int):
    """Endless, deterministic stream of feature dicts for `seed`."""
    from src.pipeline import generate          # heavy import; only when the simulator runs
    for batch_no in itertools.count():
        df = generate(seed=seed + batch_no, n=BATCH_N)
        for row in df[SIM_FEATURES].itertuples(index=False):
            yield {f: float(v) for f, v in zip(SIM_FEATURES, row)}


def simulated_features(seed: int, count: int) -> list[dict]:
    """The first `count` simulated feature rows for `seed` (what SIM-<seed>-1..count hold)."""
    return list(itertools.islice(simulated_rows(seed), count))


def reference_for(seed: int, k: int) -> str:
    return f"SIM-{seed}-{k}"


class Simulator:
    def __init__(self):
        self._task: asyncio.Task | None = None
        self.seed: int | None = None
        self.interval_s: float | None = None
        self.max_events: int | None = None
        self.started_at: datetime | None = None
        self.emitted = 0

    @property
    def running(self) -> bool:
        t = self._task
        return t is not None and not t.done() and not t.get_loop().is_closed()

    def status(self) -> dict:
        return {"enabled": config.live_sim_enabled(), "running": self.running,
                "seed": self.seed, "interval_s": self.interval_s, "emitted": self.emitted,
                "started_at": self.started_at, "max_events": self.max_events}

    def start(self, *, service, db_dependency, interval_s: float = 2.0, seed: int = 7,
              max_events: int | None = None) -> None:
        """Start the task on the CURRENT running loop (call from an async endpoint)."""
        if not config.live_sim_enabled():
            raise SimulatorDisabled("Simulator disabled; set LIVE_SIM=1")
        if self.running:
            raise SimulatorBusy("Simulator already running; POST /api/sim/stop first")
        self.seed, self.interval_s, self.max_events = seed, interval_s, max_events
        self.started_at = datetime.now(timezone.utc)
        self.emitted = 0
        self._task = asyncio.get_running_loop().create_task(
            self._run(service, db_dependency, interval_s, seed, max_events), name="live-simulator")

    async def stop(self) -> bool:
        """Cancel the task and wait for it (an in-flight decision finishes committing first,
        so a stop never leaves a half-written tick). Returns whether it was running.

        The task stays registered until it has really finished, so `running` stays True and
        a concurrent POST /api/sim/start gets 409 instead of starting a second task."""
        task = self._task
        if task is None or task.done() or task.get_loop().is_closed():
            if task is not None and self._task is task:
                self._task = None
            return False
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        finally:
            if self._task is task:
                self._task = None
        return True

    def _count(self) -> None:
        """Count a written decision -- only for the run that is still the current one."""
        if self._task is asyncio.current_task():
            self.emitted += 1

    # --- internals ----------------------------------------------------------------------
    @staticmethod
    def _tick(service, db_dependency, rows, seed: int, k: int) -> None:
        """Runs in a worker thread: draw the next row, score it for real, persist it."""
        features = next(rows)
        result = service.score(features)
        with session_from_dependency(db_dependency) as db:
            applicant = Applicant(reference=reference_for(seed, k), source=SIMULATION, **features)
            db.add(applicant)
            persist_score(db, applicant, result, source=SIMULATION)

    async def _run(self, service, db_dependency, interval_s, seed, max_events):
        rows = simulated_rows(seed)
        for k in itertools.count(1):
            work = asyncio.ensure_future(
                asyncio.to_thread(self._tick, service, db_dependency, rows, seed, k))
            try:
                await asyncio.shield(work)
                self._count()
            except asyncio.CancelledError:
                # Let the in-flight write finish (it cannot be interrupted mid-thread), count
                # it if it landed, then honour the cancellation.
                try:
                    await work
                    self._count()
                except Exception:                # noqa: BLE001
                    log.exception("simulator: tick %s failed during stop", k)
                raise
            except (StopIteration, RuntimeError, ValueError):
                # The row generator itself failed (it is closed after raising), so every
                # later tick would fail the same way: end the run instead of spinning.
                if rows.gi_frame is None:
                    log.exception("simulator: row source failed at tick %s; stopping", k)
                    break
                log.exception("simulator: tick %s failed; continuing", k)
            except Exception:                    # noqa: BLE001 - one bad tick never kills the run
                log.exception("simulator: tick %s failed; continuing", k)
            if max_events is not None and self.emitted >= max_events:
                break
            await asyncio.sleep(interval_s)
        # Natural end (max_events or a dead row source): tell open streams it stopped.
        if self._task is asyncio.current_task():
            self._task = None
        await asyncio.to_thread(self._final_summary, db_dependency)

    @staticmethod
    def _final_summary(db_dependency) -> None:
        try:
            with session_from_dependency(db_dependency) as db:
                publish_summary(db)
        except Exception:                        # noqa: BLE001
            log.exception("simulator: final summary failed")


simulator = Simulator()
