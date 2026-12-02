"""Query understanding for the regulatory chat: typo tolerance, a lending synonym map and
clause headings (used for heading/title boosts). Pure functions; no I/O."""
import re
from functools import lru_cache

# Lending and data-protection vocabulary a borrower or officer uses, mapped to the words the
# official text uses. A query word (after typo correction) in a group's keys appends its terms.
LENDING_SYNONYMS = (
    (("contacts", "contact", "phonebook", "files", "file", "media", "photos", "photo", "gallery", "camera",
      "microphone", "calls", "logs", "sms", "permissions", "permission"),
     "mobile phone resources file media contact list call logs telephony functions need-based "
     "collection of data DLA explicit consent"),
    (("breach", "breached", "breaches", "leak", "leaked", "leaks", "hack", "hacked", "compromised"),
     "intimation of personal data breach Board affected Data Principal"),
    (("parent", "parents", "parental", "guardian", "guardians", "child", "children", "minor", "minors",
      "verifiable", "kid", "kids"),
     "verifiable consent processing personal data of child parent lawful guardian"),
    (("cooloff", "cooling", "coolingoff", "lookup", "freelook", "exit"),
     "cooling-off look-up period exit digital loan principal proportionate APR"),
    (("kfs",), "key fact statement"),
    (("grievance", "grievances", "complaint", "complaints", "complain", "redressal", "redress", "ombudsman"),
     "grievance redressal nodal officer complaint"),
    (("recovery", "collection", "collections", "agent", "agents", "harassment", "harass"),
     "recovery agent collection"),
    (("apr", "interest", "charges", "fees", "fee"), "annual percentage rate all-inclusive cost charges"),
    (("dlg", "fldg", "guarantee", "guarantees"), "default loss guarantee DLG cover"),
    (("disbursal", "disburse", "disbursed", "disbursement", "passthrough", "pool"),
     "loan disbursal servicing repayment bank account borrower pass-through pool account"),
    (("storage", "store", "stored", "servers", "server", "localisation", "localization"),
     "storage of data servers located within India"),
    (("cic", "cics", "bureau", "bureaus"), "credit information companies reporting"),
    (("lsp", "lsps", "service"), "LSP LSPs lending service provider due diligence"),
    (("retention", "retain", "erase", "erasure", "delete", "deletion"),
     "time period specified purpose deemed no longer served erase personal data"),
)
_SYNONYM_INDEX = {key: terms for keys, terms in LENDING_SYNONYMS for key in keys}
WORD = re.compile(r"[a-z]+")
# Never "correct" these: short function words and words the synonym map already understands.
_KEEP = frozenset({"what", "when", "must", "should", "which", "does", "with", "from", "that", "this", "have",
                   "will", "into", "about", "their", "there", "where", "loan", "loans", "bank", "banks"})


def damerau_levenshtein(a: str, b: str, limit: int) -> int:
    """Optimal string alignment distance, stopping early once it exceeds `limit`."""
    if abs(len(a) - len(b)) > limit:
        return limit + 1
    prev2, prev = None, list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i] + [0] * len(b)
        best = cur[0]
        for j, cb in enumerate(b, 1):
            cost = 0 if ca == cb else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if prev2 is not None and i > 1 and j > 1 and ca == b[j - 2] and a[i - 2] == cb:
                cur[j] = min(cur[j], prev2[j - 2] + 1)
            best = min(best, cur[j])
        if best > limit:
            return limit + 1
        prev2, prev = prev, cur
    return prev[-1]


def max_edits(word: str) -> int:
    """Edits tolerated for a word of this length (short words are too ambiguous to correct)."""
    return 0 if len(word) < 4 else 1 if len(word) <= 7 else 2


@lru_cache(maxsize=4)
def _vocabulary(terms: tuple[str, ...]):
    by_length = {}
    for term in terms:
        by_length.setdefault(len(term), []).append(term)
    return by_length


def correct_tokens(words, vocabulary: tuple[str, ...], weight) -> dict[str, str]:
    """Map each unknown query word to the closest corpus word within max_edits(word); ties go to
    the more informative-but-common term (lower `weight`, e.g. IDF)."""
    known = set(vocabulary)
    by_length = _vocabulary(vocabulary)
    fixes = {}
    for word in words:
        if word in known or word in _KEEP or word in _SYNONYM_INDEX or not (limit := max_edits(word)):
            continue
        best = None
        for length in range(len(word) - limit, len(word) + limit + 1):
            for term in by_length.get(length, ()):
                if term[0] != word[0]:          # typos rarely change the first letter ("cricket" is not "ticket")
                    continue
                d = damerau_levenshtein(word, term, limit)
                if d <= limit and (best is None or (d, weight(term)) < (best[0], weight(best[1]))):
                    best = (d, term)
        if best:
            fixes[word] = best[1]
    return fixes


def expand(words) -> list[str]:
    """Synonym expansions (deduplicated, in order) for the given words."""
    out = []
    for word in words:
        terms = _SYNONYM_INDEX.get(word)
        if terms and terms not in out:
            out.append(terms)
    return out


def rewrite(question: str, vocabulary: tuple[str, ...], weight) -> tuple[str, dict[str, str], list[str]]:
    """The retrieval query: the question with typos corrected, plus lending synonyms."""
    words = WORD.findall(question.lower())
    fixes = correct_tokens(words, vocabulary, weight)
    fixed_words = [fixes.get(w, w) for w in words]
    expansions = expand(dict.fromkeys(fixed_words + words))
    # Keep the question verbatim (numbers, section references) and only ADD the corrected
    # words and the official-wording expansions.
    return " ".join([question, *dict.fromkeys(fixes.values()), *expansions]), fixes, expansions


HEADING_IN_TEXT = re.compile(r"^\s*(?:\d+(?:\.\d+)*\.?\s+)([^—–:]{4,110}?)\s*(?:\.\s*)?[—–:]")


def heading(clause: dict) -> str:
    """The clause's heading: its label, plus the rule/section title that opens the text in the
    DPDP Rules, the FREE-AI report and the 2022 guidelines (their labels carry no title)."""
    label = clause.get("label", "")
    if str(clause.get("document", "")).startswith("rbi-cf-"):
        return label                        # labels already carry the section heading
    m = HEADING_IN_TEXT.match(clause.get("text", ""))
    return f"{label} {m.group(1)}" if m else label
