"""Read the separately frozen Platform release through the shared scoring code."""
from functools import lru_cache
import json

import joblib
from fastapi import APIRouter, HTTPException
from src.claims import evaluate_claims

from src.api.service import ModelNotTrainedError, ScoringService
from src.config import OUTPUTS_DIR

RELEASE = OUTPUTS_DIR / "platform_research"
# Read-only published research. The app-level SIGNED_IN guard still requires a desktop
# session, but researchers (who have no operational workspace profile) can read it too.
router = APIRouter(tags=["Platform research"])


@lru_cache(maxsize=1)
def get_service() -> ScoringService:
    path = RELEASE / "model.joblib"
    if not path.is_file():
        raise ModelNotTrainedError("The frozen Platform model artifact is missing")
    return ScoringService(joblib.load(path))


def frozen_json(name: str):
    path = RELEASE / name
    if not path.is_file():
        raise HTTPException(404, "The frozen Platform research artifact is missing")
    return json.loads(path.read_text(encoding="utf-8"))


@router.get("/model-card")
def model_card():
    svc = get_service()
    bundle = svc.bundle
    return {**frozen_json("model_card.json"),
            "model_version": svc.version, "trained_at": bundle.trained_at,
            "thresholds": svc.thresholds, "test_metrics": bundle.test_metrics,
            "threshold_sensitivity": bundle.threshold_sensitivity,
            "reliability": bundle.reliability, "samples": bundle.samples}


@router.get("/samples")
def samples():
    return get_service().bundle.samples


@router.get("/research/results")
def results():
    data = frozen_json("results.json")
    data.setdefault("meta", {})["file"] = "results.json"
    return data


@router.get("/research/claims")
def claims():
    return evaluate_claims(results())


@router.get("/audit/latest")
def audit():
    data = results()
    return {key: data.get(key) for key in ("D", "C", "meta")}
