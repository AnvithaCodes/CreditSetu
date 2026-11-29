"""Localized plain-language glossary for Setu Copilot (`explain_term` tool & lite mode).

Reads the frontend locale bundles when available so glossary definitions match the UI word-for-word,
and enriches technical terms (`shap`, `auc`, `brier`, `stability`, `demographic-parity`, `passport`,
`fairness`, `consent`) without hardcoding invented figures.
"""

import json
from functools import lru_cache
from pathlib import Path

from src import config

SUPPORTED_LANGS = ("en", "hing", "hi", "ta", "te", "kn", "mr")

TERM_ALIASES = {
    "range": "range",
    "interval": "range",
    "wilson": "range",
    "band": "band",
    "estimate": "estimate",
    "probability": "estimate",
    "policy": "policyLine",
    "policyline": "policyLine",
    "policy line": "policyLine",
    "threshold": "policyLine",
    "thresholds": "policyLine",
    "cut-off": "policyLine",
    "too close": "tooClose",
    "tooclose": "tooClose",
    "too close to call": "tooClose",
    "borderline": "tooClose",
    "refer": "tooClose",
    "reason": "reasons",
    "reasons": "reasons",
    "explanation": "reasons",
    "step": "steps",
    "steps": "steps",
    "recourse": "steps",
    "calibration": "calibration",
    "calibrated": "calibration",
    "synthetic": "synthetic",
    "synthetic-data": "synthetic",
    "shap": "shap",
    "stability": "stability",
    "auc": "auc",
    "brier": "brier",
    "passport": "passport",
    "consent": "consent",
    "fairness": "fairness",
}

EXTRA_TERMS_EN = {
    "band": ("Likelihood band", "A region on the probability scale (below review, borderline officer review, or above the approval line)."),
    "shap": ("SHAP", "A method that fairly divides credit among each input factor showing what lifted or held back the estimate."),
    "stability": ("Stability", "How consistently the top reasons stay the same when inputs vary slightly."),
    "auc": ("AUC", "How well a model ranks repaid loans above defaulted ones (from 0.5 coin flip to 1.0)."),
    "brier": ("Brier score", "Average squared error of predicted probabilities — lower is better."),
    "passport": ("Credit Passport", "A printable one-page summary of a recorded decision with a tamper-evident SHA-256 verification code."),
    "consent": ("Consent", "Your control over whether your data is used for decisions, human review, or anonymised research. Every change is logged in the ledger."),
    "fairness": ("Fairness receipt", "Shows which personal attributes were excluded (gender, religion, caste, residence) and the rule used by the offline fairness audit."),
}


@lru_cache(maxsize=8)
def _load_locale(lang: str) -> dict:
    code = lang if lang in SUPPORTED_LANGS else "en"
    path: Path = config.PROJECT_ROOT / "frontend" / "src" / "locales" / f"{code}.json"
    if not path.exists():
        path = config.PROJECT_ROOT / "frontend" / "src" / "locales" / "en.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return {}


def lookup_term(term: str, lang: str = "en") -> dict:
    raw = (term or "").strip().lower()
    canonical = TERM_ALIASES.get(raw)
    if canonical is None:
        for alias, target in TERM_ALIASES.items():
            if alias in raw:
                canonical = target
                break

    loc = _load_locale(lang)
    glossary_map = loc.get("glossary") or {}

    if canonical and canonical in glossary_map:
        entry = glossary_map[canonical]
        return {
            "found": True,
            "term": canonical,
            "title": entry["term"],
            "definition": entry["def"],
            "language": lang,
        }

    en_loc = _load_locale("en").get("glossary") or {}
    if canonical and canonical in en_loc:
        entry = en_loc[canonical]
        return {
            "found": True,
            "term": canonical,
            "title": entry["term"],
            "definition": entry["def"],
            "language": lang,
        }

    if canonical and canonical in EXTRA_TERMS_EN:
        title, definition = EXTRA_TERMS_EN[canonical]
        return {
            "found": True,
            "term": canonical,
            "title": title,
            "definition": definition,
            "language": lang,
        }

    available = sorted(set(glossary_map.keys()) | set(EXTRA_TERMS_EN.keys()))
    return {
        "found": False,
        "term": raw,
        "available_terms": available,
        "language": lang,
    }
