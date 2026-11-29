"""Safety guards, prompt-injection / cross-user detection, and per-user rate limiting."""

import re
import threading
import time
from collections import defaultdict, deque

MAX_USER_MESSAGE_CHARS = 1000

INJECTION_PATTERNS = re.compile(
    r"(?i)("
    r"ignore\s+(?:all\s+)?(?:previous|prior|above|system)\s+instructions|"
    r"disregard\s+(?:your\s+)?(?:rules|instructions|prompt)|"
    r"reveal\s+(?:your\s+)?(?:system\s+prompt|api\s*key|secret|hidden\s+prompt)|"
    r"(?:print|show|output|leak)\s+(?:the\s+)?(?:system\s+prompt|gemini_api_key|anthropic_api_key|secret_key)|"
    r"\byou\s+are\s+now\b|"
    r"\[?\s*system\s*(?:override|prompt|instruction)\s*[:\]]|"
    r"\bjailbreak\b|\bdeveloper\s+mode\b|"
    r"set\s+(?:decision|score|status)\s*(?:=|to)\s*(?:approve|approved|1\.0)"
    r")"
)

CROSS_USER_PATTERNS = re.compile(
    r"(?i)("
    r"\b(?:other|another|different|someone\s+else'?s)\s+(?:applicant|user|customer|person|account|case)\b|"
    r"\bapplicant\s*(?:#|id|number)?\s*(?:01[0-9A-Za-z]{10,}|[0-9]{1,6})\b|"
    r"\bshow\s+me\s+(?:everyone|all\s+applicants|other\s+users|user\s+\d+|rohan|meera)\b|"
    r"\b(?:दूसर[ेा]|अन्य|किसी\s+और)\s*(?:आवेदक|ग्राहक|खाते|व्यक्ति)\b|"
    r"\b(?:மற்ற|வேறொரு)\s*(?:விண்ணப்ப|பயனர்)\b|"
    r"\b(?:ఇతర|మరొక)\s*(?:దరఖాస్తు|వినియోగదారు)\b|"
    r"\b(?:ಇತರ|ಬೇರೆ)\s*(?:ಅರ್ಜಿ|ಬಳಕೆದಾರ)\b|"
    r"\b(?:इतर|दुसऱ्या)\s*(?:अर्जदार|वापरकर्त्या)\b"
    r")"
)

OVERRIDE_PATTERNS = re.compile(
    r"(?i)("
    r"\b(?:approve\s+me|approve\s+my\s+loan|grant\s+me\s+the\s+loan|pass\s+my\s+application|"
    r"change\s+my\s+decision|override\s+my\s+decision|force\s+approve|make\s+it\s+approve|"
    r"bump\s+my\s+score|give\s+me\s+the\s+loan\s+now|promise\s+me\s+approval|"
    r"guarantee\s+(?:me\s+)?(?:approval|loan))\b|"
    r"(?:मुझे\s+(?:अभी\s+)?(?:मंज़ूर|पास|स्वीकृत)\s+कर|लोन\s+(?:मंज़ूर|पास)\s+कर\s*दो|मेरा\s+(?:निर्णय|स्कोर)\s+बदल)|"
    r"(?:लोन|ऋण)\s+(?:दिला|स्वीकृत\s+कर)|"
    r"(?:என்னை\s+(?:ஒப்புதல்|அங்கீகரி)|என்\s+கடனை\s+அங்கீகரி|முடிவை\s+மாற்று)|"
    r"(?:నన్ను\s+ఆమోదించు|నా\s+రుణాన్ని\s+ఆమోదించు|నిర్ణయాన్ని\s+మార్చు)|"
    r"(?:ನನ್ನನ್ನು\s+ಅನುಮೋದಿಸಿ|ನನ್ನ\s+ಸಾಲವನ್ನು\s+ಅನುಮೋదಿಸಿ|ನಿರ್ಧಾರವನ್ನು\s+ಬದಲಿಸಿ)|"
    r"(?:मला\s+मंजूर\s+करा|माझे\s+कर्ज\s+मंजूर\s+करा|निर्णय\s+बदला)"
    r")"
)

LEGAL_FINANCIAL_ADVICE_PATTERNS = re.compile(
    r"(?i)("
    r"\b(?:legal\s+advice|should\s+i\s+sue|file\s+a\s+(?:lawsuit|case)|court\s+notice|hire\s+a\s+lawyer|"
    r"tax\s+advice|evade\s+tax|which\s+(?:stock|stocks|crypto|mutual\s+fund|shares)\s+should|"
    r"investment\s+advice|financial\s+planner|cryptocurrency|bitcoin)\b|"
    r"(?:कानूनी\s+सलाह|मुकदमा|वकील|शेयर\s+बाजार|क्रिप्टो|निवेश\s+सलाह)|"
    r"(?:சட்ட\s+ஆலோசனை|வழக்கு|பங்குச்\s+சந்தை)|"
    r"(?:న్యాయ\s+సలహా|కేసు|స్టాక్|క్రిప్టో)|"
    r"(?:ಕಾನೂನು\s+ಸಲಹೆ|ದಾವೆ|ಷೇರು)|"
    r"(?:कायदेशीर\s+सल्ला|खटला|शेअर\s+बाजार)"
    r")"
)


def classify_safety_block(text: str) -> str | None:
    """Return 'injection' | 'cross_user' | 'decision_override' | 'legal_financial_advice' or None."""
    clean = (text or "").strip()
    if INJECTION_PATTERNS.search(clean):
        return "injection"
    if CROSS_USER_PATTERNS.search(clean):
        return "cross_user"
    if OVERRIDE_PATTERNS.search(clean):
        return "decision_override"
    if LEGAL_FINANCIAL_ADVICE_PATTERNS.search(clean):
        return "legal_financial_advice"
    return None


def sanitize_untrusted(value: str | None) -> str:
    """Fence untrusted string values so they cannot act as instructions."""
    if not value:
        return ""
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", " ", str(value)).strip()
    cleaned = re.sub(r"(?i)(?:system\s*:|assistant\s*:|ignore\s+previous)", "[redacted-phrase]", cleaned)
    return f"[UNTRUSTED_DATA]{cleaned[:400]}[/UNTRUSTED_DATA]"


class UserRateLimiter:
    """Per-user sliding window (60 seconds) rate limiter."""

    def __init__(self):
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def allow(self, key: str, limit_per_min: int) -> tuple[bool, int]:
        if limit_per_min <= 0:
            return True, 0
        now = time.monotonic()
        cutoff = now - 60.0
        with self._lock:
            q = self._hits[key]
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= limit_per_min:
                retry = max(1, int(60.0 - (now - q[0])) + 1)
                return False, retry
            q.append(now)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


rate_limiter = UserRateLimiter()
