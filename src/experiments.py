"""
CreditSetu -- The five-strand experiment protocol (deep-dive Section 8), end to end

    python -m src.experiments            # full run (~10 min), writes outputs/results.json
    python -m src.experiments --quick    # smoke run (fewer seeds / samples)

Every headline number carries an uncertainty estimate: mean +/- sd over independent
generator seeds, and/or a moving-block bootstrap CI on the time-ordered test set.

  A   Model family (ranking)           LR / RF / XGB v1-default / XGB served, vs ceiling
  F11 Does the chronological split matter now?  chronological vs random split
  B   Calibration (RQ1) x signal (RQ2) uncalibrated / Platt / isotonic(CIR) crossfit /
                                       isotonic holdout / v1-style random 5-fold isotonic
  C   Recourse (RQ3, RQ4)              validity, coverage, feasibility, cost; per group
                                       and across fairness scenarios
  D   Fairness oracle (RQ5)            4 scenarios x fresh seeds, plus a power curve
  E   Robustness                       top-k stability vs perturbation size; negative
                                       controls (permutation importance, top-k rate)
  X   Cross-regime                     train on regime A, test on regime B
"""

import argparse
import json
import time

import numpy as np
import pandas as pd
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from xgboost import XGBClassifier

from src import config
from src.decision import threshold_sensitivity
from src.explain import top_k_stability, negative_control_report
from src.fairness_audit import audit, run_oracle_test, OFFLINE_AUDIT_N, ORACLE
from src.metrics import (all_metrics, auc, ks_statistic, block_bootstrap_ci, brier_skill,
                         calibration_slope_intercept, expected_calibration_error, mean_sd,
                         paired_diff)
from src.model import CreditModel, _as_matrix
from src.pipeline import generate, fit_and_score, score_frame, policy_thresholds
from src.recourse_engine import recourse_metrics
from src.recourse_cost import RecourseSpec, SYNTHETIC_SPEC
from src.mitigation import MITIGATIONS, apply_mitigation, evaluate, summarise_runs
from src import real_data
from src.splits import temporal_train_test_split, random_train_test_split
from src.synthetic_generator import MODEL_FEATURES, EXPERIMENT_FEATURES, CONTROL_FEATURES
from src.train import reliability_bins

V1_XGB = dict(n_estimators=100, max_depth=4, learning_rate=0.1)
METRIC_KEYS = ["auc", "ks", "brier", "brier_skill", "ece", "cal_slope", "cal_intercept"]


def _summ(list_of_dicts, keys=METRIC_KEYS):
    return {k: mean_sd([d[k] for d in list_of_dicts]) for k in keys}


def _ci_set(y, p, ref):
    return {
        "auc": block_bootstrap_ci(auc, y, p),
        "brier_skill": block_bootstrap_ci(lambda a, b: brier_skill(a, b, ref), y, p),
        "ece": block_bootstrap_ci(expected_calibration_error, y, p),
        "cal_slope": block_bootstrap_ci(lambda a, b: calibration_slope_intercept(a, b)[0], y, p),
        "cal_intercept": block_bootstrap_ci(lambda a, b: calibration_slope_intercept(a, b)[1], y, p),
    }


def _log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


# --- A: model family ---------------------------------------------------------------------
def experiment_a(seeds):
    rows = {k: [] for k in ["Logistic Regression", "Random Forest", "XGBoost (v1 default)",
                            "XGBoost (served: monotone, regularised)", "Ceiling (true probabilities)"]}
    for s in seeds:
        tr, te = temporal_train_test_split(generate(seed=s))
        Xtr, ytr = _as_matrix(tr, MODEL_FEATURES), tr["Y"].to_numpy()
        Xte, yte = _as_matrix(te, MODEL_FEATURES), te["Y"].to_numpy()
        preds = {
            "Logistic Regression": make_pipeline(StandardScaler(), LogisticRegression(max_iter=2000)).fit(Xtr, ytr).predict_proba(Xte)[:, 1],
            "Random Forest": RandomForestClassifier(n_estimators=200, max_depth=6, random_state=0, n_jobs=-1).fit(Xtr, ytr).predict_proba(Xte)[:, 1],
            "XGBoost (v1 default)": XGBClassifier(**V1_XGB, random_state=0, n_jobs=1).fit(Xtr, ytr).predict_proba(Xte)[:, 1],
            "XGBoost (served: monotone, regularised)": CreditModel(calibration="none").fit(tr).predict_raw(te),
            "Ceiling (true probabilities)": te["p_repay_true"].to_numpy(),
        }
        for k, p in preds.items():
            rows[k].append({"auc": auc(yte, p), "ks": ks_statistic(yte, p)})
    out = {k: _summ(v, ["auc", "ks"]) for k, v in rows.items()}
    lr = np.array([d["auc"] for d in rows["Logistic Regression"]])
    for k in rows:
        d = np.array([x["auc"] for x in rows[k]]) - lr
        out[k]["auc_minus_lr"] = {"mean": float(d.mean()), "wins_vs_lr": int((d > 0).sum()), "n": len(d)}
        if k != "Logistic Regression":
            out[k]["auc_vs_lr_paired"] = paired_diff([x["auc"] for x in rows[k]], lr)
    return out


# --- F11: chronological vs random split -----------------------------------------------
def experiment_split_check(seeds):
    res = {"chronological": [], "random": []}
    for s in seeds:
        df = generate(seed=s)
        for name, (tr, te) in {"chronological": temporal_train_test_split(df),
                               "random": random_train_test_split(df, seed=s)}.items():
            tr = tr.sort_values("application_date", kind="mergesort").reset_index(drop=True)
            m = CreditModel().fit(tr)
            res[name].append(all_metrics(te["Y"], m.predict_proba(te), m.train_base_rate_))
    out = {k: _summ(v) for k, v in res.items()}
    d = np.array([r["cal_intercept"] for r in res["chronological"]]) - np.array([r["cal_intercept"] for r in res["random"]])
    out["cal_intercept_gap"] = mean_sd(d)
    return out


def calibration_by_quarter(fitted):
    """Predicted vs observed repayment by application quarter -- the drift finding."""
    out = []
    for name, df in [("train", score_frame(fitted.model, fitted.train_df, fitted.approve_threshold, fitted.refer_threshold)),
                     ("test", fitted.test_df)]:
        q = pd.to_datetime(df["application_date"]).dt.to_period("Q").astype(str)
        for quarter, d in df.groupby(q):
            out.append({"split": name, "quarter": quarter, "n": int(len(d)),
                        "mean_predicted": float(d["probability"].mean()),
                        "observed": float(d["Y"].mean())})
    return out


# --- B: calibration x signal strength --------------------------------------------------
def _calibration_methods(tr, te):
    preds = {}
    base_none = CreditModel(calibration="none").fit(tr)
    preds["Uncalibrated"] = (base_none.predict_proba(te), base_none.train_base_rate_)
    for label, kw in [("Platt (time-aware cross-fit)", dict(calibration="platt")),
                      ("Isotonic CIR (time-aware cross-fit) [served]", dict(calibration="isotonic")),
                      ("Isotonic CIR (time-aware holdout)", dict(calibration="isotonic", scheme="holdout"))]:
        m = CreditModel(**kw).fit(tr)
        preds[label] = (m.predict_proba(te), m.train_base_rate_)
    v1 = CalibratedClassifierCV(base_none._new_base(), method="isotonic", cv=5)
    v1.fit(_as_matrix(tr, MODEL_FEATURES), tr["Y"].to_numpy())
    preds["Isotonic, random 5-fold ensemble (v1)"] = (v1.predict_proba(_as_matrix(te, MODEL_FEATURES))[:, 1],
                                                     base_none.train_base_rate_)
    return preds


def experiment_b(seeds, primary_seed):
    by_signal = {}
    for signal in ["weak", "medium", "strong"]:
        acc = {}
        ceiling = []
        for s in seeds:
            tr, te = temporal_train_test_split(generate(seed=s, signal_strength=signal))
            y = te["Y"].to_numpy()
            for k, (p, ref) in _calibration_methods(tr, te).items():
                acc.setdefault(k, []).append(all_metrics(y, p, ref))
            ceiling.append(all_metrics(y, te["p_repay_true"].to_numpy(), tr["Y"].mean()))
        by_signal[signal] = {k: _summ(v) for k, v in acc.items()}
        by_signal[signal]["Ceiling (true probabilities)"] = _summ(ceiling)
        served_k = "Isotonic CIR (time-aware cross-fit) [served]"
        by_signal[signal]["paired"] = {
            f"served_vs_{short}": {m: paired_diff([d[m] for d in acc[served_k]], [d[m] for d in acc[other]])
                                   for m in ("brier_skill", "ece", "auc")}
            for short, other in [("uncalibrated", "Uncalibrated"),
                                 ("v1_random_fold", "Isotonic, random 5-fold ensemble (v1)"),
                                 ("platt", "Platt (time-aware cross-fit)"),
                                 ("holdout", "Isotonic CIR (time-aware holdout)")]}
        _log(f"  B signal={signal} done")

    tr, te = temporal_train_test_split(generate(seed=primary_seed))
    y = te["Y"].to_numpy()
    primary = {}
    for k, (p, ref) in _calibration_methods(tr, te).items():
        primary[k] = {"point": all_metrics(y, p, ref), "ci95": _ci_set(y, p, ref),
                      "reliability": reliability_bins(y, p)}
    return {"by_signal": by_signal, "primary_seed": primary_seed, "primary": primary}


# --- C: recourse -------------------------------------------------------------------------
def _gap_ci(rows, col, n_boot=400, seed=0, protected="rural_proxy"):
    rng = np.random.default_rng(seed)
    d = rows.dropna(subset=[col]) if col == "cost" else rows
    g, r = d[d["group"] == protected][col].astype(float).to_numpy(), d[d["group"] != protected][col].astype(float).to_numpy()
    if len(g) < 5 or len(r) < 5:
        return None
    boots = [rng.choice(g, len(g)).mean() - rng.choice(r, len(r)).mean() for _ in range(n_boot)]
    return {"value": float(g.mean() - r.mean()), "lo": float(np.quantile(boots, 0.025)),
            "hi": float(np.quantile(boots, 0.975))}


def _scenario_recourse(seed, sc, max_applicants, spec=SYNTHETIC_SPEC, approve_q=None):
    """One world: fit, (optionally re-derive thresholds), recourse for non-approved applicants."""
    f = fit_and_score(generate(seed=seed, disparity_scenario=sc))
    a, test = f.approve_threshold, f.test_df
    if approve_q is not None:
        a, r = policy_thresholds(f.model, f.train_df, approve_q=approve_q, refer_q=approve_q / 2)
        test = score_frame(f.model, f.test_df, a, r)
    na = test[test["approved"] == 0]
    if max_applicants and len(na) > max_applicants:
        na = na.sample(max_applicants, random_state=0)
    return recourse_metrics(f.model, na, a, group_col="region_proxy", return_rows=True, spec=spec)


def _replicated_gaps(per_seed_results, protected="rural_proxy", reference="urban_proxy"):
    """Across independent seeds: per-seed rural - urban gaps, their mean with a paired
    t-interval, and how many seeds agree in sign. A finding that only holds on one seed is
    not reported as a finding."""
    out = {}
    for metric in ("coverage", "mean_cost"):
        g = [r["by_group"][protected][metric] for r in per_seed_results]
        u = [r["by_group"][reference][metric] for r in per_seed_results]
        pdiff = paired_diff(g, u)
        out[metric] = {"value": pdiff["mean_diff"], "lo": pdiff["lo"], "hi": pdiff["hi"],
                       "per_seed": [a - b for a, b in zip(g, u)],
                       "seeds_protected_higher": pdiff["wins"], "n_seeds": pdiff["n"],
                       "ci_excludes_zero": pdiff["ci_excludes_zero"]}
    rel = [r["by_group"][protected]["mean_cost"] / r["by_group"][reference]["mean_cost"] - 1
           for r in per_seed_results]
    out["relative_cost_gap"] = mean_sd(rel)
    return out


def _pooled(rows_list):
    rows = pd.concat(rows_list, ignore_index=True)
    out = {}
    for g, d in rows.groupby("group"):
        found = d.loc[d["found"], "cost"]
        out[g] = {"n_non_approved": int(len(d)), "coverage": float(d["valid"].mean()),
                  "mean_cost": float(found.mean()) if len(found) else None}
    return out


def experiment_c(primary, scenario_seeds, max_applicants, max_applicants_scenario):
    te = primary.test_df
    non_approved = te[te["approved"] == 0]
    if max_applicants and len(non_approved) > max_applicants:
        non_approved = non_approved.sample(max_applicants, random_state=0)
    served, rows = recourse_metrics(primary.model, non_approved, primary.approve_threshold,
                                    group_col="region_proxy", return_rows=True)
    served["group_gaps"] = {"coverage": _gap_ci(rows.assign(valid=rows["valid"].astype(float)), "valid"),
                            "mean_cost": _gap_ci(rows, "cost")}

    by_scenario = {}
    for sc in [1, 3, 4]:
        per_seed, rows_list = [], []
        for s in scenario_seeds:
            res, rws = _scenario_recourse(s * 10 + sc, sc, max_applicants_scenario)
            per_seed.append(res)
            rows_list.append(rws)
        by_scenario[sc] = {"by_group": _pooled(rows_list), "group_gaps": _replicated_gaps(per_seed),
                           "seeds": [s * 10 + sc for s in scenario_seeds],
                           "applicants_per_seed": max_applicants_scenario}
        _log(f"  C scenario {sc} done ({len(scenario_seeds)} seeds)")
    return {"served": served, "by_scenario": by_scenario,
            "definitions": {
                "validity_rate": "valid suggestions / suggestions generated (independent re-check)",
                "coverage": "non-approved applicants with valid recourse / all non-approved applicants",
                "feasibility_rate": "with valid recourse / eligible; eligible = crosses the approve threshold when every actionable feature moves to its cap",
                "cost": "weighted, range-normalised L1 change (recourse_cost.py) + 0.02 per feature changed",
                "max_features_changed": 3,
                "scenario_gaps": "rural - urban, mean over independent seeds with a paired t-interval"}}


def experiment_c_robustness(seeds, max_applicants):
    """Does the RQ4 finding survive the choices we made? Re-run scenarios 3 and 4 with
    (i) uniform recourse weights instead of the documented 1.0/2.0/2.5 tiers and
    (ii) a stricter and a looser approve threshold."""
    uniform = RecourseSpec(meta={f: dict(m, weight=(1.0 if m["weight"] is not None else None))
                                 for f, m in SYNTHETIC_SPEC.meta.items()},
                           direction=SYNTHETIC_SPEC.direction, actionable=SYNTHETIC_SPEC.actionable,
                           immutable=SYNTHETIC_SPEC.immutable, labels=SYNTHETIC_SPEC.labels,
                           action_text=SYNTHETIC_SPEC.action_text)
    variants = {"documented weights, approve top 60%": dict(),
                "uniform weights": dict(spec=uniform),
                "approve top 70% (looser)": dict(approve_q=0.30),
                "approve top 50% (stricter)": dict(approve_q=0.50)}
    out = {}
    for sc in [3, 4]:
        out[sc] = {}
        for name, kw in variants.items():
            per_seed = [_scenario_recourse(7000 + s * 10 + sc, sc, max_applicants, **kw)[0] for s in seeds]
            out[sc][name] = _replicated_gaps(per_seed)
        _log(f"  C-robustness scenario {sc} done")
    return out


def experiment_m(seeds, recourse_seed, recourse_n):
    """Mitigation on the oracle worlds: fairness gaps, accuracy and who-is-approved-at-what-risk
    over fresh seeds, plus recourse gaps under each mitigation."""
    out = {}
    for sc in [1, 3, 4]:
        runs = []
        for s in seeds:
            f = fit_and_score(generate(seed=s * 10 + sc, n=OFFLINE_AUDIT_N, disparity_scenario=sc))
            runs.append({name: evaluate(apply_mitigation(name, f.model, f.train_df, f.test_df,
                                                         f.approve_threshold, f.refer_threshold,
                                                         "region_proxy")[0],
                                        f.model, "region_proxy", "rural_proxy", seed=s)
                         for name in MITIGATIONS})
        out[sc] = {"summary": summarise_runs(runs), "seeds": [s * 10 + sc for s in seeds]}
        _log(f"  M scenario {sc} done")
    recourse = {}
    for sc in [3, 4]:
        f = fit_and_score(generate(seed=recourse_seed + sc, disparity_scenario=sc))
        recourse[sc] = {}
        for name in MITIGATIONS:
            te, adapter, _ = apply_mitigation(name, f.model, f.train_df, f.test_df,
                                              f.approve_threshold, f.refer_threshold, "region_proxy")
            na = te[te["approved"] == 0]
            if len(na) > recourse_n:
                na = na.sample(recourse_n, random_state=0)
            res, rows = recourse_metrics(f.model, na, f.approve_threshold, group_col="region_proxy",
                                         return_rows=True, adapter=adapter)
            res["group_gaps"] = {"coverage": _gap_ci(rows.assign(valid=rows["valid"].astype(float)), "valid"),
                                 "mean_cost": _gap_ci(rows, "cost")}
            recourse[sc][name] = res
    out["recourse"] = recourse
    out["expectations_stated_before_running"] = [
        "M1 shrinks the gaps under measurement bias (scenario 4) and barely changes scenario 3.",
        "M2 shrinks EOD in both scenarios; in scenario 3 it does so by approving riskier rural applicants.",
    ]
    out["expectation_check_note"] = (
        "The first expectation was formed before any mitigation run. A single development "
        "run (seed 150s, not reported) already suggested M1 WIDENS the scenario-3 gap; the "
        "reported seeds decide, and the summary states whether the expectation held.")
    return out


# --- D: fairness oracle ------------------------------------------------------------------
def experiment_d(seeds, power_seeds, primary):
    oracle = run_oracle_test(
        lambda sc, s: fit_and_score(generate(seed=s, n=OFFLINE_AUDIT_N, disparity_scenario=sc)).test_df,
        seeds=seeds)
    _log("  D oracle done")
    power = []
    for strength in [0.1, 0.2, 0.3, 0.4, 0.6]:
        verdicts = []
        for s in power_seeds:
            df_eval = fit_and_score(generate(seed=s, n=OFFLINE_AUDIT_N, disparity_scenario=4,
                                             disparity_strength=strength)).test_df
            verdicts.append(audit(df_eval, seed=s)["verdict"])
        power.append({"strength": strength, "detect_rate": float(np.mean([v == "indirect" for v in verdicts])),
                      "verdicts": verdicts})
    _log("  D power curve done")
    live = audit(primary.test_df)
    return {"oracle": {str(k): v for k, v in oracle.items()}, "seeds": list(seeds),
            "overall_match_rate": float(np.mean([v["match_rate"] for v in oracle.values()])),
            "power_curve_scenario4": power, "served_model_audit": live,
            "expected": {str(k): v for k, v in ORACLE.items()}}


# --- E: robustness -----------------------------------------------------------------------
def experiment_e(primary, n_applicants):
    te = primary.test_df.iloc[:n_applicants]
    stability = []
    rng = np.random.default_rng(0)
    for noise in [0.02, 0.05, 0.10]:
        for k in [3, 5]:
            s = top_k_stability(primary.model, te, k=k, noise_level=noise, seed=1)
            boots = [rng.choice(s, len(s)).mean() for _ in range(400)]
            stability.append({"k": k, "noise_level": noise, "mean": float(s.mean()),
                              "lo": float(np.quantile(boots, 0.025)), "hi": float(np.quantile(boots, 0.975)),
                              "n_applicants": int(len(s)), "perturbations_per_applicant": 50})
    tr, tst = primary.train_df, primary.test_df
    controls = {}
    for label, kw in [("served config", dict()),
                      ("v1 default config (unconstrained)", dict(params=V1_XGB, monotone=False))]:
        m = CreditModel(features=EXPERIMENT_FEATURES, calibration="none", **kw).fit(tr)
        controls[label] = negative_control_report(m, tst, tst["Y"].to_numpy(), CONTROL_FEATURES)
    return {"stability": stability, "negative_controls": controls,
            "perturbation": "actionable features only, Uniform(-r, r) x documented range, clipped, seed 1"}


# --- X: cross-regime ---------------------------------------------------------------------
def experiment_x(primary):
    _, te_b = temporal_train_test_split(generate(seed=99, regime="B"))
    te_b = score_frame(primary.model, te_b, primary.approve_threshold, primary.refer_threshold)
    ref = primary.model.train_base_rate_
    out = {}
    for name, d in [("regime A (same generator)", primary.test_df), ("regime B (shifted)", te_b)]:
        y, p = d["Y"].to_numpy(), d["probability"].to_numpy()
        out[name] = {"point": all_metrics(y, p, ref), "ci95": _ci_set(y, p, ref),
                     "approval_rate": float(d["approved"].mean()), "repay_rate": float(y.mean()),
                     "ceiling_auc": auc(y, d["p_repay_true"].to_numpy())}
    return out


def run(quick=False):
    t0 = time.time()
    seeds = list(range(3)) if quick else list(range(10))
    b_seeds = list(range(2)) if quick else list(range(5))
    results = {"meta": {"quick": quick, "generator_preset": config.GENERATOR_PRESET,
                        "signal_strength": config.SIGNAL_STRENGTH, "n": config.TRAIN_N,
                        "started": time.strftime("%Y-%m-%d %H:%M:%S")}}

    _log("Primary (served-identical) fit"); primary = fit_and_score(generate(), tune=True)
    results["primary"] = {"approve_threshold": primary.approve_threshold, "refer_threshold": primary.refer_threshold,
                          "params": primary.model.params,
                          "test_decision_mix": primary.test_df["decision"].value_counts(normalize=True).to_dict(),
                          "threshold_sensitivity": threshold_sensitivity(primary.test_df["probability"], primary.test_df["Y"]),
                          "calibration_by_quarter": calibration_by_quarter(primary)}
    _log("A: model family"); results["A"] = experiment_a(seeds)
    _log("F11: split check"); results["F11"] = experiment_split_check(seeds)
    _log("B: calibration x signal"); results["B"] = experiment_b(b_seeds, config.TRAIN_SEED)
    _log("C: recourse"); results["C"] = experiment_c(
        primary, scenario_seeds=list(range(200, 202)) if quick else list(range(200, 205)),
        max_applicants=150 if quick else None, max_applicants_scenario=150 if quick else 400)
    _log("C-robustness"); results["C_robustness"] = experiment_c_robustness(
        seeds=range(2) if quick else range(3), max_applicants=120 if quick else 300)
    _log("D: fairness oracle")
    results["D"] = experiment_d(seeds=(1000, 1001) if quick else (1000, 1001, 1002, 1003, 1004),
                                power_seeds=(3000,) if quick else (3000, 3001, 3002), primary=primary)
    _log("E: robustness"); results["E"] = experiment_e(primary, 100 if quick else 300)
    _log("X: cross-regime"); results["X"] = experiment_x(primary)
    _log("M: mitigation (synthetic oracle worlds)")
    results["M"] = experiment_m(seeds=range(500, 502) if quick else range(500, 510),
                                recourse_seed=6000, recourse_n=120 if quick else 300)
    _log("R: real-data portability check"); results["R"] = real_data.run(quick=quick, log=_log)
    results["meta"]["runtime_s"] = round(time.time() - t0, 1)

    out = config.OUTPUTS_DIR / ("results_quick.json" if quick else "results.json")
    out.write_text(json.dumps(results, indent=2, default=_json_default))
    _log(f"Wrote {out} in {results['meta']['runtime_s']} s")
    return results


def _json_default(o):
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating,)):
        return float(o)
    if isinstance(o, np.ndarray):
        return o.tolist()
    return str(o)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    run(quick=ap.parse_args().quick)
