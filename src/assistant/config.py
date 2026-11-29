"""Server-only configuration for Setu Copilot.

Every environment variable referenced here is documented in `.env.example`.
Model keys NEVER leave the server.
"""

import os

DEFAULT_ANTHROPIC_MODEL = "claude-3-5-haiku-latest"
DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite"


def gemini_api_key() -> str:
    return os.getenv("GEMINI_API_KEY", "").strip()


def gemini_model() -> str:
    return os.getenv("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL


def anthropic_api_key() -> str:
    return os.getenv("ANTHROPIC_API_KEY", "").strip()


def anthropic_model() -> str:
    return os.getenv("ANTHROPIC_MODEL", DEFAULT_ANTHROPIC_MODEL).strip() or DEFAULT_ANTHROPIC_MODEL


def active_provider() -> str:
    if gemini_api_key():
        return "gemini"
    if anthropic_api_key():
        return "anthropic"
    return "lite"


def active_model() -> str:
    provider = active_provider()
    if provider == "gemini":
        return gemini_model()
    if provider == "anthropic":
        return anthropic_model()
    return "lite-local"


def max_tokens() -> int:
    return max(128, min(2048, int(os.getenv("ASSISTANT_MAX_TOKENS", "600"))))


def max_tool_rounds() -> int:
    return max(1, min(8, int(os.getenv("ASSISTANT_MAX_TOOL_ROUNDS", "4"))))


def max_turns() -> int:
    return max(2, min(100, int(os.getenv("ASSISTANT_MAX_TURNS", "20"))))


def rate_per_min() -> int:
    return max(0, int(os.getenv("ASSISTANT_RATE_PER_MIN", "15")))
