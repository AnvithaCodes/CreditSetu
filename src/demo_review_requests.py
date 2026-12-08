"""Temporary review requests for the read-only public demo.

These requests are kept in process memory only. They never modify the
database or the permanent hash-chained ledger.
"""

import threading
from datetime import datetime, timezone
from itertools import count


_lock = threading.Lock()
_ids = count(1)
_requests = []


def add_review_request(
    applicant_id: int,
    public_id: str,
    org_id: str | None,
    actor: str,
    message: str | None,
) -> dict:
    with _lock:
        request = {
            "id": -next(_ids),
            "applicant_id": applicant_id,
            "public_id": public_id,
            "org_id": org_id,
            "actor": actor,
            "created_at": datetime.now(timezone.utc),
            "detail": {"message": message} if message else {},
        }
        _requests.append(request)
        return dict(request)


def get_applicant_requests(applicant_id: int) -> list[dict]:
    with _lock:
        return [
            dict(item)
            for item in _requests
            if item["applicant_id"] == applicant_id
        ]


def get_organisation_requests(org_id: str | None) -> list[dict]:
    with _lock:
        return [
            dict(item)
            for item in reversed(_requests)
            if item["org_id"] == org_id
        ]


def clear_review_requests() -> None:
    with _lock:
        _requests.clear()