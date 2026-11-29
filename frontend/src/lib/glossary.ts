/** Plain-English glossary for finance/ML terms used across the dashboard. */
export const GLOSSARY: Record<string, string> = {
  estimate: "The model's calibrated guess that a loan would be repaid on time.",
  probability: "Chance of an event, from 0% to 100%. Here: chance of on-time repayment.",
  calibration: "When the model says 70%, about 7 in 10 similar cases actually turn out that way.",
  threshold: "The cut-off score that decides approve, refer, or decline.",
  band: "A range on the probability scale, e.g. likely / borderline / unlikely.",
  recourse: "Realistic changes that could improve the estimate — advice, not a promise.",
  explanation: "Which inputs pushed the score up or down, in plain words.",
  shap: "A method that fairly splits the score's credit among input features.",
  stability: "How much the top reasons stay the same when inputs wobble a little.",
  auc: "How well the model ranks good borrowers above bad ones (0.5 = coin flip, 1.0 = perfect).",
  brier: "Average squared error of predicted probabilities — lower is better.",
  "demographic-parity": "Whether approval rates are similar across demographic groups.",
  "equalized-odds": "Whether error rates are similar across demographic groups.",
  "recourse-coverage": "Share of declined applicants who have a feasible way to improve.",
  mitigation: "A deliberate change to the model or thresholds to reduce a measured gap.",
  "log-odds": "The model's internal score before calibration; only signs and ranking carry over.",
  "synthetic-data": "Made-up data built to mimic real patterns — not real borrowers.",
};

export function glossaryFor(term: string): string | undefined {
  return GLOSSARY[term.toLowerCase()];
}
