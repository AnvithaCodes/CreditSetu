"""Read-only inference views over the frozen credit model."""
from functools import lru_cache
import json

import xgboost as xgb
from fastapi import APIRouter, Depends, HTTPException, Query

from .scoring import get_service
from src.model import _as_matrix

router = APIRouter()


@lru_cache(maxsize=3)
def dumps(booster):
    return tuple(booster.get_dump(dump_format="json"))


def split_name(key, features):
    if key.startswith("f") and key[1:].isdigit() and int(key[1:]) < len(features):
        return features[int(key[1:])]
    return key


def tree_result(node, feature_values, features, visited):
    visited.append(node["nodeid"])
    if "leaf" in node:
        return float(node["leaf"])
    name = split_name(node["split"], features)
    value = feature_values.get(name)
    branch = (node["missing"] if value is None else
              node["yes"] if float(value) < node["split_condition"] else node["no"])
    child = next(row for row in node["children"] if row["nodeid"] == branch)
    return tree_result(child, feature_values, features, visited)


@router.get("/model-lab")
def model_lab(sample:int=Query(0, ge=0), tree: int=Query(0, ge=0), svc=Depends(get_service)):
    samples = svc.bundle.samples
    model = svc.model
    trees = dumps(model.booster_)
    if sample >= len(samples) or tree >= len(trees):
        raise HTTPException(404, "This sample or tree is unavailable")
    profile = samples[sample]["features"]
    nodes = json.loads(trees[tree])
    visited = []
    leaf = tree_result(nodes, profile, model.features, visited)
    matrix = xgb.DMatrix(_as_matrix(profile, model.features))
    rounds = model.booster_.num_boosted_rounds()
    checkpoints = sorted({1, rounds, *(i*rounds//18 for i in range(1,18) if i*rounds//18)})
    progress = [{"trees": step, "margin": float(model.booster_.predict(
        matrix, output_margin=True, iteration_range=(0, step))[0])} for step in checkpoints]
    contribution, base = model.shap_values(profile)
    margin = float(model.margin(profile)[0])
    bias = float(base[0])
    return {
        "model_version":svc.version,"samples":[s["label"] for s in samples],"profile":profile,
        "features":model.features,"tree_count":len(trees),"tree":nodes,"visited":visited,"leaf":leaf,
        "progress":progress,"raw_margin":margin,"raw_probability":float(model.predict_raw(profile)[0]),
        "calibrated_probability":model.predict_one(profile),"bias":bias,
        "contributions":[{"feature":key,"shap":float(value)} for key,value in zip(model.features,contribution[0])],
        "additivity_error":abs(bias + float(contribution[0].sum()) - margin),
    }
