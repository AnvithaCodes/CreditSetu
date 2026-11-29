"""
CreditSetu -- Claims registry: every sentence we publish, checked against the numbers

    python -m src.cli validate            # PASS/FAIL table, writes outputs/claims_report.md
    python -m src.cli validate --no-fail  # same, but exit 0 even if a claim fails (CI smoke)

v1's README and research summary made claims ('XGBoost outperforms', 'generalisation is
proven', 'isotonic is best') that the code's own output contradicted (findings F1, F9). The
fix is structural: each factual statement used in the README, research summary, paper or viva
is registered here with an executable check against outputs/results.json. If a re-run changes
a result, the claim FAILS and the wording must change -- it cannot silently go stale.

Rules a check must follow:
  * a comparison ('A beats B', 'mitigation shrinks the gap') passes only if the paired 95%
    interval over seeds excludes zero in the claimed direction -- a better mean is not enough;
  * a 'no difference' claim passes only if the interval INCLUDES zero;
  * every check returns the evidence string that is printed next to it.

This registry verifies statements against results. It is not pre-registration: expectations
that WERE stated before running live in experiments.py (mitigation) and fairness_audit.py
(flag rule); this file records what we ended up claiming, and proves the data supports it.
"""

import argparse
import json
import sys
from dataclasses import dataclass
from typing import Callable

from src import config


@dataclass
class Claim:
    id: str
    section: str
    statement: str
    check: Callable


def _ci(d, k_lo="lo", k_hi="hi", digits=4):
    return f"{d.get('mean_diff', d.get('value', 0)):+.{digits}f} [{d[k_lo]:+.{digits}f}, {d[k_hi]:+.{digits}f}]"


def _get(R, *path):
    cur = R
    for p in path:
        cur = cur[p] if not isinstance(cur, dict) or p in cur else cur[str(p)]
    return cur


def _ms_ci(m):
    """CI for a mean from mean/sd/n (t ~ 2.0-2.8 for n=5-10; use exact t)."""
    from scipy.stats import t
    n = m["n"]
    half = t.ppf(0.975, n - 1) * m["sd"] / n ** 0.5 if n > 1 else 0.0
    return m["mean"] - half, m["mean"] + half


# --- the checks ----------------------------------------------------------------------------
def c_cal_rank(R):
    d = _get(R, "B", "by_signal", "medium", "paired", "served_vs_uncalibrated", "auc")
    return abs(d["mean_diff"]) < 1e-4, f"AUC diff {d['mean_diff']:+.2e}"


def c_cal_bss(R):
    ok, ev = True, []
    for sig in ("weak", "medium", "strong"):
        d = _get(R, "B", "by_signal", sig, "paired", "served_vs_uncalibrated", "brier_skill")
        if sig != "strong":
            ok &= d["lo"] > 0
        ev.append(f"{sig} {_ci(d)}")
    return ok, "; ".join(ev)


def c_cal_ece(R):
    d = _get(R, "B", "by_signal", "medium", "paired", "served_vs_uncalibrated", "ece")
    return d["hi"] < 0, f"ECE diff {_ci(d)}"


def c_cal_beats_v1(R):
    d = _get(R, "B", "by_signal", "medium", "paired", "served_vs_v1_random_fold", "brier_skill")
    return d["lo"] > 0, f"Brier skill diff {_ci(d)}"


def c_platt_tie(R):
    d = _get(R, "B", "by_signal", "medium", "paired", "served_vs_platt", "brier_skill")
    return d["lo"] <= 0 <= d["hi"], f"CIR - Platt Brier skill {_ci(d)} (interval includes 0)"


def c_synth_lr(R):
    d = _get(R, "A", "XGBoost (served: monotone, regularised)", "auc_vs_lr_paired")
    return d["hi"] <= 0.002, f"served XGB - LR AUC {_ci(d)}"


def c_real_xgb(R):
    ev = []
    for ds in ("taiwan", "german"):
        d = _get(R, "R", ds, "model_family", "XGBoost (served config, re-tuned)", "auc_vs_lr")
        ev.append(f"{ds} {_ci(d)}")
    t = _get(R, "R", "taiwan", "model_family", "XGBoost (served config, re-tuned)", "auc_vs_lr")
    return t["lo"] > 0, "; ".join(ev)


def c_split_matters(R):
    lo, hi = _ms_ci(_get(R, "F11", "cal_intercept_gap"))
    return hi < 0, f"chronological - random intercept gap 95% CI [{lo:+.3f}, {hi:+.3f}]"


def c_drift(R):
    c = _get(R, "B", "primary", "Isotonic CIR (time-aware cross-fit) [served]", "ci95", "cal_intercept")
    return c["hi"] < 0, f"calibration-in-the-large {c['value']:+.3f} [{c['lo']:+.3f}, {c['hi']:+.3f}]"


def c_rec_valid(R):
    o = _get(R, "C", "served", "overall")
    return o["validity_rate"] == 1.0 and o["immutable_violations"] == 0, \
        f"validity {o['validity_rate']:.3f}, immutable violations {o['immutable_violations']}, n={o['n_non_approved']}"


def c_rec_cov(R):
    o = _get(R, "C", "served", "overall")
    return o["coverage"] >= 0.80, f"coverage {o['coverage']:.3f}"


def _gap(R, sc, metric):
    return _get(R, "C", "by_scenario", sc, "group_gaps", metric)


def c_rq4_s3_cov(R):
    d = _gap(R, 3, "coverage")
    return d["hi"] < 0 and d["seeds_protected_higher"] == 0, \
        f"rural - urban coverage {_ci(d, digits=3)}; rural higher in {d['seeds_protected_higher']}/{d['n_seeds']} seeds"


def c_rq4_s3_cost(R):
    d = _gap(R, 3, "mean_cost")
    rel = _get(R, "C", "by_scenario", 3, "group_gaps", "relative_cost_gap")
    return d["lo"] <= 0 <= d["hi"], f"rural - urban cost {_ci(d, digits=3)}; relative {rel['mean']:+.0%} (interval includes 0)"


def c_rq4_s4_cov(R):
    d = _gap(R, 4, "coverage")
    return d["hi"] < 0, f"rural - urban coverage {_ci(d, digits=3)}"


def c_rq4_control(R):
    d = _gap(R, 1, "coverage")
    c = _gap(R, 1, "mean_cost")
    return d["lo"] <= 0 <= d["hi"] and c["lo"] <= 0 <= c["hi"], \
        f"scenario 1 coverage {_ci(d, digits=3)}, cost {_ci(c, digits=3)}"


def c_rq4_robust(R):
    rob = _get(R, "C_robustness", 3)
    ev, n_sig = [], 0
    for name, v in rob.items():
        n_sig += v["coverage"]["hi"] < 0
        ev.append(f"{name}: {v['coverage']['value']:+.3f} [{v['coverage']['lo']:+.3f}, {v['coverage']['hi']:+.3f}]")
    return n_sig < len(rob), f"significant in {n_sig}/{len(rob)} variants; " + "; ".join(ev)


def c_audit_no_false(R):
    o = _get(R, "D", "oracle")
    v = o["1"]["verdicts"] + o["2"]["verdicts"]
    return all(x == "none" for x in v), f"scenario 1+2 verdicts: {v.count('none')}/{len(v)} none"


def c_audit_detects(R):
    o = _get(R, "D", "oracle")
    v = o["3"]["verdicts"] + o["4"]["verdicts"]
    return all(x != "none" for x in v), f"scenario 3+4 flagged in {sum(x != 'none' for x in v)}/{len(v)} runs"


def c_audit_attr(R):
    m = _get(R, "D", "oracle", "4", "match_rate")
    return m >= 0.6, f"scenario 4 labelled 'indirect' in {m:.0%} of runs"


def c_stability(R):
    s = [x for x in _get(R, "E", "stability") if x["k"] == 3 and x["noise_level"] == 0.05][0]
    return s["lo"] >= 0.9, f"top-3 overlap {s['mean']:.3f} [{s['lo']:.3f}, {s['hi']:.3f}]"


def c_noise(R):
    v = _get(R, "E", "negative_controls", "served config")
    return v["control_share_of_importance"] < 0.05, \
        f"noise share {v['control_share_of_importance']:.1%}; in top-3 {v['control_in_topk_rate']:.1%} vs chance {v['control_in_topk_chance']:.1%}"


def c_regime(R):
    c = _get(R, "X", "regime B (shifted)", "ci95", "cal_intercept")
    return c["lo"] > 0, f"regime-B calibration-in-the-large {c['value']:+.2f} [{c['lo']:+.2f}, {c['hi']:+.2f}]"


def _mit(R, sc, m):
    return _get(R, "M", sc, "summary", m)


def c_m1_fixes_s4(R):
    d = _mit(R, 4, "M1_group_recalibration")["vs_M0"]
    return d["abs_cal_gap"]["hi"] < 0, \
        f"|DP| change {_ci(d['abs_dp'], digits=3)}; |CAL| change {_ci(d['abs_cal_gap'], digits=3)}"


def c_m1_widens_s3(R):
    d = _mit(R, 3, "M1_group_recalibration")["vs_M0"]["abs_dp"]
    return d["hi"] > 0 and d["mean_diff"] > 0, f"|DP| change {_ci(d, digits=3)} (positive = gap wider; no significant reduction)"


def c_m2_closes(R):
    ev, ok = [], True
    for sc in (3, 4):
        d = _mit(R, sc, "M2_equal_opportunity_thresholds")["vs_M0"]["abs_eod"]
        ok &= d["hi"] < 0
        ev.append(f"scenario {sc} |EOD| change {_ci(d, digits=3)}")
    return ok, "; ".join(ev)


def c_m2_cost(R):
    d = _mit(R, 3, "M2_equal_opportunity_thresholds")["by_group"]["rural_proxy"]["default_rate_vs_M0"]
    return d["lo"] > 0, f"rural default rate among approved, M2 - M0: {_ci(d, digits=4)}"


def c_mit_auc(R):
    ev, ok = [], True
    for sc in (1, 3, 4):
        for m in ("M1_group_recalibration", "M2_equal_opportunity_thresholds"):
            d = _mit(R, sc, m)["vs_M0"]["auc"]
            ok &= abs(d["mean_diff"]) < 0.005
            ev.append(f"s{sc} {m[:2]} {d['mean_diff']:+.4f}")
    return ok, "; ".join(ev)


def c_real_fidelity(R):
    e = _get(R, "R", "taiwan_primary", "shap_fidelity_max_abs_error")
    return e < 1e-4, f"max |sum(SHAP)+base - margin| = {e:.1e}"


def c_real_rec(R):
    o = _get(R, "R", "taiwan_primary", "recourse", "overall")
    return o["validity_rate"] == 1.0 and o["immutable_violations"] == 0, \
        f"validity {o['validity_rate']:.3f}, coverage {o['coverage']:.3f}, n={o['n_non_approved']}"


def c_real_cal_rank(R):
    ev, ok = [], True
    for ds in ("taiwan", "german"):
        d = _get(R, "R", ds, "calibration", "paired_served_vs_uncalibrated", "auc")
        ok &= abs(d["mean_diff"]) < 1e-4
        ev.append(f"{ds} AUC diff {d['mean_diff']:+.1e}")
    return ok, "; ".join(ev)


def c_real_german_ece(R):
    d = _get(R, "R", "german", "calibration", "paired_served_vs_uncalibrated", "ece")
    return d["lo"] <= 0 <= d["hi"], f"German ECE change {_ci(d)} (interval includes 0)"


def c_real_taiwan_cal_ns(R):
    d = _get(R, "R", "taiwan", "calibration", "paired_served_vs_uncalibrated", "brier_skill")
    return d["lo"] > 0, \
        f"Taiwan Brier skill change {_ci(d)} ({'significant' if d['lo'] > 0 else 'not significant'})"


def c_real_age(R):
    a = _get(R, "R", "taiwan", "audit", "age_group")
    lo, hi = _ms_ci(a["dp"])
    return hi < 0, f"under-26 minus 26+ approval rate {a['dp']['mean']:+.3f}, 95% CI [{lo:+.3f}, {hi:+.3f}]; verdicts {a['verdicts']}"


def c_real_m1_age(R):
    d = _get(R, "R", "taiwan", "mitigation", "age_group", "M1_group_recalibration", "vs_M0", "abs_dp")
    e = _get(R, "R", "taiwan", "mitigation", "age_group", "M2_equal_opportunity_thresholds", "vs_M0", "abs_dp")
    return d["hi"] > 0 and e["hi"] < 0, f"M1 |DP| change {_ci(d, digits=3)}; M2 |DP| change {_ci(e, digits=3)}"


CLAIMS = [
    Claim("CAL-1", "B / RQ1", "Calibration does not change ranking (identical AUC).", c_cal_rank),
    Claim("CAL-2", "B / RQ1-2", "Time-aware calibration raises Brier skill at weak and medium signal; at strong signal the gain is not significant (reported).", c_cal_bss),
    Claim("CAL-3", "B / RQ1", "Time-aware calibration lowers ECE (medium signal).", c_cal_ece),
    Claim("CAL-4", "B", "The time-aware cross-fit beats v1's random 5-fold isotonic ensemble.", c_cal_beats_v1),
    Claim("CAL-5", "B", "Platt and centered isotonic are statistically indistinguishable, so 'isotonic is best' is not claimed.", c_platt_tie),
    Claim("CAL-6", "B / drift", "Under drift, the served model over-predicts repayment for later applicants.", c_drift),
    Claim("A-1", "A", "On the synthetic data, XGBoost does not beat logistic regression.", c_synth_lr),
    Claim("SPLIT-1", "F11", "With drift, the chronological split gives a materially different calibration picture from a random split.", c_split_matters),
    Claim("REC-1", "C / RQ3", "Every recourse suggestion is valid and no immutable feature is ever changed.", c_rec_valid),
    Claim("REC-2", "C / RQ3", "At least 80% of non-approved applicants receive valid recourse.", c_rec_cov),
    Claim("RQ4-1", "C / RQ4", "Scenario 3: the protected group gets less recourse coverage, in every seed.", c_rq4_s3_cov),
    Claim("RQ4-2", "C / RQ4", "Scenario 3: a higher recourse COST for the protected group is NOT established (interval includes zero).", c_rq4_s3_cost),
    Claim("RQ4-3", "C / RQ4", "Scenario 4 (equal true creditworthiness): the protected group still gets less recourse coverage.", c_rq4_s4_cov),
    Claim("RQ4-4", "C / RQ4", "Control: with no disparity (scenario 1), no recourse gap is detected.", c_rq4_control),
    Claim("RQ4-5", "C / RQ4", "The scenario-3 coverage gap is NOT robust: in an independent 3-seed replication it is not significant under every weight/threshold variant.", c_rq4_robust),
    Claim("AUD-1", "D / RQ5", "The audit raises no false alarm on the benign scenarios.", c_audit_no_false),
    Claim("AUD-2", "D / RQ5", "The audit flags every scenario with introduced disparity.", c_audit_detects),
    Claim("AUD-3", "D / RQ5", "Measurement bias is attributed correctly ('indirect') in a majority of runs.", c_audit_attr),
    Claim("E-1", "E", "Top-3 explanations are stable (>= 0.9 overlap) under +/-5% perturbation.", c_stability),
    Claim("E-2", "E", "Negative-control noise features receive under 5% of importance.", c_noise),
    Claim("X-1", "Cross-regime", "Calibration does not transfer to the shifted regime; generalisation is not claimed.", c_regime),
    Claim("MIT-1", "M", "Group-aware recalibration (M1) removes the measurement-bias calibration gap (scenario 4); its approval-gap reduction is reported, not claimed.", c_m1_fixes_s4),
    Claim("MIT-2", "M", "M1 does NOT shrink the approval gap when the outcome difference is real (scenario 3); the point estimate widens it.", c_m1_widens_s3),
    Claim("MIT-3", "M", "Equal-opportunity thresholds (M2) shrink the EOD gap in scenarios 3 and 4.", c_m2_closes),
    Claim("MIT-4", "M", "In scenario 3, M2 raises the default rate among approved protected-group applicants.", c_m2_cost),
    Claim("MIT-5", "M", "Neither mitigation changes AUC by more than 0.005.", c_mit_auc),
    Claim("R-1", "Real data", "On Taiwan (n = 30,000) XGBoost beats logistic regression; on German (n = 1,000) the advantage is reported but not significant.", c_real_xgb),
    Claim("R-2", "Real data", "On real data, calibration leaves ranking unchanged (AUC within 1e-4; tiny differences come from ties where the calibrator clamps scores outside its fitted range).", c_real_cal_rank),
    Claim("R-3", "Real data", "On German credit, the ECE improvement from calibration is NOT significant.", c_real_german_ece),
    Claim("R-4", "Real data", "On Taiwan, calibration gives a small but significant Brier-skill gain.", c_real_taiwan_cal_ns),
    Claim("R-5", "Real data", "SHAP explains the served model exactly on real data.", c_real_fidelity),
    Claim("R-6", "Real data", "Recourse on real data is always valid and never changes an immutable feature.", c_real_rec),
    Claim("R-7", "Real data", "Taiwan applicants under 26 are approved less often than older applicants.", c_real_age),
    Claim("R-8", "Real data", "On Taiwan age groups, M2 shrinks the approval gap while M1 does not (replicates the synthetic pattern).", c_real_m1_age),
]


# Strands of the experiment protocol (experiments.py). Sections outside A-E keep their own
# label: M (mitigation), R (real data) and X (cross-checks: the split check and cross-regime).
STRANDS = {"A": "Model family", "B": "Calibration", "C": "Recourse", "D": "Fairness audit",
           "E": "Explanations", "M": "Mitigation", "R": "Real data", "X": "Cross-checks"}


def strand_of(section: str) -> str:
    head = section.split("/")[0].strip()
    if head in ("A", "B", "C", "D", "E", "M"):
        return head
    if head == "Real data":
        return "R"
    return "X"


def code_location(fn) -> dict:
    """Where a claim's check lives, for the claims page ("click for evidence and code")."""
    import inspect
    from pathlib import Path
    lines, start = inspect.getsourcelines(fn)
    path = Path(inspect.getsourcefile(fn)).resolve()
    try:
        rel = path.relative_to(config.PROJECT_ROOT).as_posix()
    except (AttributeError, ValueError):
        rel = f"src/{path.name}"
    return {"file": rel, "line": start, "function": fn.__name__, "source": "".join(lines).rstrip()}


def evaluate_claims(R):
    rows = []
    for c in CLAIMS:
        try:
            ok, evidence = c.check(R)
            status = "PASS" if ok else "FAIL"
        except (KeyError, IndexError, TypeError, ZeroDivisionError) as e:
            status, evidence = "MISSING", f"result not found ({type(e).__name__}: {e})"
        rows.append({"id": c.id, "section": c.section, "strand": strand_of(c.section),
                     "statement": c.statement, "status": status, "evidence": evidence,
                     "code": code_location(c.check)})
    return rows


def to_markdown(rows, source):
    n_pass = sum(r["status"] == "PASS" for r in rows)
    lines = [f"# Claims validation\n",
             f"_Generated by `python -m src.cli validate` from `{source}`. "
             f"{n_pass}/{len(rows)} claims pass._\n",
             "| ID | Section | Claim | Status | Evidence |", "|---|---|---|---|---|"]
    esc = lambda t: str(t).replace("|", "\\|")
    for r in rows:
        lines.append(f"| {r['id']} | {esc(r['section'])} | {esc(r['statement'])} | **{r['status']}** | {esc(r['evidence'])} |")
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-fail", action="store_true")
    ap.add_argument("--results", default=None)
    a = ap.parse_args(argv)
    path = a.results or (config.RESULTS_PATH if config.RESULTS_PATH.exists()
                         else config.OUTPUTS_DIR / "results_quick.json")
    R = json.loads(open(path, encoding="utf-8").read())
    rows = evaluate_claims(R)
    for r in rows:
        print(f"[{r['status']:7s}] {r['id']:8s} {r['statement']}\n            {r['evidence']}")
    md = to_markdown(rows, getattr(path, "name", str(path)))
    (config.OUTPUTS_DIR / "claims_report.md").write_text(md, encoding="utf-8")
    n_bad = sum(r["status"] != "PASS" for r in rows)
    print(f"\n{len(rows) - n_bad}/{len(rows)} claims pass. Report: outputs/claims_report.md")
    if n_bad and not a.no_fail:
        sys.exit(1)


if __name__ == "__main__":
    main()
