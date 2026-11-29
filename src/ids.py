"""
CreditSetu -- opaque public identifiers (ULID)

URLs and API responses never carry sequential database ids: every applicant, user and
organisation has a ULID (https://github.com/ulid/spec): 48-bit millisecond timestamp +
80 bits of cryptographic randomness, Crockford base32, 26 characters. Unguessable, so an
id seen in one URL tells nothing about any other record.
"""

import os
import re
import time

_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"   # Crockford base32 (no I, L, O, U)
ULID_RE = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")


def new_ulid(timestamp_ms: int | None = None) -> str:
    ms = int(time.time() * 1000) if timestamp_ms is None else int(timestamp_ms)
    value = (ms << 80) | int.from_bytes(os.urandom(10), "big")
    chars = []
    for _ in range(26):
        chars.append(_ALPHABET[value & 31])
        value >>= 5
    return "".join(reversed(chars))


def is_ulid(text: str) -> bool:
    return bool(ULID_RE.fullmatch(text or ""))


def stable_ulid(text: str, timestamp_ms: int) -> str:
    """A deterministic ULID (the seeded demo's records keep the same public ids on every
    seed): the given timestamp and 80 bits of SHA-256(text) instead of randomness."""
    import hashlib
    value = (int(timestamp_ms) << 80) | int.from_bytes(hashlib.sha256(text.encode()).digest()[:10], "big")
    chars = []
    for _ in range(26):
        chars.append(_ALPHABET[value & 31])
        value >>= 5
    return "".join(reversed(chars))
