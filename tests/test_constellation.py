"""Constellation: 2-D PCA similarity map (not a risk map) + nearest neighbours."""
import copy
import dataclasses

import numpy as np
import pytest

from src.constellation import NOTE, fit_constellation, metadata, nearest, project
from src.decision import decide
from src.synthetic_generator import FEATURE_LABELS, MODEL_FEATURES


@pytest.fixture(scope="module")
def const(fitted):
    return fit_constellation(fitted.model, fitted.train_df, fitted.approve_threshold, fitted.refer_threshold)


def _train_matrix(fitted):
    return fitted.train_df[MODEL_FEATURES].to_numpy(dtype=float)


def _row_features(const, i):
    return dict(zip(const["features"], const["sample_features"][i]))


# --- module ----------------------------------------------------------------------------
def test_mean_and_scale_match_numpy(fitted, const):
    X = _train_matrix(fitted)
    assert const["features"] == list(MODEL_FEATURES)
    np.testing.assert_allclose(const["mean"], X.mean(axis=0))
    std = X.std(axis=0, ddof=0)
    np.testing.assert_allclose(const["scale"], np.where(std == 0, 1.0, std))


def test_model_card_metadata_is_projection_only(const):
    """Spec bullet 3: the model card carries projection metadata only -- never the points."""
    import json

    m = metadata(const)
    assert set(m) == {"features", "mean", "scale", "components", "explained_variance_ratio",
                      "n_sample", "n_train", "note"}
    assert m["note"] == NOTE == "similarity map, not a risk map"
    assert "sample" not in m and "sample_features" not in m
    for k in ("features", "mean", "scale", "components", "explained_variance_ratio", "n_sample", "n_train"):
        assert m[k] == const[k]
    json.dumps(m)  # must serialise into model_card.json as-is


def test_zero_std_feature_gets_unit_scale(fitted):
    df = fitted.train_df.head(300).copy()
    df["digital_engagement_score"] = 0.5
    c = fit_constellation(fitted.model, df, fitted.approve_threshold, fitted.refer_threshold, n_sample=50)
    assert c["scale"][MODEL_FEATURES.index("digital_engagement_score")] == 1.0
    assert all(np.isfinite([pt["x"] for pt in c["sample"]]))


def test_components_orthonormal_and_sign_rule(const):
    C = np.asarray(const["components"])
    assert C.shape == (2, len(MODEL_FEATURES))
    np.testing.assert_allclose(C @ C.T, np.eye(2), atol=1e-10)
    for row in C:
        assert row[np.argmax(np.abs(row))] > 0
    evr = const["explained_variance_ratio"]
    assert len(evr) == 2 and 0 < evr[1] <= evr[0] < 1


def test_fit_is_deterministic(fitted, const):
    # Same key -> identical constellation; the geometry never depends on the key.
    again = fit_constellation(fitted.model, fitted.train_df, fitted.approve_threshold,
                              fitted.refer_threshold, id_key=const["id_key"])
    assert again == const
    other = fit_constellation(fitted.model, fitted.train_df, fitted.approve_threshold, fitted.refer_threshold)
    assert other["components"] == const["components"]
    assert [(p["x"], p["y"]) for p in other["sample"]] == [(p["x"], p["y"]) for p in const["sample"]]


def test_ids_cannot_be_reversed_by_hashing_positions(fitted, const):
    """The id key is secret: hashing candidate positions (the old sha1(seed:pos) scheme, or any
    unkeyed hash) must not reproduce any id, and the key is never served."""
    import hashlib
    ids = {pt["id"] for pt in const["sample"]}
    for seed in (0, const["seed"]):
        guesses = {"n" + hashlib.sha1(f"{seed}:{i}".encode()).hexdigest()[:10]
                   for i in range(const["n_train"])}
        assert not ids & guesses
    assert "id_key" not in metadata(const)


def test_sample_size_and_anonymised_unique_ids(fitted, const):
    n = len(fitted.train_df)
    assert const["n_train"] == n and const["n_sample"] == min(600, n) == len(const["sample"])
    assert len(const["sample_features"]) == len(const["sample"])
    ids = [pt["id"] for pt in const["sample"]]
    assert len(set(ids)) == len(ids)
    raw = {str(v) for v in fitted.train_df.index}
    for i in ids:
        assert i.startswith("n") and len(i) == 11 and i not in raw and i[1:] not in raw
    small = fit_constellation(fitted.model, fitted.train_df.head(40), fitted.approve_threshold,
                              fitted.refer_threshold)
    assert small["n_sample"] == 40 == len(small["sample"])


def test_points_carry_calibrated_p_and_band(fitted, const):
    for i in (0, 17, len(const["sample"]) - 1):
        pt = const["sample"][i]
        p = fitted.model.predict_one(_row_features(const, i))
        assert pt["p"] == pytest.approx(p, abs=1e-12)
        assert pt["band"] == decide(p, fitted.approve_threshold, fitted.refer_threshold)


def test_projecting_a_sampled_row_reproduces_its_xy(const):
    for i in (0, 5, 299):
        pt = const["sample"][i]
        assert project(const, _row_features(const, i)) == pytest.approx([pt["x"], pt["y"]], abs=1e-6)


def test_nearest_is_sorted_with_correct_deltas_and_self_first(const):
    i = 42
    own = _row_features(const, i)
    nb = nearest(const, own, k=5)
    assert len(nb) == 5
    assert nb[0]["id"] == const["sample"][i]["id"] and nb[0]["distance"] == 0.0
    dists = [n["distance"] for n in nb]
    assert dists == sorted(dists)

    # a perturbed applicant: deltas are neighbour - applicant in raw units, distance in 7-D z-space
    app = {**own, "transaction_frequency": own["transaction_frequency"] + 3.0, "age": 40}
    nb = nearest(const, app, k=5)
    mean, scale = np.asarray(const["mean"]), np.asarray(const["scale"])
    S = np.asarray(const["sample_features"])
    zx = (np.array([app[f] for f in MODEL_FEATURES]) - mean) / scale
    full = np.sqrt((((S - mean) / scale - zx) ** 2).sum(axis=1))
    assert [n["distance"] for n in nb] == [round(float(d), 6) for d in np.sort(full)[:5]]
    by_id = {pt["id"]: j for j, pt in enumerate(const["sample"])}
    for n in nb:
        j = by_id[n["id"]]
        assert [d["feature"] for d in n["deltas"]] == list(MODEL_FEATURES)
        for d, f in zip(n["deltas"], MODEL_FEATURES):
            assert d["label"] == FEATURE_LABELS[f][0]
            assert d["applicant"] == app[f]
            assert d["neighbour"] == S[j, MODEL_FEATURES.index(f)]
            assert d["delta"] == pytest.approx(d["neighbour"] - d["applicant"], abs=1e-6)
        assert (n["x"], n["y"], n["band"]) == (const["sample"][j]["x"], const["sample"][j]["y"],
                                                const["sample"][j]["band"])


def test_nearest_ties_broken_by_id(const):
    c = copy.deepcopy(const)
    c["sample"] = c["sample"][:3]
    c["sample_features"] = [c["sample_features"][0]] * 3       # three identical rows
    nb = nearest(c, _row_features(c, 0), k=3)
    assert [n["id"] for n in nb] == sorted(pt["id"] for pt in c["sample"])


# --- API -------------------------------------------------------------------------------
def _features(bundle):
    return dict(bundle.samples[0]["features"])


def _use_bundle(client, b):
    from src.api.main import app
    from src.api.service import ScoringService, get_service
    svc = ScoringService(b)
    app.dependency_overrides[get_service] = lambda: svc


def test_get_constellation(client, bundle):
    r = client.get("/api/constellation")
    assert r.status_code == 200
    body = r.json()
    assert body["note"] == NOTE == "similarity map, not a risk map"
    assert body["model_version"] == bundle.version
    assert body["features"] == list(MODEL_FEATURES)
    assert len(body["points"]) == bundle.constellation["n_sample"]
    first = body["points"][0]
    assert {k: first[k] for k in ("id", "x", "y", "p", "band")} ==         {k: bundle.constellation["sample"][0][k] for k in ("id", "x", "y", "p", "band")}
    assert first["loan_amount"] > 0
    assert len(body["components"]) == 2 and len(body["explained_variance_ratio"]) == 2
    # The id key is a secret: it never appears in the API or in the OpenAPI document.
    assert bundle.constellation["id_key"] not in r.text
    assert "id_key" not in r.text and "sample_features" not in r.text
    assert "503" in client.app.openapi()["paths"]["/api/constellation"]["get"]["responses"]


def test_constellation_503_without_map(client, bundle):
    _use_bundle(client, dataclasses.replace(bundle, constellation={}))
    r = client.get("/api/constellation")
    assert r.status_code == 503 and "python -m src.train" in r.json()["detail"]
    # scoring still works; the similarity fields are simply null
    s = client.post("/api/score", json={"features": _features(bundle)}).json()
    assert s["position"] is None and s["neighbours"] is None
    w = client.post("/api/whatif", json=_features(bundle)).json()
    assert w["position"] is None and w["neighbours"] is None


def test_score_and_whatif_carry_position_and_neighbours(client, bundle):
    f = _features(bundle)
    expected = project(bundle.constellation, f)
    for body in (client.post("/api/score", json={"features": f}).json(),
                 client.post("/api/whatif", json=f).json()):
        assert body["position"] == expected and len(body["position"]) == 2
        assert len(body["neighbours"]) == 5
        n = body["neighbours"][0]
        assert set(n) == {"id", "distance", "x", "y", "p", "band", "deltas"}
        assert len(n["deltas"]) == len(MODEL_FEATURES)
        # The service wires the module through unchanged: same 5 rows, same order, same deltas.
        assert body["neighbours"] == nearest(bundle.constellation, f, k=5)


def test_rescore_carries_neighbours_but_history_does_not(client, bundle):
    first = client.post("/api/score", json={"features": _features(bundle)}).json()
    second = client.post(f"/api/applicants/{first['applicant_id']}/rescore").json()
    assert len(second["neighbours"]) == 5 and len(second["position"]) == 2
    detail = client.get(f"/api/applicants/{first['applicant_id']}").json()
    assert len(detail["history"]) == 2
    for h in detail["history"]:
        assert h["position"] is None and h["neighbours"] is None


def test_old_bundle_without_attribute_still_scores(client, bundle):
    old = copy.copy(bundle)
    del old.constellation                      # what an unpickled pre-slice-8 bundle looks like
    assert not hasattr(old, "constellation")
    _use_bundle(client, old)
    r = client.post("/api/score", json={"features": _features(bundle)})
    assert r.status_code == 200 and r.json()["position"] is None
    assert client.get("/api/constellation").status_code == 503


def test_openapi_documents_the_constellation():
    from src.api.main import app
    schema = app.openapi()
    assert "/api/constellation" in schema["paths"]
    op = schema["paths"]["/api/constellation"]["get"]
    assert op["tags"] == ["constellation"]
    assert "similarity map, not a risk map" in op["description"]
    comps = schema["components"]["schemas"]
    assert "similarity map, not a risk map" in comps["ConstellationResponse"]["description"]
    for name in ("ScoreResponse", "WhatIfResponse"):
        props = comps[name]["properties"]
        assert "similarity map, not a risk map" in props["position"]["description"]
        assert "similarity map, not a risk map" in props["neighbours"]["description"]


def test_points_carry_the_sampled_rows_loan_amount(client, fitted, bundle):
    """loan_amount is the sampled row's own (synthetic) raw input -- it sizes the landing
    hero's nodes."""
    c = bundle.constellation
    i = c["features"].index("loan_amount_requested")
    amounts = [pt["loan_amount"] for pt in client.get("/api/constellation").json()["points"]]
    expected = [row[i] for row in c["sample_features"]]
    assert amounts == pytest.approx(expected, abs=0.01)
    lo, hi = fitted.train_df["loan_amount_requested"].min(), fitted.train_df["loan_amount_requested"].max()
    assert all(lo - 0.01 <= a <= hi + 0.01 for a in amounts)


def test_loan_amount_is_null_without_stored_features(client, bundle):
    _use_bundle(client, dataclasses.replace(bundle, constellation={**bundle.constellation, "sample_features": []}))
    assert {pt["loan_amount"] for pt in client.get("/api/constellation").json()["points"]} == {None}
