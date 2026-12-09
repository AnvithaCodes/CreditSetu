"""
Authentication and authorisation dependencies (slice 23).

    user = Depends(current_user)                  # any signed-in account (401 otherwise)
    user = Depends(require("officer"))            # role check (403 for another role)
    a = applicant_for(public_id, user, db)        # ownership / organisation check (404)

Who may see an application:
  * the applicant who owns it (applicants.user_id);
  * officers of the organisation it was made to (applicants.org_id);
  * nobody else. Anyone else gets 404, the same answer as for an id that does not exist,
    so ids cannot be probed (IDOR).
"""

from fastapi import Depends, HTTPException, Request
from sqlalchemy.orm import Session

from src.db.models import Applicant, User
from src.db.session import get_db
from src.ids import is_ulid
from src.security import TokenError, decode_jwt, request_access_token

UNAUTHENTICATED = {"description": "Not signed in, or the session expired (refresh it at /api/auth/refresh)"}
FORBIDDEN = {"description": "Signed in with a role that may not do this"}
NOT_FOUND = {"description": "No such application, or not one you may see"}


AUTH_SCHEMES = 'Bearer, Cookie realm="cs_access"'


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    """The signed-in account, from the access cookie (web) or an Authorization: Bearer header
    (the Android app's token mode). Either way the same JWT is checked."""
    token = request_access_token(request)
    if not token:
        raise HTTPException(401, "Sign in to continue", headers={"WWW-Authenticate": AUTH_SCHEMES})
    try:
        claims = decode_jwt(token, "access")
    except TokenError as exc:
        raise HTTPException(401, f"Session invalid: {exc}", headers={"WWW-Authenticate": AUTH_SCHEMES}) from exc
    user = db.query(User).filter(User.public_id == claims.get("sub")).first()
    if user is None:
        raise HTTPException(401, "Session invalid: unknown account", headers={"WWW-Authenticate": AUTH_SCHEMES})
    request.state.user = user
    return user


def require(*roles: str):
    """A dependency that admits only these roles (403 otherwise; 401 when signed out)."""
    def check(user: User = Depends(current_user)) -> User:
        if user.role not in roles:
            names = " or ".join(roles)
            raise HTTPException(403, f"This needs {'an' if names[0] in 'aeiou' else 'a'} {names} account")
        return user
    check.__name__ = f"require_{'_or_'.join(roles)}"
    return check


def applicant_query(db: Session, user: User):
    """The applications this account may see."""
    q = db.query(Applicant)
    if user.role == "applicant":
        return q.filter(Applicant.user_id == user.id)
    if user.role == "officer":
        return q.filter(Applicant.org_id == user.org_id)
    return q.filter(False)                     # researchers see aggregates, never one applicant


def applicant_for(public_id: str, user: User, db: Session) -> Applicant:
    """The application with this public id, if this account may see it; 404 otherwise."""
    if not is_ulid(public_id):
        raise HTTPException(404, "Application not found")
    a = applicant_query(db, user).filter(Applicant.public_id == public_id).first()
    if a is None:
        raise HTTPException(404, "Application not found")
    return a
