"""Verification layer: extract every number, percentage, and rupee amount from the
assistant's answer and require every single one to be grounded in this turn's tool results.
Otherwise regenerate once, then fall back to a deterministic template answer.
"""

import math
import re
from typing import Any

# Unicode digit blocks (Devanagari, Tamil, Telugu, Kannada) -> ASCII 0-9.
_DIGIT_TRANSLATION: dict[int, str] = {}
for _base in (0x0966, 0x0BE6, 0x0C66, 0x0CE6):
    for _offset in range(10):
        _DIGIT_TRANSLATION[_base + _offset] = str(_offset)

_NUMBER_RE = re.compile(
    r"(?:₹|Rs\.?|INR)\s*[\d,]+(?:\.\d+)?|"
    r"\d[\d,]*(?:\.\d+)?\s*%|"
    r"(?<![A-Za-z0-9_.-])\d[\d,]*(?:\.\d+)?(?![A-Za-z0-9_.-])"
)

_RAW_FLOAT_RE = re.compile(r"\d+(?:,\d+)*(?:\.\d+)?")


def normalize_digits(text: str) -> str:
    return text.translate(_DIGIT_TRANSLATION)


def _parse_token(token: str) -> float | None:
    m = _RAW_FLOAT_RE.search(token)
    if not m:
        return None
    raw = m.group(0).replace(",", "")
    try:
        val = float(raw)
        return val if math.isfinite(val) else None
    except ValueError:
        return None


def _mask_known_identifiers(text: str, tool_results: Any) -> str:
    """Mask exact identifier strings (model_version, sha256 hashes, timestamps) ONLY when they
    appeared verbatim inside `tool_results`, so hex/date tokens aren't misread or falsely flagged."""
    out = text
    known_ids: list[str] = []

    def visit(node: Any):
        if isinstance(node, dict):
            for k, v in node.items():
                if k in ("model_version", "verification_code", "scored_at", "timestamp", "updated_at") and isinstance(v, str):
                    if len(v) >= 6:
                        known_ids.append(v)
                        known_ids.append(v[:8])
                visit(v)
        elif isinstance(node, list):
            for item in node:
                visit(item)

    visit(tool_results)
    for ident in sorted(set(known_ids), key=len, reverse=True):
        if ident and ident in out:
            out = out.replace(ident, " ")
    return out


def collect_tool_numbers(tool_results: Any) -> set[float]:
    """Collect every numeric value explicitly present in this turn's tool results."""
    nums: set[float] = set()

    def add_val(v: float):
        if math.isfinite(v):
            nums.add(float(v))
            nums.add(round(float(v), 4))
            nums.add(round(float(v), 2))
            nums.add(round(float(v), 1))

    def visit(node: Any):
        if isinstance(node, bool):
            return
        if isinstance(node, (int, float)):
            add_val(float(node))
            return
        if isinstance(node, str):
            norm = normalize_digits(node)
            for m in _NUMBER_RE.finditer(norm):
                val = _parse_token(m.group(0))
                if val is not None:
                    add_val(val)
            return
        if isinstance(node, dict):
            for v in node.values():
                visit(v)
        elif isinstance(node, (list, tuple)):
            for item in node:
                visit(item)

    visit(tool_results)
    return nums


def extract_answer_numbers(answer: str, tool_results: Any = None) -> list[tuple[str, float]]:
    """Extract every number, percentage, and rupee amount from `answer`."""
    masked = _mask_known_identifiers(answer, tool_results) if tool_results is not None else answer
    norm = normalize_digits(masked)
    out: list[tuple[str, float]] = []
    for m in _NUMBER_RE.finditer(norm):
        raw = m.group(0).strip()
        val = _parse_token(raw)
        if val is not None:
            out.append((raw, val))
    return out


def verify_answer_numbers(answer: str, tool_results: Any) -> tuple[bool, list[str]]:
    """Require every number, percentage, and rupee amount in `answer` to appear in `tool_results`.

    Returns `(ok, unverified_tokens)`.
    """
    extracted = extract_answer_numbers(answer, tool_results)
    if not extracted:
        return True, []
    allowed = collect_tool_numbers(tool_results)
    if not allowed:
        return False, [tok for tok, _ in extracted]

    bad: list[str] = []
    for raw, val in extracted:
        if not any(abs(val - a) <= 1e-4 for a in allowed):
            bad.append(raw)
    return len(bad) == 0, bad
