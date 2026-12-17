"""Request/response schemas. Input bounds come from FEATURE_META, so the API can never
accept a value outside the range the generator, model and recourse engine document."""

from datetime import datetime, timezone
from typing import Annotated, Literal, Optional, Union

from pydantic import AfterValidator, BaseModel, Field, ConfigDict, StrictBool

from src.synthetic_generator import FEATURE_META


def _as_utc(value: datetime) -> datetime:
    """Every timestamp leaves the API as an explicit UTC instant. SQLite hands timezone-aware
    columns back naive (they hold UTC), and a naive ISO string would be read as LOCAL time by
    a browser; PostgreSQL hands them back in the session time zone."""
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


UTCDateTime = Annotated[datetime, AfterValidator(_as_utc)]

Decision = Literal["APPROVE", "REFER", "REJECT"]
RecourseStatus = Literal["not_applicable", "found", "infeasible"]
Source = Literal["live", "simulation"]

SOURCE_DESCRIPTION = ("Provenance: 'live' (submitted through the API) or 'simulation' (written "
                      "by the seeded simulator, LIVE_SIM=1). Null = a legacy row written before "
                      "provenance was recorded; those were all live.")


def _f(name, description):
    m = FEATURE_META[name]
    return Field(..., ge=m["min"], le=m["max"], description=f"{description} [{m['min']}, {m['max']}]")


class ApplicantFeatures(BaseModel):
    model_config = ConfigDict(extra="forbid")

    recharge_interval_cv: float = _f("recharge_interval_cv", "CV of days between mobile recharges (lower = more regular)")
    transaction_frequency: float = _f("transaction_frequency", "Digital transactions per month")
    transaction_amount_stability: float = _f("transaction_amount_stability", "CV of transaction amounts (lower = more consistent)")
    inventory_turnover_sim: float = _f("inventory_turnover_sim", "Simulated inventory turns per year")
    digital_engagement_score: float = _f("digital_engagement_score", "Digital financial engagement, 0-1")
    loan_amount_requested: float = _f("loan_amount_requested", "Loan amount requested, INR")
    business_vintage_months: float = _f("business_vintage_months", "Business age in months (immutable)")
    age: Optional[float] = Field(None, ge=18, le=70, description="Applicant age (context only; not a model input)")


class ScoreRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference: Optional[str] = Field(None, max_length=64, description="Officer's case reference")
    features: ApplicantFeatures


class Contribution(BaseModel):
    feature: str
    label: str
    unit: str
    value: float
    shap: float
    share: float
    effect: Literal["raises", "lowers"]
    reason: str
    reason_key: Optional[str] = None
    params: Optional[dict] = None


class Explanation(BaseModel):
    units: str
    base_value: float
    margin: float
    raw_probability: float
    contributions: list[Contribution]


class Stability(BaseModel):
    value: float
    k: int
    noise_level: float
    perturbations: int


class RecourseChange(BaseModel):
    feature: str
    label: str
    unit: str
    current: float
    suggested: float
    cost: Optional[float]
    plain_text: str
    action_key: Optional[str] = None
    params: Optional[dict] = None


class Recourse(BaseModel):
    status: RecourseStatus
    current_probability: float
    target: float
    changes: list[RecourseChange]
    cost: Optional[float]
    new_probability: Optional[float]
    violations: list[str]
    max_features: int
    max_reachable_probability: Optional[float] = None


class Thresholds(BaseModel):
    approve: float
    refer: float


SIMILARITY_NOTE = ("similarity map, not a risk map: nearby points had similar INPUTS (the 7 "
                   "standardised model features); the axes are principal components with no "
                   "risk meaning, and distance is not a score.")

Position = Annotated[list[float], Field(min_length=2, max_length=2)]


class NeighbourDelta(BaseModel):
    """One feature of a neighbour, in raw feature units (delta = neighbour - applicant)."""
    feature: str
    label: str
    applicant: float
    neighbour: float
    delta: float


class Neighbour(BaseModel):
    """One of the sampled training applicants most similar to this one -- a similarity
    map, not a risk map. Distance is Euclidean in the full standardised 7-D feature space
    and is not a score. Its deltas reveal that synthetic training row's inputs."""
    id: str = Field(..., description="Keyed hash of the row position (key never served); cannot be mapped back to a training row")
    distance: float = Field(..., description="Euclidean distance in standardised 7-D feature space (not a score)")
    x: float
    y: float
    p: float = Field(..., description="Served model's calibrated P(repay) for that training applicant")
    band: Decision
    deltas: list[NeighbourDelta]


class ConstellationPoint(BaseModel):
    id: str = Field(..., description="Keyed hash of the row position (key never served); cannot be mapped back to a training row")
    x: float
    y: float
    p: float = Field(..., description="Calibrated P(repay) from the served model")
    band: Decision
    loan_amount: Optional[float] = Field(
        None, description="The sampled (synthetic) applicant's requested loan amount in INR, "
                          "(its own raw input, as nearest-neighbour deltas already reveal); sizes the node on the landing "
                          "hero. null when the bundle has no loan feature")


class ConstellationResponse(BaseModel):
    """Constellation -- similarity map, not a risk map. A 2-D PCA of the 7 standardised
    model features fit on the training data, with a seeded sample of training applicants
    projected onto it. Nearby points had similar INPUTS; the axes have no risk meaning and
    distance is not a score."""
    note: Literal["similarity map, not a risk map"] = Field(
        "similarity map, not a risk map", description=SIMILARITY_NOTE)
    model_version: str
    features: list[str]
    explained_variance_ratio: list[float] = Field(..., description="Share of standardised-feature variance on each axis")
    components: list[list[float]] = Field(..., description="2 x 7 PCA loadings over `features`")
    n_train: int
    points: list[ConstellationPoint]


class ScoreResponse(BaseModel):
    score_id: Optional[int] = None
    applicant_id: Optional[str] = None
    scored_at: Optional[UTCDateTime] = None
    source: Optional[Source] = Field(None, description=SOURCE_DESCRIPTION)
    model_version: str
    probability: float
    raw_probability: float
    decision: Decision
    thresholds: Thresholds
    explanation: Explanation
    stability: Optional[Stability] = None
    recourse: Recourse
    position: Optional[Position] = Field(
        None, description="[x, y] on the constellation -- " + SIMILARITY_NOTE
                          + " Null for stored history or when the bundle has no constellation.")
    neighbours: Optional[list[Neighbour]] = Field(
        None, description="5 most similar sampled training applicants -- " + SIMILARITY_NOTE
                          + " Null for stored history or when the bundle has no constellation.")
    prev_hash: Optional[str] = Field(None, description="Ledger: row_hash of the previous row in this table's hash chain (64 zeros for the first row); null only before backfill")
    row_hash: Optional[str] = Field(None, description="Ledger: SHA-256 of this row chained to prev_hash; check the whole chain with GET /api/ledger/verify")


class WhatIfResponse(BaseModel):
    probability: float
    decision: Decision
    thresholds: Thresholds
    top_contributions: list[Contribution]
    position: Optional[Position] = Field(
        None, description="[x, y] on the constellation -- " + SIMILARITY_NOTE
                          + " Null when the served bundle has no constellation.")
    neighbours: Optional[list[Neighbour]] = Field(
        None, description="5 most similar sampled training applicants -- " + SIMILARITY_NOTE
                          + " Null when the served bundle has no constellation.")


class ScoreLogSummary(BaseModel):
    score_id: int
    scored_at: UTCDateTime
    model_version: str
    probability: float
    raw_probability: Optional[float] = None
    decision: Decision
    recourse_status: RecourseStatus
    top_k_stability: Optional[float] = None
    source: Optional[Source] = Field(None, description=SOURCE_DESCRIPTION)


class OverrideSummary(BaseModel):
    decision: Decision
    at: UTCDateTime
    actor: str


class ApplicantSummary(BaseModel):
    applicant_id: str
    reference: Optional[str]
    created_at: UTCDateTime
    source: Optional[Source] = Field(None, description=SOURCE_DESCRIPTION)
    n_scores: int
    latest: Optional[ScoreLogSummary]
    override: Optional[OverrideSummary] = Field(
        None, description="The officer's latest override of the latest score, if any. The model's "
                          "decision in `latest` is never edited; a rescore after the override clears this.")


class OverrideRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Decision
    reason: str = Field(..., min_length=3, max_length=2000,
                        description="Mandatory justification; stored verbatim in the audit log")
    actor: Optional[str] = Field(None, max_length=64, description="Ignored: the signed-in officer is recorded as the actor")


class NoteRequest(BaseModel):
    """An officer note on a case; `action: escalate` asks for a senior review. Neither
    changes the decision (only an override does)."""
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(..., min_length=3, max_length=2000,
                        description="Mandatory text; stored verbatim in the audit log")
    action: Literal["note", "escalate"] = Field("note", description="`escalate` puts the case on the officer overview's needs-attention list until it is overridden")
    actor: Optional[str] = Field(None, max_length=64, description="Ignored: the signed-in officer is recorded as the actor")


class AuditEventOut(BaseModel):
    id: int
    applicant_id: str
    created_at: UTCDateTime
    actor: str
    kind: Literal["override", "note"]
    decision: Optional[Decision] = None
    reason: Optional[str] = None
    model_version: str
    thresholds: Thresholds
    detail: Optional[dict] = None
    prev_hash: Optional[str] = Field(None, description="Ledger: row_hash of the previous row in this table's hash chain (64 zeros for the first row); null only before backfill")
    row_hash: Optional[str] = Field(None, description="Ledger: SHA-256 of this row chained to prev_hash; check the whole chain with GET /api/ledger/verify")


class AuditEntry(BaseModel):
    """One row of the unified audit feed: a model decision or an officer event."""
    kind: Literal["decision", "override", "note", "consent"]
    ref: str
    applicant_id: str
    reference: Optional[str] = None
    at: UTCDateTime
    decision: Optional[Decision] = None
    probability: Optional[float] = None
    model_version: Optional[str] = None
    thresholds: Optional[Thresholds] = None
    reason: Optional[str] = None
    actor: Optional[str] = None
    source: Optional[Source] = Field(
        None, description="Decision rows only (null on officer-event rows). " + SOURCE_DESCRIPTION)


class ConsentPurposes(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # Strict: "yes" / 1 / "off" are rejected (422), never coerced into a consent decision.
    decision: StrictBool = Field(..., description="Use my data for this credit decision")
    human_review: StrictBool = Field(..., description="Allow a person (officer) to review the model's reasons")
    research: StrictBool = Field(..., description="Optional: anonymised use to improve the model")


class ConsentRequest(ConsentPurposes):
    """The FULL consent state after the change (every purpose, not a delta). The actor is
    always the signed-in applicant who sent it -- there is no client-supplied actor."""


class ConsentEventOut(BaseModel):
    id: int
    applicant_id: str
    created_at: UTCDateTime
    actor: str
    purposes: ConsentPurposes
    prev_hash: Optional[str] = Field(None, description="Ledger: row_hash of the previous consent event (64 zeros for the first)")
    row_hash: Optional[str] = Field(None, description="Ledger: SHA-256 of this event chained to prev_hash; check with GET /api/ledger/verify")


class ApplicantDetail(BaseModel):
    applicant_id: str
    reference: Optional[str]
    created_at: UTCDateTime
    features: ApplicantFeatures
    history: list[ScoreResponse]
    audit: list[AuditEventOut] = []
    consents: list[ConsentEventOut] = Field([], description="Consent history, oldest first; the last entry is current")


class BandCount(BaseModel):
    """One histogram bucket of calibrated probabilities."""
    label: str
    lo: float
    hi: float
    count: int


class PassportBand(BaseModel):
    """The reliability bin the recorded probability falls in."""
    label: str
    mean_predicted: float
    observed: float
    n: int


class PassportRange(BaseModel):
    """95% Wilson interval for the band's mean predicted probability."""
    low: float
    high: float
    estimate: float
    n: int
    confidence: float = 0.95


class PassportReason(BaseModel):
    feature: str
    label: str
    text: str
    effect: Literal["raises", "lowers"]


class CreditPassport(BaseModel):
    """One-page, applicant-facing summary of a single recorded decision."""
    applicant_id: str
    reference: Optional[str]
    generated_at: UTCDateTime
    score_id: int
    scored_at: UTCDateTime
    model_version: str
    decision: Decision
    probability: float
    band: Optional[PassportBand] = None
    probability_range: Optional[PassportRange] = None
    reasons: list[PassportReason] = []
    consent_at: Optional[UTCDateTime] = Field(
        ..., description="When the consent in force at scored_at was given: the start of the unbroken "
                         "run of consent events granting use for decisions that covers scored_at; the "
                         "application's creation time when no consent event preceded the decision "
                         "(consent given at submission); null when the decision was recorded while "
                         "that consent was withdrawn")
    decided_without_consent: bool = Field(
        False, description="True when the decision was recorded while consent for decisions was withdrawn")
    consent_withdrawn: bool = Field(False, description="True when the NEWEST consent event withdraws use for decisions")
    verification_code: str
    synthetic: bool = True


class PassportVerification(BaseModel):
    """GET /api/verify/{code}: what a Credit Passport code proves, and nothing personal.
    No applicant id, reference, name, features or exact probability -- only the band and
    95% range the passport itself shows, the model version and when it was recorded."""
    valid: Literal[True] = True
    band: Optional[PassportBand] = None
    probability_range: Optional[PassportRange] = None
    model_version: str
    scored_at: UTCDateTime
    synthetic: bool = True


class PortfolioSummary(BaseModel):
    """Overview aggregates for the officer queue: one row per applicant (its latest
    decision), a fixed10-band histogram of calibrated probabilities, and a drift
    flag set when the log holds more than one model version.

    With `include_simulation=false` every aggregate excludes simulated applicants and
    simulated score rows (source='simulation'); legacy rows (source NULL) count as live."""
    generated_at: UTCDateTime
    total_applicants: int
    total_scores: int
    simulation_scores: int = Field(
        0, description="Score rows with source='simulation' included in these aggregates "
                       "(0 when include_simulation=false)")
    pending_refers: int
    approval_rate: Optional[float] = None       # None while the queue is empty
    median_decision_hours: Optional[float] = None
    model_version: Optional[str] = None
    model_versions: int = 0
    drift: bool = False
    thresholds: Thresholds
    bands: list[BandCount] = []


# --- Live decision stream (SSE) -----------------------------------------------------------
# GET /api/stream/decisions is text/event-stream, which response_model cannot describe; these
# models are the exact `data:` payloads of each event (the stream builds every payload through
# them), and LiveStreamFrame documents one parsed frame for the OpenAPI schema.

class DecisionEvent(BaseModel):
    """`event: decision` -- a ScoreLog row was committed (live API or simulator)."""
    score_id: int
    applicant_id: str
    reference: Optional[str] = None
    decision: Decision
    probability: float = Field(..., description="Calibrated P(repay) recorded on the row (officer stream; never shown to applicants as one exact number)")
    model_version: str
    scored_at: str = Field(..., description="ISO 8601, UTC")
    source: Optional[Source] = Field(None, description=SOURCE_DESCRIPTION)


class OverrideEvent(BaseModel):
    """`event: override` -- an officer override AuditEvent was committed."""
    event_id: int
    applicant_id: str
    decision: Decision
    previous_decision: Optional[Decision] = Field(None, description="Latest model decision at override time; null if the applicant had none")
    actor: str
    created_at: str = Field(..., description="ISO 8601, UTC")


class DecisionCounts(BaseModel):
    APPROVE: int = 0
    REFER: int = 0
    REJECT: int = 0


class SummaryEvent(BaseModel):
    """`event: summary` -- operational counts from the database at time `at`. Sent once on
    connect and after every decision / override."""
    at: str = Field(..., description="ISO 8601, UTC")
    total_scores: int = Field(..., description="All score_logs rows")
    live_scores: int = Field(..., description="Rows with source 'live' or NULL (legacy live)")
    simulation_scores: int = Field(..., description="Rows with source 'simulation'")
    by_decision: DecisionCounts = Field(..., description="Decision of each applicant's LATEST score")
    simulation_running: bool


class LiveStreamFrame(BaseModel):
    """One Server-Sent Events frame, parsed. On the wire each frame is the three lines
    `id: <n>`, `event: <name>`, `data: <compact json>` followed by a blank line
    (`id: <n>\nevent: <name>\ndata: <json>\n\n`). Keep-alive comments are `: ping`."""
    id: int = Field(..., description="Monotonically increasing per process")
    event: Literal["decision", "override", "summary"]
    data: Union[DecisionEvent, OverrideEvent, SummaryEvent]


# --- Simulator ----------------------------------------------------------------------------
class SimStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    interval_s: float = Field(2.0, ge=0.05, le=60, description="Seconds between simulated applications")
    # numpy's default_rng needs a non-negative seed, and batch b uses seed + b, so leave headroom.
    seed: int = Field(7, ge=0, le=2**32 - 1 - 1_000_000,
                      description="Seed of the synthetic draw (0 .. 2^32-1-1e6); the sequence of applicants is fully determined by it")
    max_events: Optional[int] = Field(None, ge=1, le=100000, description="Stop after this many simulated decisions; null = until stopped")


class SimStatus(BaseModel):
    enabled: bool = Field(..., description="True only when the server runs with LIVE_SIM=1")
    running: bool
    seed: Optional[int] = Field(None, description="Seed of the current / last run; null if never started")
    interval_s: Optional[float] = None
    emitted: int = Field(0, description="Simulated decisions written by the current / last run")
    started_at: Optional[UTCDateTime] = None
    max_events: Optional[int] = None


# --- Ledger -----------------------------------------------------------------------------
class LedgerChain(BaseModel):
    rows: int = Field(..., description="Rows verified in this chain (before the break, if any)")
    head: str = Field(..., description="row_hash of the last verified row (64 zeros when empty). "
                                       "Publish it: anyone holding it can detect history rewritten before it")


class LedgerBreak(BaseModel):
    table: str
    index: int = Field(..., description="0-based position of the first broken row in that table's chain (id order)")
    id: int = Field(..., description="Primary key of that row")
    reason: str


class LedgerAnchor(BaseModel):
    hash: str
    found: bool = Field(..., description="Whether that exact row is still in an intact chain")
    table: Optional[str] = None
    index: Optional[int] = None


class LedgerVerifyResponse(BaseModel):
    """Result of re-hashing every chained table from its first row."""
    ok: bool = Field(..., description="Every chain intact, and the anchor (if given) found")
    tables: dict[str, LedgerChain]
    first_broken: Optional[LedgerBreak] = Field(
        None, description="First break of the first broken chain (chains are checked in a fixed order); null when ok")
    anchor: Optional[LedgerAnchor] = Field(
        None, description="Present when ?anchor= was given: where that recorded row_hash sits in the chain")


# --- Applicant self-service (src/api/routes/me.py) -------------------------------------------

class ReviewRequestIn(BaseModel):
    """Ask for a person to review the decision. The message is optional and plain text."""
    model_config = ConfigDict(extra="forbid")
    message: Optional[str] = Field(None, max_length=500, description="Optional note for the officer (at most 500 characters)")


class AccessIn(BaseModel):
    """What a staff member opened (recorded so the applicant can see it)."""
    model_config = ConfigDict(extra="forbid")
    what: Literal["reasons", "application"] = "reasons"


class CaseEventOut(BaseModel):
    id: int
    applicant_id: str
    created_at: UTCDateTime
    actor: str
    kind: Literal["review_request", "access"]
    detail: Optional[dict] = None
    row_hash: Optional[str] = Field(None, description="Ledger hash of this event (GET /api/ledger/verify)")


class TimelineItem(BaseModel):
    """One thing that happened to the applicant's application, newest first. Decisions carry
    the decision only -- never the exact probability."""
    at: UTCDateTime
    kind: Literal["submitted", "decision", "override", "consent", "review_request", "access"]
    by: Literal["you", "model", "officer"]
    detail: dict = Field(default_factory=dict)


class DataSourceSyncIn(BaseModel):
    source: Literal["upi", "recharge", "gst"]


class DataSourceSyncOut(BaseModel):
    """The result of re-checking one source. In this demo every source is synthetic and was
    captured once, when the application started: a sync finds no new records and changes
    nothing (`new_records` 0), and says when it checked."""
    id: Literal["upi", "recharge", "gst"]
    checked_at: UTCDateTime
    last_sync: UTCDateTime
    new_records: int
    synthetic: bool


class DataSourceOut(BaseModel):
    """Where a group of model inputs comes from. `last_sync` is when this application's data
    from the source was captured; `retention_days` is this demo's stated policy; `in_use` is
    false while consent for decisions is withdrawn."""
    id: Literal["upi", "recharge", "gst"]
    features: list[str]
    retention_days: int
    last_sync: UTCDateTime
    in_use: bool


# --- Officer console (src/api/routes/officer.py) ----------------------------------------------

class AgeingBucket(BaseModel):
    label: str
    lo_hours: float
    hi_hours: Optional[float] = Field(None, description="null = open-ended")
    count: int = Field(..., description="Pending refers whose latest decision is this old")


class AttentionItem(BaseModel):
    applicant_id: str
    reference: Optional[str] = None
    why: Literal["escalated", "review_request", "aged_refer"]
    since: UTCDateTime = Field(..., description="When the reason began (the escalation, the request, or the REFER decision)")
    hours: float = Field(..., description="Hours from `since` to generated_at")
    detail: Optional[str] = Field(None, description="The escalation reason or the applicant's message, verbatim")


class AttentionResponse(BaseModel):
    """What needs an officer now. A REFER is pending until an override is recorded after it;
    an escalation or a review request stays open until an override follows it."""
    generated_at: UTCDateTime
    older_than_hours: float
    pending_refers: int
    aged_refers: int = Field(..., description="Pending refers older than older_than_hours")
    ageing: list[AgeingBucket]
    items: list[AttentionItem] = Field(..., description="Escalations, then review requests, then aged refers (oldest first); at most `limit`")


class LedgerEntry(BaseModel):
    """One row of one hash chain, as the audit viewer draws it."""
    table: str
    id: int
    index: int = Field(..., description="0-based position in the chain (id order), as in GET /api/ledger/verify")
    at: Optional[UTCDateTime] = None
    applicant_id: Optional[str] = None
    reference: Optional[str] = None
    kind: str = Field(..., description="decision | override | note | escalate | consent | review_request | access")
    decision: Optional[Decision] = None
    summary: str
    actor: Optional[str] = None
    prev_hash: Optional[str] = None
    row_hash: Optional[str] = None


class LedgerEntries(BaseModel):
    table: str
    rows: int = Field(..., description="Rows in the whole chain")
    matched: int = Field(..., description="Rows matching the filters")
    entries: list[LedgerEntry] = Field(..., description="Newest first")
    next_before_id: Optional[int] = Field(None, description="Pass as before_id for the next (older) page; null on the last page")


# --- A4: Public passport + ledger verification & Teach-back comprehension -----------------

class PublicPassportVerify(BaseModel):
    """Public verification of a Credit Passport code combined with ledger integrity."""
    status: Literal["verified", "tampered", "not_found"]
    valid: bool
    ledger_valid: bool
    tampered: bool
    band: Optional[PassportBand] = None
    probability_range: Optional[PassportRange] = None
    model_version: Optional[str] = None
    scored_at: Optional[UTCDateTime] = None
    ledger_reason: Optional[str] = None
    synthetic: bool = True


class TeachbackIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    language: Literal["en", "hing", "hi", "ta", "te", "kn", "mr"] = "en"
    q1_choice: Literal["approved", "review", "below"]
    q2_choice: Literal["estimate_only", "guaranteed", "unsure"]


class TeachbackOut(BaseModel):
    recorded: bool = True
    q1_correct: bool
    q2_correct: bool
    all_correct: bool
    expected_q1: Literal["approved", "review", "below"]
    expected_q2: Literal["estimate_only"] = "estimate_only"


class LanguageComprehension(BaseModel):
    language: str
    total: int
    q1_accuracy: float
    q2_accuracy: float
    both_correct_rate: float


class ComprehensionSummary(BaseModel):
    total_responses: int
    q1_accuracy: float
    q2_accuracy: float
    both_correct_rate: float
    by_language: list[LanguageComprehension]
    anonymised: Literal[True] = True
