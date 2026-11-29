import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { ArrowRight, RotateCcw } from "lucide-react";
import { api, formatFeature, pct, type Features, type WhatIfResponse } from "../../api";
import type { CopilotCard } from "../../lib/assistant";
import { BandGauge, Button, FactorChip, Pill } from "../ui";
import {
  buildLadder,
  factorPictogram,
  featureEnds,
  featureLabel,
  reasonText,
  whatIfSentence,
} from "../../lib/dashboard";

function InlineWhatIfCard({
  payload,
}: {
  payload: Extract<CopilotCard, { type: "whatif" }>["payload"];
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Partial<Features>>(payload.features);
  const [live, setLive] = useState<WhatIfResponse | null>(null);
  const [busy, setBusy] = useState(false);

  const sliderKeys = ["transaction_frequency", "loan_amount_requested", "recharge_interval_cv", "inventory_turnover_sim"] as const;
  const sliders = sliderKeys
    .map((k) => payload.catalog.find((f) => f.feature === k))
    .filter((f): f is NonNullable<typeof f> => !!f)
    .slice(0, 2);

  useEffect(() => {
    setDraft(payload.features);
    setLive(null);
  }, [payload.features]);

  useEffect(() => {
    const changed = Object.entries(draft).some(
      ([k, v]) => v !== undefined && v !== payload.baseline[k as keyof Features],
    );
    if (!changed) {
      setLive(null);
      return;
    }
    setBusy(true);
    const timer = window.setTimeout(() => {
      api
        .whatIf({ ...payload.baseline, ...(draft as Features) })
        .then((res) => {
          setLive(res);
          setBusy(false);
        })
        .catch(() => setBusy(false));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [draft, payload.baseline]);

  const currentProb = live?.probability ?? payload.probability;
  const delta = currentProb - payload.baseline_probability;

  return (
    <div className="cs-chatcard cs-chatcard--whatif">
      <div className="cs-chatcard__head">
        <strong>{t("home.whatif")}</strong>
        <Pill>{t("home.notSaved")}</Pill>
      </div>
      <div className="cs-chatcard__sliders">
        {sliders.map((info) => {
          const key = info.feature as keyof Features;
          const val = Number(draft[key] ?? payload.baseline[key] ?? info.min);
          const ends = featureEnds(info.feature);
          const id = `copilot-whatif-${info.feature}`;
          return (
            <div className="cs-slider" key={info.feature}>
              <div className="cs-slider__top">
                <label className="cs-slider__label" htmlFor={id}>
                  {featureLabel(info.feature, info.label)}
                </label>
                <output className="cs-slider__value" htmlFor={id}>
                  {formatFeature(info.feature, val)}
                </output>
              </div>
              <input
                id={id}
                type="range"
                min={info.min}
                max={info.max}
                step={(info.max - info.min) / 100}
                value={val}
                onChange={(e) => setDraft((d) => ({ ...d, [key]: Number(e.target.value) }))}
              />
              <div className="cs-slider__ends" aria-hidden="true">
                <span>{ends.left}</span>
                <span>{ends.right}</span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="cs-chatcard__whatif-foot">
        <span className="cs-tile__note" role="status">
          {busy ? t("home.whatifLoading") : whatIfSentence(delta)}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setDraft(payload.baseline)}
        >
          <RotateCcw aria-hidden="true" focusable="false" size={14} />
          {t("improve.reset")}
        </Button>
      </div>
    </div>
  );
}

/** Renders structured Copilot cards using CreditSetu's real UI components. */
export function CopilotStructuredCard({ card }: { card: CopilotCard }) {
  const { t } = useTranslation();

  if (card.type === "gauge") {
    const p = card.payload;
    return (
      <div className="cs-chatcard cs-chatcard--gauge">
        <BandGauge
          value={p.estimate}
          low={p.low}
          high={p.high}
          thresholds={p.thresholds}
          size="sm"
          sampleSize={p.n}
          label={t("home.gaugeLabel")}
          intro={false}
        />
      </div>
    );
  }

  if (card.type === "factors") {
    return (
      <div className="cs-chatcard cs-chatcard--factors">
        {card.payload.contributions.map((c) => (
          <FactorChip
            key={c.feature}
            pictogram={factorPictogram(c.feature)}
            direction={c.effect === "raises" ? "helps" : "holds-back"}
          >
            {reasonText(c)}
          </FactorChip>
        ))}
      </div>
    );
  }

  if (card.type === "steps") {
    const ladder = buildLadder(card.payload.changes, card.payload.features);
    if (!ladder.length) return null;
    return (
      <div className="cs-chatcard cs-chatcard--steps">
        <ol className="cs-ladder">
          {ladder.map((step) => {
            const pctVal = Math.round(step.progress * 100);
            return (
              <li className="cs-ladder__step" key={step.key}>
                <div className="cs-ladder__head">
                  <span className="cs-ladder__title">{step.title}</span>
                  <span className="cs-ladder__count">{t("home.ofTheWay", { pct: pctVal })}</span>
                </div>
                <div className="cs-ladder__track" aria-hidden="true">
                  <span className="cs-ladder__fill" style={{ transform: `scaleX(${pctVal / 100})` }} />
                </div>
                <p className="cs-ladder__sentence">{step.sentence}</p>
              </li>
            );
          })}
        </ol>
      </div>
    );
  }

  if (card.type === "whatif") {
    return <InlineWhatIfCard payload={card.payload} />;
  }

  if (card.type === "passport") {
    const pass = card.payload;
    return (
      <div className="cs-chatcard cs-chatcard--passport">
        <div className="cs-chatcard__head">
          <strong>{t("home.passport")}</strong>
          <Pill>{pass.band?.label ?? "—"}</Pill>
        </div>
        <p className="cs-caption">
          {pass.probability_range
            ? `${pct(pass.probability_range.low)} – ${pct(pass.probability_range.high)} · ${pass.model_version}`
            : pass.model_version}
        </p>
        <p className="cs-mono cs-chatcard__code">{pass.verification_code.slice(0, 24)}…</p>
        <div className="cs-chatcard__links">
          <Link className="cs-link" to="/passport">
            {t("home.passport")} <ArrowRight aria-hidden="true" focusable="false" size={14} />
          </Link>
          <Link className="cs-link" to={`/verify/${pass.verification_code}`}>
            {t("verifyPage.openPublic")} <ArrowRight aria-hidden="true" focusable="false" size={14} />
          </Link>
        </div>
      </div>
    );
  }

  return null;
}
