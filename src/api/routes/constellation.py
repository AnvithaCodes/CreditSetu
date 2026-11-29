from fastapi import APIRouter, Depends, HTTPException

from src.api.schemas import ConstellationResponse
from src.api.service import ScoringService, get_service
from src.constellation import NOTE

router = APIRouter(tags=["constellation"])


@router.get(
    "/constellation", response_model=ConstellationResponse,
    summary="Constellation: similarity map, not a risk map",
    description=(
        "A seeded sample (up to 600) of training applicants projected onto a 2-D PCA of "
        "the 7 standardised model features, each with the served model's calibrated "
        "P(repay) and policy band. This is a **similarity map, not a risk map**: nearby "
        "points had similar INPUTS; the axes have no risk meaning and distance is not a "
        "score. Ids are keyed hashes that cannot be mapped back to a training row; the data "
        "is synthetic. 503 if the served bundle predates the constellation "
        "(retrain with `python -m src.train`)."),
    responses={503: {"description": "The served bundle has no constellation; retrain with "
                                    "`python -m src.train`."}},
)
def constellation(svc: ScoringService = Depends(get_service)):
    c = svc.constellation
    if not c:
        raise HTTPException(503, "The served model bundle has no constellation. "
                                 "Retrain it with `python -m src.train`.")
    return {"note": NOTE, "model_version": svc.version, "features": c["features"],
            "explained_variance_ratio": c["explained_variance_ratio"],
            "components": c["components"], "n_train": c["n_train"],
            "points": [{**{k: pt[k] for k in ("id", "x", "y", "p", "band")}, "loan_amount": loan}
                       for pt, loan in zip(c["sample"], _loan_amounts(c))]}


def _loan_amounts(c: dict) -> list:
    """Loan amount of each sampled row, from the bundle's `sample_features` (the sampled
    rows' raw inputs, kept for nearest-neighbour deltas)."""
    rows = c.get("sample_features") or []
    if "loan_amount_requested" not in c["features"] or len(rows) != len(c["sample"]):
        return [None] * len(c["sample"])
    i = c["features"].index("loan_amount_requested")
    return [round(float(row[i]), 2) for row in rows]
