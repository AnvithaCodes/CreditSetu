"""Account-era upgrades run by init_db on every start (idempotent):

  * the default lender organisation exists;
  * every applicant has an opaque public id (ULID), unique;
  * every applicant belongs to an organisation (legacy rows: the default lender);
  * legacy applications owned by a demo persona email are linked to that user account;
  * account emails are lower-cased and unique case-insensitively (ensure_email_identity).
"""

from sqlalchemy import select, text, update

from src import config
from src.db.models import Applicant, Organization, User
from src.ids import new_ulid


def ensure_default_org(conn) -> str:
    org = conn.execute(select(Organization.id).where(Organization.name == config.DEFAULT_ORG_NAME)).scalar()
    if org is None:
        org = new_ulid()
        conn.execute(Organization.__table__.insert().values(id=org, name=config.DEFAULT_ORG_NAME,
                                                            created_at=_now()))
    return org


def _now():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc)


def upgrade_accounts(engine) -> None:
    t = Applicant.__table__
    with engine.begin() as conn:
        org = ensure_default_org(conn)
        for (row_id,) in conn.execute(select(t.c.id).where(t.c.public_id.is_(None))).all():
            conn.execute(update(t).where(t.c.id == row_id).values(public_id=new_ulid()))
        conn.execute(update(t).where(t.c.org_id.is_(None)).values(org_id=org))
        users = User.__table__
        for user_id, email in conn.execute(select(users.c.id, users.c.email).where(users.c.email.is_not(None))).all():
            conn.execute(update(t).where(t.c.user_id.is_(None), t.c.owner == email).values(user_id=user_id))
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ux_applicants_public_id ON applicants (public_id)"))
    ensure_email_identity(engine)


class EmailCollisionError(RuntimeError):
    """Two accounts' emails differ only in letter case: a person must decide which one keeps it."""


def ensure_email_identity(engine) -> int:
    """Make users.email a case-insensitive identifier on any database, old or new (idempotent).

    1. Lower-case and trim every stored email. If two accounts would end up with the same
       address, stop with EmailCollisionError naming how many: merging accounts is a human
       decision, never a silent migration.
    2. CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email_lower ON users (lower(email)), so even a
       write that bypasses the ORM validator cannot add a case-variant duplicate.

    Returns the number of rows whose email was rewritten."""
    users = User.__table__
    with engine.begin() as conn:
        rows = conn.execute(select(users.c.id, users.c.email).where(users.c.email.is_not(None))).all()
        seen: dict[str, int] = {}
        clashes = 0
        for user_id, email in rows:
            key = email.strip().lower()
            if key in seen:
                clashes += 1
            seen[key] = user_id
        if clashes:
            raise EmailCollisionError(
                f"{clashes} account email(s) differ from another account's only in letter case or "
                "spaces. Give each account a distinct email (or remove one) before starting: "
                "email sign-in needs one account per address.")
        changed = 0
        for user_id, email in rows:
            normal = email.strip().lower() or None
            if normal != email:
                conn.execute(update(users).where(users.c.id == user_id).values(email=normal))
                changed += 1
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email_lower ON users (lower(email))"))
    return changed


def default_org_listener(mapper, connection, target) -> None:
    """Applicant before_insert: an application entered without an organisation (the
    simulator, seed scripts, legacy code paths) belongs to the default lender, so the
    officers' organisation filter always has an answer."""
    if getattr(target, "org_id", None) is None:
        target.org_id = ensure_default_org(connection)
