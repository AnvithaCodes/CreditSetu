"""
CreditSetu -- Database Models (SQLAlchemy ORM)

Two tables:
  - applicants  : one row per submitted application (input features)
  - score_logs  : APPEND-ONLY audit log, one row per scoring decision; an applicant can be
                  re-scored (new model version, edited inputs) and every decision is kept

v2 changes (verification finding F15):
  * ScoreLog is one-to-many (v1's unique applicant_id made re-scoring fail) and
    append-only: updates and deletes raise, so the log is actually an audit log.
  * Every decision stores the thresholds and the (non-null) model_version that produced
    it, so it can be reproduced.
  * decision / recourse_status are constrained to their allowed values (v1 accepted
    'MAYBE-LOL').
  * SHAP values are an ORDERED LIST of {feature, value, shap} (JSON objects do not keep
    key order in PostgreSQL JSONB), with their units stored alongside.
  * recourse_status (not_applicable / found / infeasible) + violations replace a nullable
    boolean, so coverage and feasibility denominators can be computed from the log.
  * recommended_limit removed (loan-limit claim dropped in deep-dive Section 7);
    region_proxy removed from live applicants (the fairness audit is offline only).
  * timezone-aware timestamps (datetime.utcnow is deprecated and naive).

Slice 9 (live stream + simulator):
  * `source` provenance column on applicants and score_logs: 'live' (submitted through the
    API) or 'simulation' (written by src/simulator.py). NULL = a legacy row written before
    the column existed, which was live. New rows always write the value explicitly. Added
    to existing databases by src/db/migrate.py (nullable, so legacy rows read back NULL).
    Not part of the passport hash (src/passport.py HASHED_COLUMNS), so existing passport
    codes are unchanged.
"""

from datetime import datetime, timezone

from sqlalchemy import (
    Boolean, CheckConstraint, Column, DateTime, Float, ForeignKey, Index, Integer, JSON, String, Text,
    UniqueConstraint, event, func,
)
from sqlalchemy.orm import DeclarativeBase, relationship, validates

from src.ids import new_ulid


def utcnow():
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


SOURCES = ("live", "simulation")
SOURCE_CHECK = "source IS NULL OR source IN ('live', 'simulation')"


class Applicant(Base):
    __tablename__ = "applicants"
    __table_args__ = (
        CheckConstraint(SOURCE_CHECK, name="ck_applicant_source"),
    )

    id                           = Column(Integer, primary_key=True, autoincrement=True)
    created_at                   = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    reference                    = Column(String(64), nullable=True)   # officer's own case ref / name
    source                       = Column(String(16), nullable=True)   # 'live' | 'simulation'; NULL = legacy live
    # Legacy (before accounts): the demo persona email this application belonged to. Kept so
    # existing databases can be linked to the seeded demo users; authorisation uses user_id.
    owner                        = Column(String(128), nullable=True, index=True)
    # Opaque public id (ULID): the only applicant id that leaves the server (URLs, responses).
    # Nullable + unique index (src/db/session.py) so existing databases can be upgraded in place.
    public_id                    = Column(String(26), nullable=True, index=True, default=new_ulid)
    # The applicant account that owns this application (NULL: entered by staff, or legacy).
    user_id                      = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    # The lender organisation whose officers may work this application.
    org_id                       = Column(String(26), ForeignKey("organizations.id"), nullable=True, index=True)

    # --- Actionable behavioural features ---
    recharge_interval_cv         = Column(Float, nullable=False)
    transaction_frequency        = Column(Float, nullable=False)
    transaction_amount_stability = Column(Float, nullable=False)
    inventory_turnover_sim       = Column(Float, nullable=False)
    digital_engagement_score     = Column(Float, nullable=False)
    loan_amount_requested        = Column(Float, nullable=False)

    # --- Immutable features ---
    business_vintage_months      = Column(Float, nullable=False)
    age                          = Column(Float, nullable=True)    # context only, not a model input

    score_logs = relationship("ScoreLog", back_populates="applicant",
                              order_by="ScoreLog.id", cascade="save-update, merge")
    audit_events = relationship("AuditEvent", back_populates="applicant",
                                order_by="AuditEvent.id", cascade="save-update, merge")
    consent_events = relationship("ConsentEvent", back_populates="applicant",
                                  order_by="ConsentEvent.id", cascade="save-update, merge")
    case_events = relationship("CaseEvent", back_populates="applicant",
                               order_by="CaseEvent.id", cascade="save-update, merge")


ROLES = ("applicant", "officer", "researcher")


class Organization(Base):
    """A lender. Officers see their own organisation's queue only."""
    __tablename__ = "organizations"

    id         = Column(String(26), primary_key=True, default=new_ulid)
    name       = Column(String(128), nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)


class User(Base):
    """An account. Applicants register themselves with an email address (proved by a one-time
    code) and sign in with email + password; accounts made before email sign-up keep signing in
    with their verified mobile number (`phone`). Officers and researchers sign in with an
    employee id + password and are created ONLY by scripts/create_staff.py (directly or through
    a one-time invite code).

    `email` is stored lower-cased (the validator below) and unique case-insensitively
    (ux_users_email_lower, also created on existing databases by src/db/accounts.py).
    `contact_mobile` is an optional, UNVERIFIED number given at sign-up: it is never an
    identifier, so it is not unique and does not sign anyone in."""
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("role IN ('applicant', 'officer', 'researcher')", name="ck_user_role"),
        Index("ux_users_email_lower", func.lower(Column("email", String(254))), unique=True),
    )

    id              = Column(Integer, primary_key=True, autoincrement=True)
    public_id       = Column(String(26), unique=True, nullable=False, default=new_ulid)
    role            = Column(String(16), nullable=False)
    display_name    = Column(String(128), nullable=False)
    email           = Column(String(254), unique=True, nullable=True)
    phone           = Column(String(16), unique=True, nullable=True)     # E.164, verified (legacy sign-in)
    contact_mobile  = Column(String(16), nullable=True)                  # E.164, optional, unverified
    employee_id     = Column(String(32), unique=True, nullable=True)     # staff
    password_hash   = Column(String(255), nullable=False)               # argon2id
    org_id          = Column(String(26), ForeignKey("organizations.id"), nullable=True)
    language        = Column(String(8), nullable=True)
    assistant_opt_in = Column(Boolean, nullable=True)
    created_at      = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    last_login      = Column(DateTime(timezone=True), nullable=True)
    failed_logins   = Column(Integer, nullable=False, default=0)
    locked_until    = Column(DateTime(timezone=True), nullable=True)

    @validates("email")
    def _lower_email(self, _key, value):
        return value.strip().lower() if isinstance(value, str) and value.strip() else None


class OtpCode(Base):
    """The live one-time code for one (purpose, email). The email is never stored: the row is
    keyed by a keyed hash of it (src/otp/store.subject), and the code by an HMAC under
    SECRET_KEY, so a database leak gives neither addresses nor guessable codes. One row per
    (purpose, subject): issuing a new code replaces the old one, and the row keeps the
    per-address send counter (resend cooldown, hourly cap) across restarts and workers."""
    __tablename__ = "otp_codes"
    __table_args__ = (
        UniqueConstraint("purpose", "subject_hash", name="uq_otp_subject"),
        CheckConstraint("purpose IN ('register', 'reset')", name="ck_otp_purpose"),
    )

    id              = Column(Integer, primary_key=True, autoincrement=True)
    purpose         = Column(String(16), nullable=False)
    subject_hash    = Column(String(64), nullable=False)
    code_hash       = Column(String(64), nullable=True)                 # NULL once used
    issued_at       = Column(DateTime(timezone=True), nullable=False)
    expires_at      = Column(DateTime(timezone=True), nullable=False)
    attempts        = Column(Integer, nullable=False, default=0)
    window_start    = Column(DateTime(timezone=True), nullable=False)
    sends_in_window = Column(Integer, nullable=False, default=0)


class RefreshToken(Base):
    """One refresh token (stored as its SHA-256, never the token). Each refresh uses one and
    issues the next in the same family; presenting a used or revoked token is reuse (a stolen
    token) and revokes the whole family. Logout revokes the family too."""
    __tablename__ = "refresh_tokens"

    id          = Column(String(26), primary_key=True, default=new_ulid)
    user_id     = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    family_id   = Column(String(26), nullable=False, index=True)
    token_hash  = Column(String(64), unique=True, nullable=False)
    created_at  = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    expires_at  = Column(DateTime(timezone=True), nullable=False)
    used_at     = Column(DateTime(timezone=True), nullable=True)
    revoked_at  = Column(DateTime(timezone=True), nullable=True)


class StaffInvite(Base):
    """A one-time invite code for an officer or researcher account (scripts/create_staff.py
    invite). Stored as its SHA-256; redeemed once, before it expires."""
    __tablename__ = "staff_invites"
    __table_args__ = (
        CheckConstraint("role IN ('officer', 'researcher')", name="ck_invite_role"),
    )

    id          = Column(String(26), primary_key=True, default=new_ulid)
    code_hash   = Column(String(64), unique=True, nullable=False)
    role        = Column(String(16), nullable=False)
    org_id      = Column(String(26), ForeignKey("organizations.id"), nullable=False)
    created_at  = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    expires_at  = Column(DateTime(timezone=True), nullable=False)
    used_at     = Column(DateTime(timezone=True), nullable=True)
    used_by     = Column(Integer, ForeignKey("users.id"), nullable=True)


AUTH_KINDS = ("register", "login", "login_failed", "locked", "logout", "refresh_reuse",
              "staff_created", "invite_redeemed")


class AuthEvent(Base):
    """Authentication events, append-only and hash-chained in the ledger. A failed attempt
    stores a keyed hash of the identifier it tried (never the mobile number or employee id
    itself: the ledger cannot be edited, so it must hold no personal data)."""
    __tablename__ = "auth_events"
    __table_args__ = (
        CheckConstraint("kind IN ('register', 'login', 'login_failed', 'locked', 'logout', "
                        "'refresh_reuse', 'staff_created', 'invite_redeemed')", name="ck_auth_kind"),
    )

    id            = Column(Integer, primary_key=True, autoincrement=True)
    created_at    = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    kind          = Column(String(24), nullable=False)
    user_public_id = Column(String(26), nullable=True, index=True)
    role          = Column(String(16), nullable=True)
    method        = Column(String(16), nullable=True)       # password | demo | invite | script
    subject_hash  = Column(String(64), nullable=True)       # keyed hash of the identifier tried
    detail        = Column(JSON, nullable=True)

    prev_hash     = Column(String(64), nullable=True)
    row_hash      = Column(String(64), nullable=True)


class ScoreLog(Base):
    __tablename__ = "score_logs"
    __table_args__ = (
        CheckConstraint("decision IN ('APPROVE', 'REFER', 'REJECT')", name="ck_decision"),
        CheckConstraint("recourse_status IN ('not_applicable', 'found', 'infeasible')",
                        name="ck_recourse_status"),
        CheckConstraint("calibrated_score >= 0 AND calibrated_score <= 1", name="ck_score_range"),
        CheckConstraint(SOURCE_CHECK, name="ck_score_source"),
    )

    id                   = Column(Integer, primary_key=True, autoincrement=True)
    applicant_id         = Column(Integer, ForeignKey("applicants.id"), nullable=False, index=True)
    scored_at            = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    source               = Column(String(16), nullable=True)    # 'live' | 'simulation'; NULL = legacy live

    # --- Model output & policy ---
    raw_score            = Column(Float, nullable=False)   # served base model, before calibration
    calibrated_score     = Column(Float, nullable=False)   # P(repay) after calibration
    decision             = Column(String(16), nullable=False)
    approve_threshold    = Column(Float, nullable=False)
    refer_threshold      = Column(Float, nullable=False)
    model_version        = Column(String(64), nullable=False)

    # --- Explainability ---
    shap_values          = Column(JSON, nullable=False)    # [{"feature", "value", "shap"}, ...] ordered by |shap|
    shap_units           = Column(String(64), nullable=False)
    top_k_stability      = Column(Float, nullable=True)
    stability_k          = Column(Integer, nullable=True)
    stability_noise      = Column(Float, nullable=True)    # perturbation range (fraction of feature range)

    # --- Recourse ---
    recourse_status      = Column(String(16), nullable=False)
    recourse_suggestions = Column(JSON, nullable=True)     # [{"feature","current","suggested","plain_text",...}]
    recourse_cost        = Column(Float, nullable=True)
    recourse_new_score   = Column(Float, nullable=True)
    recourse_violations  = Column(JSON, nullable=True)

    notes                = Column(Text, nullable=True)

    # --- Tamper-evident ledger (src/ledger.py); NULL only on rows not yet backfilled ---
    prev_hash            = Column(String(64), nullable=True)
    row_hash             = Column(String(64), nullable=True)

    applicant = relationship("Applicant", back_populates="score_logs")


class AuditEvent(Base):
    """Officer actions layered on top of the score log (v2 officer console).

    An override never edits the ScoreLog it responds to -- it appends its own
    row carrying the model_version and thresholds that were in force, so the
    full decision trail (score -> override -> rescore -> ...) replays in order.
    """
    __tablename__ = "audit_events"
    __table_args__ = (
        CheckConstraint("kind IN ('override', 'note')", name="ck_audit_kind"),
        CheckConstraint("decision IS NULL OR decision IN ('APPROVE', 'REFER', 'REJECT')",
                        name="ck_audit_decision"),
    )

    id                = Column(Integer, primary_key=True, autoincrement=True)
    applicant_id      = Column(Integer, ForeignKey("applicants.id"), nullable=False, index=True)
    created_at        = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    actor             = Column(String(64), nullable=False, default="officer")
    kind              = Column(String(16), nullable=False)
    decision          = Column(String(16), nullable=True)      # override target; NULL for notes
    reason            = Column(Text, nullable=True)            # mandatory for overrides
    model_version     = Column(String(64), nullable=False)     # version in force at event time
    approve_threshold = Column(Float, nullable=False)
    refer_threshold   = Column(Float, nullable=False)
    detail            = Column(JSON, nullable=True)            # e.g. previous decision / score_id

    # --- Tamper-evident ledger (src/ledger.py) ---
    prev_hash         = Column(String(64), nullable=True)
    row_hash          = Column(String(64), nullable=True)

    applicant = relationship("Applicant", back_populates="audit_events")


class ConsentEvent(Base):
    """One consent decision by the applicant: the full state of every purpose at that moment.

    Its own append-only, hash-chained table (src/ledger.py) rather than an audit_events kind:
    consent carries no model version or thresholds, and the audit_events CHECK on `kind`
    cannot be altered in place on existing SQLite databases. The newest event is the
    current consent; withdrawing is just a newer event with the purpose off.
    """
    __tablename__ = "consent_events"

    id           = Column(Integer, primary_key=True, autoincrement=True)
    applicant_id = Column(Integer, ForeignKey("applicants.id"), nullable=False, index=True)
    created_at   = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    actor        = Column(String(128), nullable=False, default="applicant")
    decision     = Column(Boolean, nullable=False)   # use my data for this credit decision
    human_review = Column(Boolean, nullable=False)   # allow a person to review the model's reasons
    research     = Column(Boolean, nullable=False)   # anonymised use to improve the model (optional)

    prev_hash    = Column(String(64), nullable=True)
    row_hash     = Column(String(64), nullable=True)

    applicant = relationship("Applicant", back_populates="consent_events")


class CaseEvent(Base):
    """Things that happen to an application that the applicant should be able to see:
    `review_request` (the applicant asks for a person to review the decision) and `access`
    (staff opened the applicant's reasons). Its own append-only, hash-chained table: like
    consent, these carry no model version or thresholds, and the audit_events CHECK on
    `kind` cannot be altered in place on existing SQLite databases."""
    __tablename__ = "case_events"
    __table_args__ = (
        CheckConstraint("kind IN ('review_request', 'access')", name="ck_case_kind"),
    )

    id           = Column(Integer, primary_key=True, autoincrement=True)
    applicant_id = Column(Integer, ForeignKey("applicants.id"), nullable=False, index=True)
    created_at   = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    actor        = Column(String(128), nullable=False)   # who caused it: applicant:<public id> or an employee id
    kind         = Column(String(24), nullable=False)
    detail       = Column(JSON, nullable=True)            # {"what": "reasons"} / {"message": ...}

    prev_hash    = Column(String(64), nullable=True)
    row_hash     = Column(String(64), nullable=True)

    applicant = relationship("Applicant", back_populates="case_events")


class TeachbackEvent(Base):
    """Anonymised comprehension check after reading a result (A4 signature feature).
    Stores NO user_id, NO applicant_id, NO PII -- only language, verdict bucket, and booleans."""
    __tablename__ = "teachback_events"

    id          = Column(Integer, primary_key=True, autoincrement=True)
    created_at  = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    language    = Column(String(12), nullable=False, index=True)
    decision    = Column(String(16), nullable=False)
    q1_correct  = Column(Boolean, nullable=False)
    q2_correct  = Column(Boolean, nullable=False)
    all_correct = Column(Boolean, nullable=False)


class AssistantConversation(Base):
    """Setu Copilot thread, strictly owned by user_id and deletable on request."""
    __tablename__ = "assistant_conversations"

    id           = Column(String(26), primary_key=True, default=new_ulid)
    user_id      = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    applicant_id = Column(Integer, ForeignKey("applicants.id"), nullable=True, index=True)
    title        = Column(String(120), nullable=False, default="New conversation")
    language     = Column(String(12), nullable=False, default="en")
    created_at   = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at   = Column(DateTime(timezone=True), default=utcnow, nullable=False)

    messages = relationship(
        "AssistantMessage",
        back_populates="conversation",
        order_by="AssistantMessage.created_at, AssistantMessage.id",
        cascade="all, delete-orphan",
    )


class AssistantMessage(Base):
    """One turn in a Setu Copilot conversation."""
    __tablename__ = "assistant_messages"
    __table_args__ = (
        CheckConstraint("role IN ('user', 'assistant')", name="ck_assistant_role"),
        CheckConstraint("feedback IS NULL OR feedback IN ('up', 'down')", name="ck_assistant_feedback"),
    )

    id              = Column(String(26), primary_key=True, default=new_ulid)
    conversation_id = Column(String(26), ForeignKey("assistant_conversations.id", ondelete="CASCADE"), nullable=False, index=True)
    role            = Column(String(16), nullable=False)
    content         = Column(Text, nullable=False)
    cards           = Column(JSON, nullable=True)
    sources         = Column(JSON, nullable=True)
    actions         = Column(JSON, nullable=True)
    suggestions     = Column(JSON, nullable=True)
    mode            = Column(String(16), nullable=False, default="lite")
    ai_generated    = Column(Boolean, nullable=False, default=True)
    feedback        = Column(String(8), nullable=True)
    created_at      = Column(DateTime(timezone=True), default=utcnow, nullable=False)

    conversation = relationship("AssistantConversation", back_populates="messages")


class AuditLogImmutableError(RuntimeError):
    pass


@event.listens_for(ScoreLog, "before_update")
def _block_update(mapper, connection, target):
    raise AuditLogImmutableError("score_logs is append-only: re-score instead of editing a decision")


@event.listens_for(ScoreLog, "before_delete")
def _block_delete(mapper, connection, target):
    raise AuditLogImmutableError("score_logs is append-only: decisions cannot be deleted")


@event.listens_for(AuditEvent, "before_update")
def _block_event_update(mapper, connection, target):
    raise AuditLogImmutableError("audit_events is append-only: record a new event instead")


@event.listens_for(AuditEvent, "before_delete")
def _block_event_delete(mapper, connection, target):
    raise AuditLogImmutableError("audit_events is append-only: events cannot be deleted")


@event.listens_for(ConsentEvent, "before_update")
def _block_consent_update(mapper, connection, target):
    raise AuditLogImmutableError("consent_events is append-only: record a newer consent instead")


@event.listens_for(ConsentEvent, "before_delete")
def _block_consent_delete(mapper, connection, target):
    raise AuditLogImmutableError("consent_events is append-only: consent history cannot be deleted")


@event.listens_for(AuthEvent, "before_update")
def _block_auth_update(mapper, connection, target):
    raise AuditLogImmutableError("auth_events is append-only")


@event.listens_for(AuthEvent, "before_delete")
def _block_auth_delete(mapper, connection, target):
    raise AuditLogImmutableError("auth_events is append-only")


@event.listens_for(CaseEvent, "before_update")
def _block_case_update(mapper, connection, target):
    raise AuditLogImmutableError("case_events is append-only")


@event.listens_for(CaseEvent, "before_delete")
def _block_case_delete(mapper, connection, target):
    raise AuditLogImmutableError("case_events is append-only")


# Chain the append-only tables (src/ledger.py): every insert gets prev_hash / row_hash.
from src.ledger import register as _register_ledger  # noqa: E402

_register_ledger(ScoreLog)
_register_ledger(AuditEvent)
_register_ledger(ConsentEvent)
_register_ledger(CaseEvent)
_register_ledger(AuthEvent)

# Applications without an organisation go to the default lender (src/db/accounts.py).
from src.db.accounts import default_org_listener as _default_org  # noqa: E402

event.listen(Applicant, "before_insert", _default_org)
