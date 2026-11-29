import { useTranslation } from "react-i18next";
import { ShieldCheck } from "lucide-react";
import type { ModelCard } from "../../api";
import { CardListen } from "./CardListen";
import { readAlong } from "../../lib/speech";
import { featureLabel } from "../../lib/dashboard";

export function deriveFairnessReceipt(card: ModelCard | null | undefined) {
  const modelSet = new Set(card?.model?.features ?? []);
  const contextOnly = (card?.features ?? [])
    .filter((f) => !modelSet.has(f.feature))
    .map((f) => ({
      feature: f.feature,
      label: featureLabel(f.feature, f.label),
    }));
  const fallbackContext =
    contextOnly.length > 0 ? contextOnly : [{ feature: "age", label: featureLabel("age", "Applicant age") }];
  const excluded = card?.fairness_receipt?.excluded_attributes ?? [
    "gender",
    "religion",
    "caste",
    "location of residence",
  ];
  return {
    contextOnly: fallbackContext,
    excluded,
    auditRule: card?.fairness_receipt?.audit_flag_rule ?? null,
  };
}

export interface FairnessReceiptProps {
  card?: ModelCard | null;
  compact?: boolean;
  id?: string;
}

/**
 * Fairness receipt: "What we did not use" (derived from model card's feature list:
 * context-only age; no gender, religion, caste, location of residence), plus the
 * offline audit flag rule in one sentence. Shown on /result and the Passport.
 */
export function FairnessReceipt({ card, compact = false, id = "result-fairness" }: FairnessReceiptProps) {
  const { t } = useTranslation();
  const { contextOnly, excluded, auditRule } = deriveFairnessReceipt(card);
  const contextText = contextOnly.map((item) => item.label).join(", ");
  const didNotUseSummary = t("fairnessReceipt.didNotUseSummary", { context: contextText });
  const ruleSentence = t("fairnessReceipt.auditRuleSentence", {
    defaultValue: auditRule ?? t("fairnessReceipt.auditRuleFallback"),
  });
  const readText = readAlong([`${t("fairnessReceipt.title")}.`, didNotUseSummary, ruleSentence]);

  if (compact) {
    return (
      <section className="cs-passport__section cs-fairness-receipt cs-fairness-receipt--compact" aria-labelledby={`${id}-title`}>
        <h2 className="cs-passport__section-title" id={`${id}-title`}>
          {t("fairnessReceipt.title")}
        </h2>
        <p className="cs-fairness-receipt__line">
          <strong>{t("fairnessReceipt.notUsedHeading")}:</strong> {didNotUseSummary}
        </p>
        <p className="cs-fairness-receipt__rule">{ruleSentence}</p>
      </section>
    );
  }

  return (
    <section
      className="cs-card cs-fairness-receipt"
      id={id}
      data-source-target="fairness"
      aria-labelledby={`${id}-title`}
    >
      <div className="cs-tile__head">
        <h2 className="cs-tile__title" id={`${id}-title`}>
          <ShieldCheck aria-hidden="true" focusable="false" size={18} className="cs-inline-icon" />{" "}
          {t("fairnessReceipt.title")}
        </h2>
        <CardListen id={id} text={readText} />
      </div>
      <div className="cs-fairness-receipt__grid">
        <div>
          <h3 className="cs-subhead">{t("fairnessReceipt.notUsedHeading")}</h3>
          <p className="cs-tile__note">{didNotUseSummary}</p>
          <ul className="cs-fairness-receipt__pills">
            {contextOnly.map((item) => (
              <li key={item.feature} className="cs-pill">
                {t("fairnessReceipt.contextOnlyItem", { label: item.label })}
              </li>
            ))}
            {excluded.map((attr) => (
              <li key={attr} className="cs-pill">
                {t("fairnessReceipt.neverUsedItem", {
                  item: t(`fairnessReceipt.excluded.${attr}`, { defaultValue: attr }),
                })}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="cs-subhead">{t("fairnessReceipt.auditRuleHeading")}</h3>
          <p className="cs-tile__note">{ruleSentence}</p>
        </div>
      </div>
    </section>
  );
}
