import { useTranslation } from "react-i18next";
import type { ScoreResponse } from "../../api";
import { featureLabel } from "../../lib/dashboard";
import { WaterfallChart } from "../ui/WaterfallChart";
import { CardListen } from "./CardListen";

/**
 * "How your score was calculated": the TreeSHAP waterfall of this decision, from the model's
 * starting point through each input. The units are model points (log-odds), not percentages:
 * the likelihood is only ever given as the range above.
 */
export function ScoreWaterfall({ score }: { score: ScoreResponse }) {
  const { t } = useTranslation();
  const contributions = score.explanation?.contributions ?? [];
  if (!contributions.length) return null;
  return (
    <section className="cs-card cs-result__waterfall" aria-labelledby="result-waterfall">
      <div className="cs-tile__head">
        <h2 className="cs-tile__title" id="result-waterfall">
          {t("result.waterfallTitle")}
        </h2>
        <CardListen id="result-waterfall" text={`${t("result.waterfallTitle")}. ${t("result.waterfallLede")}`} />
      </div>
      <p className="cs-tile__note">{t("result.waterfallLede")}</p>
      <WaterfallChart
        contributions={contributions.map((c) => ({ label: featureLabel(c.feature, c.label), points: c.shap }))}
        start={score.explanation.base_value}
        caption={t("result.waterfallCaption")}
        startLabel={t("result.waterfallStart")}
        endLabel={t("result.waterfallEnd")}
        words={{
          raises: t("result.waterfallRaises"),
          lowers: t("result.waterfallLowers"),
          other: (count) => t("result.waterfallOther", { n: count }),
        }}
      />
    </section>
  );
}
