# CreditSetu: Related Work and Positioning

What is already known, what CreditSetu adds, and the claims we must **not** make. Use this for the paper's related-work and contribution sections, and for the viva question "isn't this already done?".

> **Correction to earlier project documents.** The Phase 1 proposal, deep-dive and mentor explainer say that a proxy-fairness audit of recourse was not found in the reviewed work. That holds for the *products and Indian systems* reviewed, but **not** for the research literature: fairness of recourse across groups has been studied since 2019 (Section 5 below). The contribution statement in Section 8 replaces the earlier wording.

Before citing in the paper, verify volume, issue and page numbers against the publisher's page. Entries were checked for authors, title, venue and year.

---

## 1. Alternative data for thin-file credit

| Work | What it shows | Relation to CreditSetu |
|---|---|---|
| Björkegren & Grissen (2020), *World Bank Economic Review* | Mobile-phone usage predicts repayment in a developing economy | Justifies the **feature family** (recharge/digital behaviour), not our specific synthetic features |
| Berg, Burg, Gombović & Puri (2020), "On the Rise of FinTechs: Credit Scoring Using Digital Footprints", *Review of Financial Studies* | Simple digital-footprint variables predict default about as well as a bureau score | Same: supports alternative data as a plausible signal |
| Óskarsdóttir et al. (2019), "The value of big data for credit scoring", *Applied Soft Computing* | Mobile-phone and network data improve scoring and inclusion | Same |
| Ng et al. (2025), AI-BAAM, arXiv:2510.16066 | Bank-statement features for Malaysian MSMEs; no calibration/recourse/fairness | Closest applied MSME work; shows the gap we fill |

## 2. Model family for tabular credit data

| Work | Finding |
|---|---|
| Lessmann, Baesens, Seow & Thomas (2015), *European Journal of Operational Research* | Large benchmark: ensembles/boosting are strong on credit data |
| Gunnarsson et al. (2021), "Deep learning for credit scoring: Do or don't?", *EJOR* | XGBoost best overall; deep nets don't outperform on tabular credit features |
| Grinsztajn, Oyallon & Varoquaux (2022), *NeurIPS Datasets & Benchmarks* | Trees remain state-of-the-art on medium-sized tabular data |

**CreditSetu's evidence:** on its near-linear synthetic world, logistic regression is at the ceiling (Experiment A). On real data (Taiwan, German) the re-tuned XGBoost beats logistic regression (Strand R), consistent with this literature. Model choice is **not** a contribution.

## 3. Calibration

| Work | Relevance |
|---|---|
| Platt (1999); Zadrozny & Elkan (2002, KDD); Niculescu-Mizil & Caruana (2005, ICML) | Platt and isotonic calibration; boosted trees often need it |
| Oron & Flournoy (2017), *Statistics in Biopharmaceutical Research* | Centered isotonic regression (strictly monotone); used by CreditSetu |
| Van Calster et al. (2019), "Calibration: the Achilles heel of predictive analytics", *BMC Medicine* | Calibration slope and calibration-in-the-large as the reporting standard; ECE alone is insufficient |
| Garcin & Stéphan (2021), arXiv:2107.07206 | Calibration in credit scoring; random split only |

**CreditSetu's evidence:** time-aware, embargoed cross-fitting beats the random-fold ensemble; calibration does not change ranking; under drift, calibration decays. Gains are small where the base model is already calibrated (Taiwan). None of this is a methodological novelty; it is careful application.

## 4. Leakage and temporal validation

| Work | Relevance |
|---|---|
| Kaufman, Rosset, Perlich & Stitelman (2012), "Leakage in data mining", *ACM TKDD* | Taxonomy of leakage |
| López de Prado (2018), *Advances in Financial Machine Learning*, Wiley | **Purging and embargo** for time-ordered labels; CreditSetu's 180-day label embargo is this idea applied to credit outcome windows |

## 5. Recourse, and fairness of recourse (the closest prior work)

| Work | What it established |
|---|---|
| Wachter, Mittelstadt & Russell (2017), *Harvard JOLT* | Counterfactual explanations |
| Ustun, Spangher & Liu (2019), "Actionable Recourse in Linear Classification", *ACM FAT\** | Recourse as constrained optimisation over actionable features; **also measured recourse cost differences between groups** on credit data |
| Gupta, Nokhiz, Roy & Venkatasubramanian (2019), "Equalizing Recourse across Groups", arXiv:1909.03166 | Defines group-level recourse disparity and trains classifiers to equalise it |
| Sharma, Henderson & Ghosh (2020), "CERTIFAI", *AAAI/ACM AIES* | "Burden": average counterfactual distance per group as a fairness measure |
| von Kügelgen et al. (2022), "On the Fairness of Causal Algorithmic Recourse", *AAAI* | Group- and individual-level recourse fairness under a causal model |
| Mothilal, Sharma & Tan (2020), DiCE, *ACM FAT\** | Diverse counterfactuals |
| Karimi, Barthe, Schölkopf & Valera (2022), *ACM Computing Surveys* | Survey; feature-space vs causal recourse |

**Therefore CreditSetu must not claim to have introduced "recourse disparity across groups".** What it adds is narrower (Section 8).

## 6. Fairness metrics, calibration within groups, and measurement bias

| Work | Relevance |
|---|---|
| Hardt, Price & Srebro (2016), *NeurIPS* | Equal opportunity; **post-processing with group-specific thresholds**, which is CreditSetu's mitigation M2 |
| Kleinberg, Mullainathan & Raghavan (2017), *ITCS*; Chouldechova (2017), *Big Data* | Calibration within groups and error-rate balance cannot generally hold together when base rates differ: the theory behind the M1/M2 trade-off we observe |
| Pleiss, Raghavan, Wu, Kleinberg & Weinberger (2017), "On Fairness and Calibration", *NeurIPS* | Calibration-preserving relaxations; limits of combining calibration with equalised odds |
| Hébert-Johnson, Kim, Reingold & Rothblum (2018), "Multicalibration", *ICML* | Calibration across (sub)groups; background for M1 |
| Jacobs & Wallach (2021), "Measurement and Fairness", *ACM FAccT*; Suresh & Guttag (2021), *EAAMO* | **Measurement bias** as a source of harm; our scenario 4 is a controlled instance of it |
| Barocas & Selbst (2016), *California Law Review* | Proxy discrimination |
| Kozodoi, Jacob & Lessmann (2022), *EJOR* | Fairness criteria and processors in credit scoring, evaluated on real data including German and Taiwan |
| Fuster, Goldsmith-Pinkham, Ramadorai & Walther (2022), "Predictably Unequal?", *Journal of Finance* | ML credit models can widen outcome gaps between groups |

## 7. Testing the auditor itself

Synthetic data with known ground truth is a standard way to validate fairness and causal methods (e.g. FairTest, Tramèr et al., 2017, *IEEE EuroS&P*, uses controlled bias). CreditSetu's oracle test applies this idea to its own audit: four worlds whose correct verdict is fixed in advance, a frozen flag rule, fresh seeds, and a power curve.

---

## 8. Contribution statement (replaces the earlier wording)

CreditSetu is an **integration and evaluation** contribution for a specific, under-served setting: thin-file micro and informal businesses in India. Its claims, each backed by an automatically checked entry in `src/claims.py`:

1. **One pipeline, evaluated jointly.** Leakage-controlled (embargoed) scoring, time-aware calibration, exact explanations of the same model that decides, constrained recourse, and an offline audit, with every result reported with confidence intervals and every published statement machine-checked. *(Engineering and methodological rigour, not a new algorithm.)*
2. **Recourse burden under measurement bias.** In a controlled world where the protected group is **equally creditworthy** but its activity is under-recorded (scenario 4), that group still receives less recourse. This links the measurement-bias literature (Jacobs & Wallach) to recourse fairness (Gupta et al.; Sharma et al.; von Kügelgen et al.). It is a mechanism shown in synthetic data, **not** an empirical finding about Indian borrowers.
3. **An audit that is itself validated.** The audit separates outcome-consistent disparity from measurement bias using a group calibration gap (building on calibration within groups: Kleinberg et al.; Pleiss et al.). It is tested against a known-answer oracle with a power analysis that states where it fails.
4. **Mitigation trade-offs made concrete, including for recourse.** Group-aware recalibration repairs measurement bias but **widens** gaps that reflect real outcome differences. Equal-opportunity thresholds close approval gaps but raise the default rate among approved protected-group applicants. This is consistent with the impossibility results (Kleinberg et al.; Chouldechova), shown end to end and replicated on a real dataset (Taiwan, age groups).
5. **Real-data portability.** The same code runs on two public credit datasets. There, boosting beats logistic regression and calibration, explanation fidelity and recourse validity hold.

## 9. Claims we must not make

- That alternative data predicts repayment for Indian micro-businesses (synthetic data only; real datasets are not Indian or MSME).
- That we introduced recourse fairness, group calibration, or threshold post-processing.
- That any mitigation should be deployed. Both use the protected attribute at decision time, which raises disparate-treatment concerns; Indian lending regulation (e.g. RBI Fair Practices Code) would need legal review.
- That the audit detects small measurement biases (power curve: it does not at medium signal).
- That the system generalises across populations (cross-regime test: calibration and policy do not transfer).
