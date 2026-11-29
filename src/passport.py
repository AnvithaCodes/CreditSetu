"""Applicant-facing credit passport.

A passport is a one-page summary of a single, already-recorded decision: the
honest probability band and range, the three strongest reasons, when consent
was given, the model version, and a verification code. Nothing here re-scores
the applicant -- it only reads the immutable ScoreLog row and the reliability
bins from the served model card.

The verification code is the SHA-256 of a canonical JSON rendering of that
ScoreLog row. Anyone holding the row can recompute it; the log is append-only,
so the code changes only if the underlying decision changes.
"""

import hashlib
import json
from datetime import datetime, timezone

# Two-sided 95% normal quantile, matching frontend/src/lib/stats.ts.
Z95 = 1.959963984540054
PASSPORT_REASONS = 3

# Every column that defines the recorded decision. Keep this list explicit so a
# new column cannot silently change the meaning of an existing passport code.
HASHED_COLUMNS = (
    "id",
    "applicant_id",
    "scored_at",
    "raw_score",
    "calibrated_score",
    "decision",
    "approve_threshold",
    "refer_threshold",
    "model_version",
    "shap_values",
    "shap_units",
    "top_k_stability",
    "stability_k",
    "stability_noise",
    "recourse_status",
    "recourse_suggestions",
    "recourse_cost",
    "recourse_new_score",
    "recourse_violations",
    "notes",
)


def wilson_interval(rate: float, n: int, z: float = Z95) -> tuple[float, float]:
    """95% Wilson score interval for a binomial rate, clamped to [0, 1].

    Mirrors ``wilsonInterval`` in frontend/src/lib/stats.ts so the passport and
    the applicant dashboard can never disagree about the same bin.
    """
    if n <= 0:
        return 0.0, 1.0
    p = min(1.0, max(0.0, float(rate)))
    z2 = z * z
    centre = p + z2 / (2 * n)
    margin = z * ((p * (1 - p) / n + z2 / (4 * n * n)) ** 0.5)
    denom = 1 + z2 / n
    return max(0.0, (centre - margin) / denom), min(1.0, (centre + margin) / denom)


def _closest_bin(bins, estimate: float):
    """The reliability bin whose mean predicted probability is nearest."""
    if not bins:
        return None, -1
    index = min(range(len(bins)), key=lambda i: abs(float(bins[i]["mean_predicted"]) - estimate))
    return bins[index], index


def _band_label(bins, index: int) -> str:
    """Readable edges around a bin: midpoints to its neighbours, 0/1 at the ends."""
    means = [float(b["mean_predicted"]) for b in bins]
    lo = 0.0 if index <= 0 else (means[index - 1] + means[index]) / 2
    hi = 1.0 if index >= len(means) - 1 else (means[index] + means[index + 1]) / 2
    return f"{lo:.0%}–{hi:.0%}"


def _json_value(value):
    """Datetimes: naive values (SQLite, which stores the UTC instant) are rendered exactly as
    before, so existing codes never change; an AWARE value (PostgreSQL returns timestamptz in
    the session time zone) is first converted to the same naive-UTC form. A code therefore
    depends only on the instant, never on the driver or the database's TimeZone setting."""
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            value = value.astimezone(timezone.utc).replace(tzinfo=None)
        return value.isoformat()
    return value


def canonical_row(log) -> dict:
    """The exact, JSON-safe field set a passport code is computed over."""
    return {column: _json_value(getattr(log, column)) for column in HASHED_COLUMNS}


def verification_code(log) -> str:
    payload = json.dumps(
        canonical_row(log), sort_keys=True, separators=(",", ":"), ensure_ascii=False
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def band_and_range(log, bins):
    """(band, probability_range) for a recorded decision: the closest reliability bin and the
    95% Wilson interval of its mean -- never the single recorded probability."""
    bin_, index = _closest_bin(bins, float(log.calibrated_score))
    if bin_ is None:
        return None, None
    mean = float(bin_["mean_predicted"])
    n = int(bin_["n"])
    low, high = wilson_interval(mean, n)
    band = {"label": _band_label(bins, index), "mean_predicted": mean,
            "observed": float(bin_["observed"]), "n": n}
    return band, {"low": low, "high": high, "estimate": mean, "n": n, "confidence": 0.95}


class PassportIndex:
    """code -> ScoreLog id, so GET /api/verify/{code} need not hash every row per request.

    Codes are not stored (they are a hash of the row), so the index is built lazily and
    extended incrementally for rows with a larger id than any indexed one. A hit is always
    RE-HASHED from the current row before it is trusted: a row tampered with after it was
    indexed no longer verifies (and the index is rebuilt once to be sure)."""

    REBUILD_EVERY_S = 60.0     # a MISS triggers at most one full rebuild per minute

    def __init__(self):
        import threading
        self._lock = threading.Lock()
        self._by_code: dict[str, int] = {}
        self._max_id = 0
        self._last_rebuild = float("-inf")

    def _extend(self, db, ScoreLog, full=False):
        if full:
            self._by_code, self._max_id = {}, 0
        q = db.query(ScoreLog).filter(ScoreLog.id > self._max_id).order_by(ScoreLog.id)
        for log in q.yield_per(500):
            self._by_code[verification_code(log)] = log.id
            self._max_id = log.id

    def _confirmed(self, db, ScoreLog, code):
        """(row, stale): the indexed row if it still hashes to `code`; stale=True when the index
        pointed at a row that no longer does (tampered, or a different database)."""
        log_id = self._by_code.get(code)
        if log_id is None:
            return None, False
        log = db.get(ScoreLog, log_id)
        if log is not None and verification_code(log) == code:
            return log, False
        return None, True

    def find(self, db, code: str):
        """A hit costs one re-hash. A MISS only indexes rows newer than the newest indexed one
        (cheap), so random codes cannot force a full re-hash of the table per request. A full
        rebuild runs when a cached entry fails its re-hash, and on a miss at most once per
        REBUILD_EVERY_S (to pick up rows committed out of id order)."""
        import time
        from src.db.models import ScoreLog
        with self._lock:
            log, stale = self._confirmed(db, ScoreLog, code)
            if log is not None:
                return log
            if not stale:
                self._extend(db, ScoreLog)
                log, stale = self._confirmed(db, ScoreLog, code)
                if log is not None:
                    return log
            now = time.monotonic()
            if stale or now - self._last_rebuild >= self.REBUILD_EVERY_S:
                self._last_rebuild = now
                self._extend(db, ScoreLog, full=True)
                log, _ = self._confirmed(db, ScoreLog, code)
            return log

    def clear(self):
        with self._lock:
            self._by_code, self._max_id = {}, 0
            self._last_rebuild = float("-inf")


passport_index = PassportIndex()


def _instant(value):
    """Comparable UTC instant (SQLite returns naive UTC, PostgreSQL aware)."""
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def consent_for(applicant, log) -> dict:
    """The consent in force when `log` was decided -- not simply the newest grant, which a later
    research-only toggle would otherwise move past the decision.

    * no consent event before scored_at: consent given at submission -> applicant.created_at;
    * the last event before scored_at grants decisions: consent_at = the start of the unbroken
      run of granting events that ends there (toggling other purposes does not move it);
    * the last event before scored_at withdraws decisions: consent_at = None and
      decided_without_consent = True.
    consent_withdrawn reports the NEWEST event, whenever it happened."""
    events = sorted(getattr(applicant, "consent_events", None) or [], key=lambda e: e.id)
    scored = _instant(log.scored_at)
    before = [e for e in events if _instant(e.created_at) <= scored]
    withdrawn_now = bool(events) and not events[-1].decision
    if not before:
        return {"consent_at": applicant.created_at, "decided_without_consent": False,
                "consent_withdrawn": withdrawn_now}
    if not before[-1].decision:
        return {"consent_at": None, "decided_without_consent": True,
                "consent_withdrawn": withdrawn_now}
    start = before[-1]
    for e in reversed(before):
        if not e.decision:
            break
        start = e
    return {"consent_at": start.created_at, "decided_without_consent": False,
            "consent_withdrawn": withdrawn_now}


def consent_in_force(applicant) -> bool:
    """Whether the NEWEST consent event (if any) allows use for decisions."""
    events = sorted(getattr(applicant, "consent_events", None) or [], key=lambda e: e.id)
    return not events or bool(events[-1].decision)


def build_passport(applicant, log, bins) -> dict:
    """Assemble the passport response from one applicant and its latest log row."""
    stored = json.loads(log.notes or "{}")
    contributions = (stored.get("explanation") or {}).get("contributions") or []
    reasons = [
        {
            "feature": c.get("feature", ""),
            "label": c.get("label") or c.get("feature", ""),
            "text": c.get("reason") or "",
            "effect": c.get("effect") or "raises",
        }
        for c in contributions[:PASSPORT_REASONS]
        if c.get("reason")
    ]

    band, probability_range = band_and_range(log, bins)

    return {
        "applicant_id": getattr(applicant, "public_id", None),
        "reference": applicant.reference,
        "generated_at": datetime.now(timezone.utc),
        "score_id": log.id,
        "scored_at": log.scored_at,
        "model_version": log.model_version,
        "decision": log.decision,
        "probability": float(log.calibrated_score),
        "band": band,
        "probability_range": probability_range,
        "reasons": reasons,
        **consent_for(applicant, log),
        "verification_code": verification_code(log),
        "synthetic": True,
    }
