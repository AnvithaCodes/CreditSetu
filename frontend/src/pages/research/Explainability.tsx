import { featureLabel } from "../../lib/dashboard";
import { Means, NotShow, Section } from "./shared";

interface Importance {
  mean: number;
  sd: number;
}

interface ExplainResults {
  stability?: Array<{ k: number; noise_level: number; mean: number; lo: number; hi: number }>;
  negative_controls?: Record<string, { permutation_importance?: Record<string, Importance> }>;
}

/** The run's own names for the two noise columns added only to test the explanations. */
const isControl = (feature: string) => /noise|control/i.test(feature);

/**
 * Explainability of the served model, from experiment E of the stored run: how much each input
 * matters (permutation importance, with the two pure-noise controls beside them) and how stable
 * the top reasons stay when inputs wobble. Every number is read from the results.
 */
export function ExplainabilitySection({ results }: { results: unknown }) {
  const e = (results as { E?: ExplainResults } | null)?.E;
  const served = e?.negative_controls?.["served config"]?.permutation_importance;
  if (!served) return null;
  const rows = Object.entries(served).sort((a, b) => b[1].mean - a[1].mean);
  const top = Math.max(...rows.map(([, v]) => v.mean)) || 1;
  const stability = (e?.stability ?? []).filter((s) => s.k === 3);

  return (
    <Section title="What drives the model" sub="Explainability · experiment E">
      <ul className="cs-importance">
        {rows.map(([feature, v]) => (
          <li key={feature} data-control={isControl(feature) || undefined}>
            <span className="cs-importance__name">
              {featureLabel(feature, feature.replace(/_/g, " "))}
              {isControl(feature) ? " (control)" : ""}
            </span>
            <span className="cs-importance__track" aria-hidden="true">
              <span style={{ width: `${Math.max(0, v.mean / top) * 100}%` }} />
            </span>
            <span className="cs-importance__value cs-mono">
              {v.mean.toFixed(3)} ± {v.sd.toFixed(3)}
            </span>
          </li>
        ))}
      </ul>
      {stability.length ? (
        <p className="cs-caption">
          Top-3 reasons that stay the same when inputs are perturbed:{" "}
          {stability
            .map((s) => `${s.mean.toFixed(2)} at ±${Math.round(s.noise_level * 100)}% [${s.lo.toFixed(2)}, ${s.hi.toFixed(2)}]`)
            .join("; ")}
          .
        </p>
      ) : null}
      <Means>Permutation importance: how much ranking quality is lost when one input is shuffled. Longer bar, more the model relies on it.</Means>
      <NotShow>That any input causes repayment. It describes this model on synthetic data.</NotShow>
    </Section>
  );
}
