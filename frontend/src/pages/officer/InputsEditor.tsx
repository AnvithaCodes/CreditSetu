import { useState } from "react";
import { api, FEATURE_KEYS, type ApplicantDetail, type FeatureKey, type Features } from "../../api";
import { Button } from "../../components/ui";

/** The model's covered range for each input (src/synthetic_generator.FEATURE_META). */
const RANGE: Record<FeatureKey, [number, number, number]> = {
  recharge_interval_cv: [0.05, 1.2, 0.01],
  transaction_frequency: [2, 60, 0.1],
  transaction_amount_stability: [0.05, 1.5, 0.01],
  inventory_turnover_sim: [1, 12, 0.1],
  digital_engagement_score: [0, 1, 0.01],
  loan_amount_requested: [5000, 150000, 500],
  business_vintage_months: [1, 240, 1],
};
const LABEL: Record<FeatureKey, string> = {
  recharge_interval_cv: "Recharge regularity (CV)",
  transaction_frequency: "Digital transactions per month",
  transaction_amount_stability: "Transaction amount variability (CV)",
  inventory_turnover_sim: "Inventory turns per year",
  digital_engagement_score: "Digital engagement (0–1)",
  loan_amount_requested: "Loan amount requested (₹)",
  business_vintage_months: "Business age (months)",
};

/**
 * Officers only: correct what the model reads for this case (a mistyped amount, a verified
 * turnover) and score it again here. The earlier decision stays in the log; the change and
 * its reason are written to the ledger.
 */
export function InputsEditor({ detail, onScored }: { detail: ApplicantDetail; onScored: (message: string) => void }) {
  const start = () => Object.fromEntries(FEATURE_KEYS.map((k) => [k, String(detail.features[k] ?? "")])) as Record<FeatureKey, string>;
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(start);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const invalid = FEATURE_KEYS.filter((k) => {
    const v = Number(values[k]);
    return values[k] === "" || !Number.isFinite(v) || v < RANGE[k][0] || v > RANGE[k][1];
  });
  const changed = FEATURE_KEYS.some((k) => Number(values[k]) !== detail.features[k]);

  async function save() {
    setBusy(true);
    setError("");
    try {
      const features = Object.fromEntries(FEATURE_KEYS.map((k) => [k, Number(values[k])])) as Features;
      const result = await api.editInputs(detail.applicant_id, features, reason.trim());
      setOpen(false);
      setReason("");
      onScored(`Inputs corrected and re-scored: ${result.decision}. The earlier decision is kept.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not re-score with these inputs.");
    } finally {
      setBusy(false);
    }
  }

  if (!open)
    return (
      <Button variant="secondary" size="sm" onClick={() => { setValues(start()); setOpen(true); }}>
        Edit inputs
      </Button>
    );
  return (
    <section className="cs-card" aria-label="Edit model inputs" style={{ padding: 12, margin: "8px 0", width: "100%" }}>
      <h3 className="cs-tile__title">Edit model inputs (officer only)</h3>
      <p className="cs-caption">
        Correct a value the model reads and score the case again. The applicant cannot edit these; the earlier decision
        and this change stay in the audit trail.
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8 }}>
        {FEATURE_KEYS.map((k) => (
          <label key={k} className="cs-caption" style={{ display: "grid", gap: 2 }}>
            {LABEL[k]} <span>({RANGE[k][0]}–{RANGE[k][1]})</span>
            <input
              className="cs-input"
              type="number"
              name={k}
              min={RANGE[k][0]}
              max={RANGE[k][1]}
              step={RANGE[k][2]}
              value={values[k]}
              aria-invalid={invalid.includes(k)}
              onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))}
            />
          </label>
        ))}
      </div>
      <label className="cs-caption" style={{ display: "grid", gap: 2, marginTop: 8 }}>
        Reason for the change (recorded)
        <input className="cs-input" name="inputs_reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      {invalid.length ? <p className="cs-caption" role="alert">Outside the model&apos;s range: {invalid.map((k) => LABEL[k]).join(", ")}.</p> : null}
      {error ? <p className="cs-caption" role="alert">{error}</p> : null}
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <Button size="sm" onClick={() => void save()} disabled={busy || !changed || invalid.length > 0 || reason.trim().length < 3}>
          {busy ? "Scoring…" : "Save and re-score"}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </Button>
      </div>
    </section>
  );
}
