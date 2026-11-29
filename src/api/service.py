"""
CreditSetu -- Scoring service: the live, per-applicant path (deep-dive Section 9)

features -> calibrated P(repay) -> decision policy -> SHAP (same model) -> top-k stability
-> constrained recourse (only for REFER / REJECT) -> append-only audit log.
The fairness audit is deliberately NOT here: it runs offline (src/experiments.py).
"""

import json
from functools import lru_cache

import joblib

from src.ledger import ledger_lock
from src import config
from src.constellation import nearest, project
from src.db.models import SOURCES, Applicant, ScoreLog
from src.decision import decide
from src.explain import explain, top_k_stability
from src.live import decision_payload, publish_safely
from src.recourse_engine import find_recourse
from src.synthetic_generator import MODEL_FEATURES

STABILITY_K = 3
STABILITY_NOISE = 0.05
STABILITY_PERTURBATIONS = 30
NEIGHBOURS_K = 5


class ModelNotTrainedError(RuntimeError):
    pass


class ScoringService:
    def __init__(self, bundle):
        self.bundle = bundle
        self.model = bundle.model
        # Bundles pickled before the constellation existed lack the attribute entirely.
        self.constellation = getattr(bundle, "constellation", None) or {}

    @property
    def version(self):
        return self.bundle.version

    @property
    def thresholds(self):
        return {"approve": self.bundle.approve_threshold, "refer": self.bundle.refer_threshold}

    def _decide(self, p):
        return decide(p, self.bundle.approve_threshold, self.bundle.refer_threshold)

    def _similarity(self, x):
        """Position on the constellation (similarity map, not a risk map) and the 5 most
        similar sampled training applicants; both None when the bundle has no map."""
        if not self.constellation:
            return {"position": None, "neighbours": None}
        return {"position": project(self.constellation, x),
                "neighbours": nearest(self.constellation, x, k=NEIGHBOURS_K)}

    def score(self, features: dict, with_stability=True):
        x = {f: float(features[f]) for f in MODEL_FEATURES}
        p = self.model.predict_one(x)
        decision = self._decide(p)
        exp = explain(self.model, x)
        out = {
            "model_version": self.version,
            "probability": p,
            "raw_probability": exp["raw_probability"],
            "decision": decision,
            "thresholds": self.thresholds,
            "explanation": exp,
            "stability": None,
            "recourse": find_recourse(self.model, x, self.bundle.approve_threshold),
            **self._similarity(x),
        }
        if with_stability:
            s = top_k_stability(self.model, x, k=STABILITY_K, n_perturb=STABILITY_PERTURBATIONS,
                                noise_level=STABILITY_NOISE, seed=0)
            out["stability"] = {"value": float(s[0]), "k": STABILITY_K, "noise_level": STABILITY_NOISE,
                                "perturbations": STABILITY_PERTURBATIONS}
        return out

    def decide(self, features: dict) -> dict:
        """Probability and decision only -- the cheap path used to fit demo anchors.

        The full `score()` also explains and searches for recourse; a seed that has to nudge
        an anchor by a few points should not pay for that on every candidate."""
        x = {f: float(features[f]) for f in MODEL_FEATURES}
        p = self.model.predict_one(x)
        return {"probability": p, "decision": self._decide(p)}

    def whatif(self, features: dict):
        x = {f: float(features[f]) for f in MODEL_FEATURES}
        p = self.model.predict_one(x)
        exp = explain(self.model, x)
        return {"probability": p, "decision": self._decide(p), "thresholds": self.thresholds,
                "top_contributions": exp["contributions"][:4], **self._similarity(x)}

    def model_card(self):
        from src.fairness_audit import CAL_TOLERANCE, DP_EOD_TOLERANCE
        path = config.OUTPUTS_DIR / "model_card.json"
        card = json.loads(path.read_text()) if path.exists() else {}
        b = self.bundle
        model_features = set((card.get("model") or {}).get("features") or MODEL_FEATURES)
        context_only = [
            {"feature": f["feature"], "label": f["label"]}
            for f in (card.get("features") or [])
            if f.get("feature") not in model_features
        ]
        card.update({
            "model_version": b.version, "trained_at": b.trained_at,
            "thresholds": self.thresholds, "test_metrics": b.test_metrics,
            "threshold_sensitivity": b.threshold_sensitivity, "reliability": b.reliability,
            "samples": b.samples,
            "fairness_receipt": {
                "context_only_features": context_only,
                "excluded_attributes": ["gender", "religion", "caste", "location of residence"],
                "audit_flag_rule": (
                    f"The offline fairness audit flags disparity when |DP| or |EOD| exceeds "
                    f"{int(DP_EOD_TOLERANCE * 100)} percentage points (with 95% CI excluding 0), "
                    f"or indirect under-scoring when CAL exceeds +{int(CAL_TOLERANCE * 100)} percentage "
                    f"point with CI lower bound > 0."
                ),
            },
        })
        return card


# --- persistence ---------------------------------------------------------------------------
def persist_score(db, applicant: Applicant, result: dict, source: str = "live",
                  scored_at=None) -> ScoreLog:
    """Append one decision to the audit log, tagged with its provenance (`source` is
    'live' or 'simulation'; always written explicitly). After the commit it publishes a
    'decision' and a 'summary' event to the live stream (src/live.py); a publishing
    failure is logged and never fails the write."""
    if source not in SOURCES:
        raise ValueError(f"source must be one of {SOURCES}, got {source!r}")
    rec = result["recourse"]
    stab = result.get("stability") or {}
    log = ScoreLog(
        applicant=applicant,
        source=source,
        **({"scored_at": scored_at} if scored_at is not None else {}),
        raw_score=result["raw_probability"],
        calibrated_score=result["probability"],
        decision=result["decision"],
        approve_threshold=result["thresholds"]["approve"],
        refer_threshold=result["thresholds"]["refer"],
        model_version=result["model_version"],
        shap_values=[{k: c[k] for k in ("feature", "value", "shap")}
                     for c in result["explanation"]["contributions"]],
        shap_units=result["explanation"]["units"][:64],
        top_k_stability=stab.get("value"),
        stability_k=stab.get("k"),
        stability_noise=stab.get("noise_level"),
        recourse_status=rec["status"],
        recourse_suggestions=rec["changes"] or None,
        recourse_cost=rec["cost"],
        recourse_new_score=rec["new_probability"],
        recourse_violations=rec["violations"] or None,
        notes=json.dumps({"explanation": result["explanation"], "recourse": rec,
                          "stability": result.get("stability")}),
    )
    with ledger_lock:                      # read chain tail -> insert -> commit, atomically
        db.add(log)
        db.commit()
    db.refresh(log)
    publish_safely(db, "decision", lambda: decision_payload(log, applicant.reference))
    return log


def _with_reason_keys(explanation: dict | None) -> dict | None:
    """Backfill `reason_key` / `params` on logs written before the i18n contract.

    Old rows store only the English `reason`; the stable key is derivable from
    the feature and the direction of the effect, so the response stays uniform
    without rewriting the append-only row.
    """
    if not explanation:
        return explanation
    for c in explanation.get("contributions") or []:
        effect = "helps" if c.get("effect") == "raises" else "hurts"
        c.setdefault("reason_key", f"reason.{c.get('feature')}.{effect}")
        c.setdefault("params", {"value": c.get("value")})
    return explanation


def _with_action_keys(recourse: dict | None) -> dict | None:
    """Backfill `action_key` / `params` (and a plain sentence) on legacy recourse rows."""
    if not recourse:
        return recourse
    for c in recourse.get("changes") or []:
        c.setdefault("action_key", f"action.{c.get('feature')}")
        c.setdefault("params", {"from": c.get("current"), "to": c.get("suggested")})
        if not c.get("plain_text"):
            label = c.get("label") or c.get("feature")
            c["plain_text"] = f"{label} ({c.get('current')} → {c.get('suggested')})."
    return recourse


def log_to_response(log: ScoreLog) -> dict:
    """Rebuild the full response from the stored log, exactly as it was decided.

    position / neighbours are not persisted (they describe the training sample of the
    bundle that scored, not the decision), so stored history carries them as null."""
    stored = json.loads(log.notes or "{}")
    return {
        "score_id": log.id, "applicant_id": getattr(getattr(log, "applicant", None), "public_id", None),
        "scored_at": log.scored_at,
        "source": getattr(log, "source", None),
        "model_version": log.model_version, "probability": log.calibrated_score,
        "raw_probability": log.raw_score, "decision": log.decision,
        "thresholds": {"approve": log.approve_threshold, "refer": log.refer_threshold},
        "explanation": _with_reason_keys(stored.get("explanation")),
        "stability": stored.get("stability"),
        "recourse": _with_action_keys(stored.get("recourse")),
        "position": None, "neighbours": None,
        "prev_hash": getattr(log, "prev_hash", None), "row_hash": getattr(log, "row_hash", None),
    }


@lru_cache(maxsize=1)
def _load_default_service():
    if not config.MODEL_PATH.exists():
        raise ModelNotTrainedError(
            f"No model at {config.MODEL_PATH}. Run `python -m src.train` first.")
    return ScoringService(joblib.load(config.MODEL_PATH))


def get_service() -> ScoringService:
    """FastAPI dependency (overridden in tests)."""
    return _load_default_service()
