"""
CreditSetu -- reproducible verification of Phase 1-5 claims.

Run from the repository root:
    pip install -r requirements.txt seaborn
    python verify_pipeline.py

Every number quoted in the review notes comes from this script. It makes no changes
to the repository code; it only imports from src/ and prints results.
"""
import sys, warnings
from pathlib import Path
warnings.filterwarnings("ignore")
SRC = Path(__file__).resolve().parent / "src"
sys.path.insert(0, str(SRC))            # src/ modules use flat imports (see finding F7)

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import RandomForestClassifier
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import make_pipeline
from sklearn.metrics import roc_auc_score, brier_score_loss
from sklearn.calibration import CalibratedClassifierCV
from sklearn.model_selection import TimeSeriesSplit
from xgboost import XGBClassifier
from synthetic_generator import generate_synthetic_applicants, MODEL_FEATURES
from train_baseline import temporal_train_test_split
from calibrate import expected_calibration_error

REG = dict(n_estimators=150, max_depth=2, learning_rate=0.03, min_child_weight=40,
           subsample=0.8, colsample_bytree=0.8, reg_lambda=5, random_state=0)
NOISE = [MODEL_FEATURES.index("noise_feature_1"), MODEL_FEATURES.index("noise_feature_2")]


def split(seed, n=10000):
    df = generate_synthetic_applicants(n, regime="A", signal_strength="medium", seed=seed)
    tr, te = temporal_train_test_split(df, 0.3)
    return tr, te


def xy(d):
    return d[MODEL_FEATURES].values, d["Y"].values


def check_experiment_a(seeds=20):
    print("\n[F1] Experiment A over", seeds, "seeds (standardized LR; ceiling = AUC of true probabilities)")
    res = {k: [] for k in ["LR", "RF", "XGB default", "XGB regularized", "ceiling"]}
    for s in range(seeds):
        tr, te = split(s)
        (Xtr, ytr), (Xte, yte) = xy(tr), xy(te)
        models = {
            "LR": make_pipeline(StandardScaler(), LogisticRegression(max_iter=1000)),
            "RF": RandomForestClassifier(n_estimators=100, max_depth=6, random_state=0),
            "XGB default": XGBClassifier(n_estimators=100, max_depth=4, learning_rate=0.1, random_state=0),
            "XGB regularized": XGBClassifier(**REG),
        }
        for k, m in models.items():
            m.fit(Xtr, ytr)
            res[k].append(roc_auc_score(yte, m.predict_proba(Xte)[:, 1]))
        res["ceiling"].append(roc_auc_score(yte, te["p_repay_true"].values))
    for k, v in res.items():
        print(f"   {k:16s} mean AUC {np.mean(v):.3f}  sd {np.std(v):.3f}")
    d = np.array(res["XGB default"]) - np.array(res["LR"])
    print(f"   XGB default minus LR: mean {d.mean():+.4f}; XGB ahead in {(d > 0).sum()}/{seeds} seeds")


def check_split_and_embargo():
    tr, te = split(42)
    cut = te.application_date.min()
    pending = (tr.outcome_date > cut).mean()
    print("\n[F6] Temporal split")
    print("   order assertion runs after sort+slice, so it cannot fail (holds by construction)")
    print(f"   share of training rows whose outcome is not yet observable at first test application: {pending:.1%}")


def check_noise_and_thresholds():
    tr, te = split(42)
    (Xtr, ytr), (Xte, yte) = xy(tr), xy(te)
    print("\n[F2] Negative controls (share of XGBoost importance on the 2 pure-noise features)")
    for name, params in [("default", dict(n_estimators=100, max_depth=4, learning_rate=0.1, random_state=0)),
                         ("regularized", REG)]:
        m = XGBClassifier(**params).fit(Xtr, ytr)
        fi = m.feature_importances_
        print(f"   {name:12s}: {fi[NOISE].sum() / fi.sum():.1%}")
    print("\n[F3] Decision thresholds from config.py (approve 0.65, refer 0.45) on test scores")
    base = XGBClassifier(**REG)
    cal = CalibratedClassifierCV(base, method="isotonic", cv=5).fit(Xtr, ytr)
    p = cal.predict_proba(Xte)[:, 1]
    print(f"   score range {p.min():.2f}-{p.max():.2f}, median {np.median(p):.2f}")
    print(f"   Approve {(p >= .65).mean():.1%} | Refer {((p >= .45) & (p < .65)).mean():.1%} | Reject {(p < .45).mean():.1%}")


def check_calibration_folds():
    tr, te = split(42)
    (Xtr, ytr), (Xte, yte) = xy(tr), xy(te)
    print("\n[F4/F5] Calibration: ordinary 5-fold vs TimeSeriesSplit; isotonic vs Platt (single split; ECE noise ~0.005)")
    for cvname, cv in [("ordinary 5-fold", 5), ("TimeSeriesSplit(5)", TimeSeriesSplit(n_splits=5))]:
        for meth in ["isotonic", "sigmoid"]:
            m = CalibratedClassifierCV(XGBClassifier(**REG), method=meth, cv=cv).fit(Xtr, ytr)
            p = m.predict_proba(Xte)[:, 1]
            print(f"   {cvname:20s} {meth:9s} ECE {expected_calibration_error(yte, p):.4f}  Brier {brier_score_loss(yte, p):.4f}")


def check_calibration_informativeness():
    tr, te = split(42)
    (Xtr, ytr), (Xte, yte) = xy(tr), xy(te)
    cal = CalibratedClassifierCV(XGBClassifier(n_estimators=100, max_depth=4, learning_rate=0.1, random_state=42),
                                 method="isotonic", cv=5).fit(Xtr, ytr)
    p = cal.predict_proba(Xte)[:, 1]
    const = np.full(len(yte), ytr.mean()); bc = brier_score_loss(yte, const)
    print("\n[F10] Is 'ECE below 1%' informative? Compare with a constant (no-information) predictor")
    for name, q in [("isotonic (team config)", p), ("constant base rate", const), ("true probabilities (oracle)", te["p_repay_true"].values)]:
        b = brier_score_loss(yte, q)
        print(f"   {name:28s} Brier {b:.4f}  ECE {expected_calibration_error(yte, q):.4f}  skill vs constant {(1 - b / bc) * 100:+.1f}%")
    print(f"   share of test scores in [0.7, 0.9]: {((p >= .7) & (p <= .9)).mean():.1%}")
    return cal, te, Xte


def check_split_informativeness(seeds=30):
    from sklearn.pipeline import make_pipeline as mp
    diffs = []
    for s in range(seeds):
        df = generate_synthetic_applicants(10000, regime="A", signal_strength="medium", seed=s)
        df = df[~df.censored].sort_values("application_date").reset_index(drop=True)
        n, k = len(df), int(len(df) * .7)
        def auc(a, b):
            m = mp(StandardScaler(), LogisticRegression(max_iter=1000)).fit(df.loc[a, MODEL_FEATURES].values, df.loc[a, "Y"].values)
            return roc_auc_score(df.loc[b, "Y"].values, m.predict_proba(df.loc[b, MODEL_FEATURES].values)[:, 1])
        perm = np.random.default_rng(s).permutation(n)
        diffs.append(auc(np.arange(k), np.arange(k, n)) - auc(perm[:k], perm[k:]))
    print(f"\n[F11] Does the chronological split differ from a random split? ({seeds} seeds)")
    print(f"   chronological minus random AUC: mean {np.mean(diffs):+.4f}, sd {np.std(diffs):.4f}  (generator is stationary)")


def check_explainer(cal, te, Xte):
    import xgboost as xgb
    fold0 = cal.calibrated_classifiers_[0].estimator
    f0 = fold0.predict_proba(Xte)[:, 1]; pc = cal.predict_proba(Xte)[:, 1]
    print("\n[F12] explain.py explains calibrated_classifiers_[0], one of five fold models")
    print(f"   corr with reported calibrated probability {np.corrcoef(f0, pc)[0, 1]:.2f}; mean |diff| {np.abs(f0 - pc).mean():.3f}; max {np.abs(f0 - pc).max():.3f}")
    booster = fold0.get_booster()
    contribs = lambda X: booster.predict(xgb.DMatrix(X, feature_names=MODEL_FEATURES), pred_contribs=True)[:, :-1]
    rng = np.random.default_rng(0); idx = rng.choice(len(Xte), 300, replace=False)
    top3 = np.argsort(-np.abs(contribs(Xte[idx])), axis=1)[:, :3]
    print(f"\n[F14] applicants with a noise feature in their top-3 SHAP: {np.isin(top3, NOISE).any(axis=1).mean():.1%} (chance with 9 features: {1 - 35 / 84:.1%})")
    from synthetic_generator import FEATURE_META
    lo = np.array([FEATURE_META[f]["min"] for f in MODEL_FEATURES]); hi = np.array([FEATURE_META[f]["max"] for f in MODEL_FEATURES])
    ex, ov = [], []
    for i in range(300):
        t0 = set(top3[i]); cl = np.clip(Xte[idx][i] + (rng.random((30, len(lo))) * 2 - 1) * 0.05 * (hi - lo), lo, hi)
        tc = np.argsort(-np.abs(contribs(cl)), axis=1)[:, :3]
        ex.append(np.mean([set(r) == t0 for r in tc])); ov.append(np.mean([len(set(r) & t0) / 3 for r in tc]))
    print(f"[F13] Top-3 stability: exact-set match (explain.py) {np.mean(ex):.2f} vs overlap fraction (locked definition) {np.mean(ov):.2f}")


def check_monotone(seeds=10):
    sign = {"recharge_interval_cv": -1, "transaction_frequency": 1, "transaction_amount_stability": -1,
            "inventory_turnover_sim": 1, "digital_engagement_score": 1, "loan_amount_requested": -1,
            "business_vintage_months": 1, "noise_feature_1": 0, "noise_feature_2": 0}
    mc = "(" + ",".join(str(sign[f]) for f in MODEL_FEATURES) + ")"
    print("\n[F2b] Monotone constraints (directions copied from the generator's coefficient signs; an assumption)")
    for name, params in [("default", dict(n_estimators=100, max_depth=4, learning_rate=0.1)),
                         ("default + monotone", dict(n_estimators=100, max_depth=4, learning_rate=0.1, monotone_constraints=mc)),
                         ("regularized", REG), ("regularized + monotone", dict(REG, monotone_constraints=mc))]:
        a, sh = [], []
        for s in range(seeds):
            tr, te = split(s); (Xtr, ytr), (Xte, yte) = xy(tr), xy(te)
            p = {k: v for k, v in params.items() if k != "random_state"}
            m = XGBClassifier(random_state=0, **p).fit(Xtr, ytr)
            a.append(roc_auc_score(yte, m.predict_proba(Xte)[:, 1])); fi = m.feature_importances_; sh.append(fi[NOISE].sum() / fi.sum())
        print(f"   {name:24s} AUC {np.mean(a):.3f}   noise importance share {np.mean(sh):.1%}")


def check_db():
    try:
        from sqlalchemy import create_engine
        from sqlalchemy.orm import Session
        from sqlalchemy.exc import IntegrityError
        from db.models import Base, Applicant, ScoreLog
    except ImportError as e:
        print("\n[F15] db checks skipped:", e); return
    eng = create_engine("sqlite://"); Base.metadata.create_all(eng)
    print("\n[F15] Database layer (src/db/models.py)")
    with Session(eng) as ss:
        a = Applicant(recharge_interval_cv=.5, transaction_frequency=20, transaction_amount_stability=.5, inventory_turnover_sim=5,
                      digital_engagement_score=.5, loan_amount_requested=50000, business_vintage_months=24, region_proxy="urban_proxy")
        ss.add(a); ss.flush()
        ss.add(ScoreLog(applicant_id=a.id, raw_score=.7, calibrated_score=.72, decision="MAYBE-LOL")); ss.commit()
        print("   arbitrary decision string accepted: True")
        try:
            ss.add(ScoreLog(applicant_id=a.id, raw_score=.6, calibrated_score=.65, decision="REFER")); ss.commit(); print("   re-scoring allowed")
        except IntegrityError as ex:
            ss.rollback(); print("   re-scoring an applicant fails:", str(ex.orig))
    cols = ScoreLog.__table__.c
    print("   thresholds stored:", any("threshold" in c.name for c in cols), "| model_version nullable:", cols.model_version.nullable)
    print("   recommended_limit present:", "recommended_limit" in cols, "| region_proxy on applicants:", "region_proxy" in Applicant.__table__.c)


if __name__ == "__main__":
    check_experiment_a()
    check_split_and_embargo()
    check_noise_and_thresholds()
    check_calibration_folds()
    cal, te, Xte = check_calibration_informativeness()
    check_split_informativeness()
    check_explainer(cal, te, Xte)
    check_monotone()
    check_db()
