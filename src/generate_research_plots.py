"""
CreditSetu -- Report / paper figures

    python -m src.generate_research_plots

Reads outputs/results.json (python -m src.experiments) and the served bundle
(python -m src.train) and writes PNGs to research_plots/. Every figure is regenerated from
fixed seeds, so the report can always be rebuilt from scratch.

Colours: validated categorical slots (blue / orange / aqua -- CVD-safe as a set) and a
blue <-> red diverging pair for polarity; grids recessive; one y-axis per panel.
"""

import json

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from sklearn.metrics import roc_curve

from src import config
from src.pipeline import generate, score_frame
from src.splits import temporal_train_test_split
from src.synthetic_generator import FEATURE_LABELS

S1, S2, S3 = "#2a78d6", "#eb6834", "#1baf7a"
RAISE, LOWER = "#2a78d6", "#e34948"
INK, INK2, MUTED, GRID = "#0b0b0b", "#52514e", "#898781", "#e1e0d9"

plt.rcParams.update({
    "figure.dpi": 150, "savefig.dpi": 200, "savefig.bbox": "tight",
    "font.family": "sans-serif", "font.size": 10, "axes.titlesize": 11, "axes.titleweight": "bold",
    "axes.edgecolor": "#c3c2b7", "axes.labelcolor": INK2, "xtick.color": MUTED, "ytick.color": MUTED,
    "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.6, "axes.axisbelow": True,
    "axes.spines.top": False, "axes.spines.right": False, "legend.frameon": False,
    "lines.linewidth": 2, "figure.facecolor": "#fcfcfb", "axes.facecolor": "#fcfcfb",
})
OUT = config.PLOTS_DIR


def _save(fig, name):
    fig.savefig(OUT / name)
    plt.close(fig)
    print("  wrote", name)


def reliability(R):
    fig, ax = plt.subplots(figsize=(6, 5.4))
    prim = R["B"]["primary"]
    ax.plot([0.5, 1], [0.5, 1], ls=":", color=MUTED, lw=1.2, label="Perfect calibration")
    for key, color, short in [("Uncalibrated", S2, "Uncalibrated"),
                              ("Isotonic, random 5-fold ensemble (v1)", S3, "v1: random 5-fold isotonic"),
                              ("Isotonic CIR (time-aware cross-fit) [served]", S1, "Served: time-aware CIR")]:
        bins = prim[key]["reliability"]
        x = [b["mean_predicted"] for b in bins]; y = [b["observed"] for b in bins]
        ece = prim[key]["point"]["ece"]
        ax.plot(x, y, marker="o", ms=5, color=color, label=f"{short} (ECE {ece:.3f})")
    lo = min(min(min(b["mean_predicted"], b["observed"]) for b in prim[k]["reliability"]) for k in prim) - 0.02
    ax.set_xlim(lo, 0.95); ax.set_ylim(lo, 0.95)
    ax.set_xlabel("Mean predicted P(repay)  (decile bins)"); ax.set_ylabel("Observed repayment rate")
    ax.set_title("Reliability on the held-out future (medium signal)")
    ax.legend(loc="upper left", fontsize=8.5)
    _save(fig, "reliability_diagram.png")


def served_test():
    bundle = joblib.load(config.MODEL_PATH)
    _, te = temporal_train_test_split(generate())
    return bundle, score_frame(bundle.model, te, bundle.approve_threshold, bundle.refer_threshold)


def roc_and_scores(bundle, te):
    y, p = te["Y"].to_numpy(), te["probability"].to_numpy()
    fig, ax = plt.subplots(figsize=(5.6, 5))
    for prob, color, label in [(p, S1, "Served model"), (te["p_repay_true"], MUTED, "Ceiling (true probabilities)")]:
        fpr, tpr, _ = roc_curve(y, prob)
        from sklearn.metrics import auc as _auc
        ax.plot(fpr, tpr, color=color, label=f"{label}  AUC {_auc(fpr, tpr):.3f}",
                ls="-" if color == S1 else "--", lw=2 if color == S1 else 1.4)
    ax.plot([0, 1], [0, 1], ls=":", color=GRID)
    ax.set_xlabel("False positive rate"); ax.set_ylabel("True positive rate")
    ax.set_title("ROC on the held-out future"); ax.legend(loc="lower right", fontsize=8.5)
    _save(fig, "roc_curve.png")

    fig, ax = plt.subplots(figsize=(7, 4))
    bins = np.linspace(p.min(), p.max(), 40)
    ax.hist(p[y == 1], bins=bins, color=S1, alpha=0.75, label="Repaid (Y=1)", edgecolor="#fcfcfb", lw=0.5)
    ax.hist(p[y == 0], bins=bins, color=S2, alpha=0.75, label="Defaulted (Y=0)", edgecolor="#fcfcfb", lw=0.5)
    for t, name in [(bundle.approve_threshold, "approve"), (bundle.refer_threshold, "refer")]:
        ax.axvline(t, color=INK2, lw=1, ls="--")
        ax.text(t, ax.get_ylim()[1] * 0.95, f" {name} ≥ {t:.3f}", color=INK2, fontsize=8, va="top")
    ax.set_xlabel("Calibrated P(repay)"); ax.set_ylabel("Applicants")
    ax.set_title("Score distribution by eventual outcome, with policy thresholds"); ax.legend(fontsize=8.5)
    _save(fig, "score_distribution.png")


def shap_importance(bundle, te):
    m = bundle.model
    contrib, _ = m.shap_values(te)
    mean_abs = np.abs(contrib).mean(axis=0)
    order = np.argsort(mean_abs)
    fig, ax = plt.subplots(figsize=(7, 4))
    ax.barh([FEATURE_LABELS[m.features[i]][0] for i in order], mean_abs[order], color=S1, height=0.6)
    for i, v in enumerate(mean_abs[order]):
        ax.text(v, i, f" {v:.3f}", va="center", fontsize=8, color=INK2)
    ax.set_xlabel("Mean |SHAP|  (log-odds of the raw margin)")
    ax.set_title("Global attribution of the served model (exact TreeSHAP)")
    ax.grid(axis="y", visible=False)
    _save(fig, "feature_importance.png")


def experiment_a(R):
    A = R["A"]
    names = [k for k in A if not k.startswith("Ceiling")]
    fig, ax = plt.subplots(figsize=(7.5, 3.8))
    means = [A[k]["auc"]["mean"] for k in names]; sds = [A[k]["auc"]["sd"] for k in names]
    colors = [S1 if "served" in k else "#9ec5f4" for k in names]
    ax.barh(names, means, xerr=sds, color=colors, height=0.55, error_kw=dict(ecolor=INK2, lw=1, capsize=3))
    ceil = A["Ceiling (true probabilities)"]["auc"]["mean"]
    ax.axvline(ceil, color=S2, ls="--", lw=1.4)
    ax.text(ceil + 0.0005, len(names) - 0.6, f"ceiling {ceil:.3f}", color=S2, fontsize=8, ha="left")
    for i, v in enumerate(means):
        ax.text(0.552, i, f"{v:.3f}", va="center", fontsize=8.5, color="#0b0b0b")
    ax.set_xlim(0.55, 0.625); ax.invert_yaxis(); ax.grid(axis="y", visible=False)
    ax.set_xlabel(f"Held-out AUC, mean ± sd over {A[names[0]]['auc']['n']} seeds")
    ax.set_title("Experiment A: model family (ranking)")
    _save(fig, "experiment_a_model_family.png")


def signal_strength(R):
    B = R["B"]["by_signal"]
    sig = ["weak", "medium", "strong"]
    methods = [("Uncalibrated", S2, "Uncalibrated"),
               ("Isotonic, random 5-fold ensemble (v1)", S3, "v1 random 5-fold"),
               ("Isotonic CIR (time-aware cross-fit) [served]", S1, "Served (time-aware CIR)")]
    fig, axes = plt.subplots(1, 2, figsize=(10, 3.8))
    x = np.arange(3); w = 0.26
    for j, (key, color, label) in enumerate(methods):
        for ax, metric in zip(axes, ["brier_skill", "ece"]):
            vals = [B[s][key][metric]["mean"] for s in sig]
            err = [B[s][key][metric]["sd"] for s in sig]
            ax.bar(x + (j - 1) * w, vals, w * 0.92, yerr=err, color=color, label=label,
                   error_kw=dict(ecolor=INK2, lw=0.8, capsize=2))
    axes[0].plot(x, [B[s]["Ceiling (true probabilities)"]["brier_skill"]["mean"] for s in sig],
                 "_", ms=30, mew=2, color=INK, label="Ceiling")
    for ax, t in zip(axes, ["Brier skill vs base-rate predictor (higher = better)", "ECE (lower = better)"]):
        ax.set_xticks(x, [s.capitalize() for s in sig]); ax.set_title(t); ax.grid(axis="x", visible=False)
    fig.legend(*axes[0].get_legend_handles_labels(), loc="lower center", ncol=4, fontsize=8.5,
               bbox_to_anchor=(0.5, -0.08))
    fig.suptitle("Experiments B + RQ2: calibration across assumed signal strengths (mean ± sd, 5 seeds)",
                 fontsize=11, fontweight="bold", y=1.03)
    _save(fig, "experiment_b_signal_strength.png")


def threshold_sensitivity(R):
    rows = R["primary"]["threshold_sensitivity"]
    t = [r["threshold"] for r in rows]
    a, r_ = R["primary"]["approve_threshold"], R["primary"]["refer_threshold"]
    fig, axes = plt.subplots(1, 2, figsize=(10, 3.6), sharex=True)
    axes[0].plot(t, [r["approval_rate"] for r in rows], color=S1)
    axes[0].set_title("Approval rate"); axes[0].set_ylim(0, 1)
    axes[1].plot(t, [r["default_rate_approved"] for r in rows], color=S2, label="Default rate among approved")
    axes[1].plot(t, [r["good_payers_declined"] for r in rows], color=S3, label="Share of good payers declined")
    axes[1].set_title("Error trade-off"); axes[1].legend(fontsize=8)
    for ax in axes:
        ax.axvline(a, color=INK2, ls="--", lw=1); ax.set_xlabel("Approve threshold on P(repay)")
        ax.yaxis.set_major_formatter(matplotlib.ticker.PercentFormatter(1.0))
    axes[0].text(a, 0.05, f" served {a:.3f}", fontsize=8, color=INK2)
    fig.suptitle("Decision policy: threshold sensitivity on the held-out future (illustrative thresholds)",
                 fontsize=11, fontweight="bold", y=1.03)
    _save(fig, "threshold_sensitivity.png")


def calibration_drift(R):
    rows = R["primary"]["calibration_by_quarter"]
    fig, ax = plt.subplots(figsize=(9, 3.8))
    import pandas as pd
    periods = [pd.Period(r["quarter"]) for r in rows]
    start = min(periods)
    x = np.array([(pr - start).n for pr in periods])
    all_q = [str(start + i) for i in range(x.max() + 1)]
    for split in ("train", "test"):          # separate segments: no line across the embargo gap
        idx = [i for i, r in enumerate(rows) if r["split"] == split]
        ax.plot(x[idx], [rows[i]["observed"] for i in idx], color=S2, marker="o", ms=4,
                label="Observed repayment" if split == "train" else None)
        ax.plot(x[idx], [rows[i]["mean_predicted"] for i in idx], color=S1, marker="o", ms=4,
                label="Mean predicted" if split == "train" else None)
    first_test = x[next(i for i, r in enumerate(rows) if r["split"] == "test")]
    last_train = x[max(i for i, r in enumerate(rows) if r["split"] == "train")]
    ax.axvspan(first_test - 0.5, x.max() + 0.5, color="#cde2fb", alpha=0.45, lw=0)
    ylo, yhi = ax.get_ylim()
    ax.text(first_test - 0.3, yhi - 0.002, "held-out future", fontsize=8, color=INK2, va="top")
    if first_test - last_train > 1:
        ax.text((first_test + last_train) / 2, ylo + 0.002, "embargo", fontsize=7.5,
                color=INK2, ha="center", va="bottom", rotation=90)
    ax.set_xticks(np.arange(len(all_q)), all_q, rotation=60, fontsize=7.5)
    ax.yaxis.set_major_formatter(matplotlib.ticker.PercentFormatter(1.0))
    ax.set_title("Calibration under temporal drift: the model over-predicts repayment as conditions worsen")
    ax.legend(fontsize=8.5, loc="lower left")
    _save(fig, "calibration_drift.png")


def fairness(R):
    D = R["D"]["oracle"]
    sc = ["1", "2", "3", "4"]
    names = ["1: no disparity", "2: compensating\nproxy", "3: real outcome\ngap", "4: measurement\nbias"]
    fig, axes = plt.subplots(1, 2, figsize=(12, 4.2))
    x = np.arange(4); w = 0.36
    axes[0].bar(x - w / 2, [D[s]["mean_dp"] for s in sc], w * 0.92, color=S1, label="Demographic parity diff")
    axes[0].bar(x + w / 2, [D[s]["mean_eod"] for s in sc], w * 0.92, color=S2, label="Equal opportunity diff")
    for v in (0.05, -0.05):
        axes[0].axhline(v, color=MUTED, ls="--", lw=1)
    axes[0].set_title("Approval gaps (rural − urban); tolerance ±0.05")
    axes[0].legend(fontsize=8, loc="lower left")
    axes[1].bar(x, [D[s]["mean_cal_gap"] for s in sc], 0.5, color=S1)
    axes[1].axhline(0.01, color=MUTED, ls="--", lw=1)
    axes[1].text(-0.4, 0.0105, "indirect flag > 0.01", fontsize=7.5, color=INK2, ha="left", va="bottom")
    axes[1].set_title("Group calibration gap (rural under-scored if > 0)")
    verdict_names = [f"{n}\n{sum(v == D[s]['expected'] for v in D[s]['verdicts'])}/{len(D[s]['verdicts'])} "
                     f"= '{D[s]['expected']}'" for n, s in zip(names, sc)]
    for ax, labels in zip(axes, [names, verdict_names]):
        ax.set_xticks(x, labels, fontsize=7.5); ax.axhline(0, color="#c3c2b7", lw=1); ax.grid(axis="x", visible=False)
    fig.suptitle("Experiment D: fairness audit against a known oracle (means over fresh seeds)",
                 fontsize=11, fontweight="bold", y=1.03)
    _save(fig, "experiment_d_fairness_oracle.png")

    p = R["D"]["power_curve_scenario4"]
    fig, ax = plt.subplots(figsize=(5.6, 3.6))
    ax.plot([r["strength"] for r in p], [r["detect_rate"] for r in p], color=S1, marker="o", ms=6)
    ax.set_ylim(-0.05, 1.05); ax.yaxis.set_major_formatter(matplotlib.ticker.PercentFormatter(1.0))
    ax.set_xlabel("Measurement-bias strength s (mean shift = s/2 of range)")
    ax.set_ylabel("Runs labelled 'indirect'")
    ax.set_title("Audit power: detecting measurement bias (scenario 4)")
    _save(fig, "experiment_d_power_curve.png")


def recourse(R):
    C = R["C"]["by_scenario"]
    sc = ["1", "3", "4"]
    names = ["1: no disparity", "3: real outcome\ngap", "4: measurement\nbias"]
    fig, axes = plt.subplots(1, 2, figsize=(10, 3.8))
    x = np.arange(3); w = 0.36
    for ax, metric, title in [(axes[0], "coverage", "Recourse coverage (non-approved with valid recourse)"),
                              (axes[1], "mean_cost", "Mean recourse cost (weighted L1)")]:
        for j, (g, color, label) in enumerate([("urban_proxy", S1, "Urban proxy"), ("rural_proxy", S2, "Rural proxy (protected)")]):
            vals = [C[s]["by_group"][g][metric] for s in sc]
            ax.bar(x + (j - 0.5) * w, vals, w * 0.92, color=color, label=label)
            for i, v in enumerate(vals):
                ax.text(x[i] + (j - 0.5) * w, v, f"{v:.2f}" if metric == "mean_cost" else f"{v:.0%}",
                        ha="center", va="bottom", fontsize=7.5, color=INK2)
        ax.set_xticks(x, names, fontsize=8.5); ax.set_title(title); ax.grid(axis="x", visible=False)
    axes[0].set_ylim(0.7, 1.0); axes[0].yaxis.set_major_formatter(matplotlib.ticker.PercentFormatter(1.0))
    fig.legend(*axes[0].get_legend_handles_labels(), loc="lower center", ncol=2, fontsize=8.5,
               bbox_to_anchor=(0.5, -0.1))
    fig.suptitle("Experiment C / RQ4: is recourse equally available and equally cheap across groups?",
                 fontsize=11, fontweight="bold", y=1.03)
    _save(fig, "experiment_c_recourse_by_group.png")


def rq4_replication(R):
    """Every seed as a dot, mean and t-interval as a bar: the finding is shown to replicate."""
    C = R["C"]["by_scenario"]
    sc = ["1", "3", "4"]
    names = ["1: no disparity", "3: real outcome\ngap", "4: measurement\nbias"]
    fig, axes = plt.subplots(1, 2, figsize=(10, 3.9))
    for ax, metric, title, fmt in [(axes[0], "coverage", "Recourse coverage gap (rural − urban)", "pts"),
                                   (axes[1], "mean_cost", "Recourse cost gap (rural − urban)", "cost")]:
        for i, s_ in enumerate(sc):
            g = C[s_]["group_gaps"][metric]
            scale = 100 if fmt == "pts" else 1
            ax.errorbar(i, g["value"] * scale, yerr=[[(g["value"] - g["lo"]) * scale], [(g["hi"] - g["value"]) * scale]],
                        fmt="s", color=S1, ms=8, capsize=5, lw=1.6, zorder=3)
            xs = i + np.linspace(-0.18, 0.18, len(g["per_seed"]))
            ax.scatter(xs, np.array(g["per_seed"]) * scale, color=S2, s=22, zorder=4, edgecolor="#fcfcfb", lw=0.6)
        ax.axhline(0, color="#c3c2b7", lw=1)
        ax.set_xticks(range(3), names, fontsize=8.5)
        ax.set_title(title)
        ax.grid(axis="x", visible=False)
    axes[0].set_ylabel("percentage points")
    n = C["3"]["group_gaps"]["coverage"]["n_seeds"]
    from matplotlib.lines import Line2D
    fig.legend([Line2D([], [], marker="o", ls="", color=S2), Line2D([], [], marker="s", ls="", color=S1)],
               ["one independent seed", f"mean and 95% t-interval (n = {n})"], loc="lower center", ncol=2,
               fontsize=8.5, bbox_to_anchor=(0.5, -0.08))
    fig.suptitle("RQ4 replicated: recourse gaps across independent seeds", fontsize=11, fontweight="bold", y=1.03)
    _save(fig, "experiment_c_rq4_replication.png")


def mitigation(R):
    if "M" not in R:
        return
    M = R["M"]
    mits = [("M0_none", S2, "M0: none"), ("M1_group_recalibration", S1, "M1: group recalibration"),
            ("M2_equal_opportunity_thresholds", S3, "M2: equal-opportunity thresholds")]
    sc = ["1", "3", "4"]
    names = ["1: no disparity", "3: real outcome\ngap", "4: measurement\nbias"]
    fig, axes = plt.subplots(1, 2, figsize=(11, 4))
    x = np.arange(3); w = 0.26
    for j, (m, color, label) in enumerate(mits):
        vals = [M[s_]["summary"][m]["eod"]["mean"] for s_ in sc]
        errs = [M[s_]["summary"][m]["eod"]["sd"] for s_ in sc]
        axes[0].bar(x + (j - 1) * w, vals, w * 0.92, yerr=errs, color=color, label=label,
                    error_kw=dict(ecolor=INK2, lw=0.8, capsize=2))
    axes[0].axhline(0, color="#c3c2b7", lw=1)
    for v in (0.05, -0.05):
        axes[0].axhline(v, color=MUTED, ls="--", lw=0.8)
    axes[0].set_xticks(x, names, fontsize=8.5); axes[0].grid(axis="x", visible=False)
    axes[0].set_title("Equal-opportunity gap (rural − urban)")
    s3 = M["3"]["summary"]
    for j, (m, color, label) in enumerate(mits):
        bg = s3[m]["by_group"]
        vals = [bg["urban_proxy"]["default_rate_among_approved"]["mean"], bg["rural_proxy"]["default_rate_among_approved"]["mean"]]
        axes[1].bar(np.arange(2) + (j - 1) * w, vals, w * 0.92, color=color)
        for k, v in enumerate(vals):
            axes[1].text(k + (j - 1) * w, v, f"{v:.1%}", ha="center", va="bottom", fontsize=7.5, color=INK2)
    lo = min(s3[m]["by_group"][g]["default_rate_among_approved"]["mean"] for m, _, _ in mits for g in ("urban_proxy", "rural_proxy"))
    axes[1].set_ylim(lo - 0.03, None)
    axes[1].yaxis.set_major_formatter(matplotlib.ticker.PercentFormatter(1.0))
    axes[1].set_xticks(range(2), ["Urban proxy", "Rural proxy (protected)"]); axes[1].grid(axis="x", visible=False)
    axes[1].set_title("Scenario 3: default rate among approved applicants")
    fig.legend(*axes[0].get_legend_handles_labels(), loc="lower center", ncol=3, fontsize=8.5, bbox_to_anchor=(0.5, -0.08))
    fig.suptitle("Mitigation: closing the gap, and what it costs (mean ± sd over fresh seeds)",
                 fontsize=11, fontweight="bold", y=1.03)
    _save(fig, "mitigation_tradeoff.png")


def real_data(R):
    if "R" not in R:
        return
    RR = R["R"]
    fig, axes = plt.subplots(1, 2, figsize=(11, 3.8))
    for ax, ds in zip(axes, ["taiwan", "german"]):
        mf = RR[ds]["model_family"]
        names = list(mf)
        means = [mf[k]["auc"]["mean"] for k in names]
        sds = [mf[k]["auc"]["sd"] for k in names]
        colors = [S1 if "served" in k else ("#9ec5f4" if k != "Logistic Regression" else S2) for k in names]
        ax.barh(names, means, xerr=sds, color=colors, height=0.55, error_kw=dict(ecolor=INK2, lw=1, capsize=3))
        lo = min(means) - 0.04
        for i, v in enumerate(means):
            ax.text(lo + 0.002, i, f"{v:.3f}", va="center", fontsize=8.5, color=INK)
        ax.set_xlim(lo, max(m_ + s_ for m_, s_ in zip(means, sds)) + 0.01); ax.invert_yaxis(); ax.grid(axis="y", visible=False)
        info = RR["datasets"][ds]
        ax.set_title(f"{ds.title()} (n = {info['n']:,})")
        ax.set_xlabel(f"Held-out AUC, mean ± sd over {len(RR['seeds'])} split seeds")
    axes[1].set_yticklabels([])
    fig.suptitle("Real-data portability check: on real data, boosting beats logistic regression",
                 fontsize=11, fontweight="bold", y=1.03)
    _save(fig, "real_data_model_family.png")


def main():
    path = config.RESULTS_PATH if config.RESULTS_PATH.exists() else config.OUTPUTS_DIR / "results_quick.json"
    R = json.loads(path.read_text())
    print(f"Plotting from {path.name}")
    reliability(R); experiment_a(R); signal_strength(R); threshold_sensitivity(R)
    calibration_drift(R); fairness(R); recourse(R)
    rq4_replication(R); mitigation(R); real_data(R)
    bundle, te = served_test()
    roc_and_scores(bundle, te); shap_importance(bundle, te)


if __name__ == "__main__":
    main()
