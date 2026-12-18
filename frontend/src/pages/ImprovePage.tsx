import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import { api, formatFeature, type Constellation, type Features, type WhatIfResponse } from "../api";
import { ApplicantPageFrame } from "../components/applicant/ApplicantPageFrame";
import { CardListen } from "../components/applicant/CardListen";
import { ConstellationMap } from "../components/applicant/ConstellationMap";
import { GapBridge, gapPoints } from "../components/applicant/GapBridge";
import { Button, Pill } from "../components/ui";
import { buildLadder, featureEnds, featureLabel, LADDER_EMPTY, whatIfSentence } from "../lib/dashboard";
import { readAlong } from "../lib/speech";
import { estimateRange } from "../lib/stats";
import { LoanSwitcher } from "../components/applicant/LoanSwitcher";
import { useMyApplication } from "../lib/useMyApplication";
import { Stagger } from "../motion";

const WHATIF_DEBOUNCE_MS = 400;
const SLIDERS = ["transaction_frequency", "recharge_interval_cv", "transaction_amount_stability", "inventory_turnover_sim"] as const;

/**
 * /improve: how far the estimate is from the approval line (the "gap" bridge, with the
 * too-close-to-call zone shaded), the goal ladder (at most three steps, small changes
 * flagged), and what-if sliders that move both the would-be range and the applicant's dot on
 * the similarity map, live (debounced /whatif). Suggestions, never promises: every step
 * "would improve your estimate".
 */
export function ImprovePage() {
  const { t } = useTranslation();
  const { data, score, phase, error, reload, session } = useMyApplication();
  const [map, setMap] = useState<Constellation | null>(null);
  const [base, setBase] = useState<WhatIfResponse | null>(null);
  const [draft, setDraft] = useState<Partial<Features>>({});
  const [result, setResult] = useState<{ status: "idle" | "loading" | "ready" | "error"; value: WhatIfResponse | null }>({
    status: "idle",
    value: null,
  });
  const [nonce, setNonce] = useState(0);

  // Each ladder option's own effect: a what-if with only that one change (POST /api/whatif).
  const [estimates, setEstimates] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!data || !score || score.recourse.status !== "found") return;
    let alive = true;
    for (const change of score.recourse.changes.slice(0, 3)) {
      api.whatIf({ ...data.detail.features, [change.feature]: change.suggested } as Features).then(
        (r) => alive && setEstimates((e) => ({ ...e, [change.feature]: r.probability - score.probability })),
        () => undefined,
      );
    }
    return () => {
      alive = false;
    };
  }, [data, score]);

  // The similarity map, and where the applicant sits on it today (a what-if of no change).
  useEffect(() => {
    if (!data) return;
    let alive = true;
    api.constellation().then((c) => alive && setMap(c), () => undefined);
    api.whatIf(data.detail.features).then((r) => alive && setBase(r), () => undefined);
    return () => {
      alive = false;
    };
  }, [data]);

  const changed = useMemo(
    () => (data ? Object.entries(draft).some(([k, v]) => v !== undefined && v !== data.detail.features[k as keyof Features]) : false),
    [draft, data],
  );

  useEffect(() => {
    if (!data) return;
    if (!changed) {
      setResult({ status: "idle", value: null });
      return;
    }
    setResult((r) => ({ ...r, status: "loading" }));
    const timer = window.setTimeout(() => {
      api.whatIf({ ...data.detail.features, ...(draft as Features) }).then(
        (value) => setResult({ status: "ready", value }),
        () => setResult({ status: "error", value: null }),
      );
    }, WHATIF_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [draft, data, changed, nonce]);

  const card = data?.card;
  const range = card && score ? estimateRange(card.reliability.bins, score.probability) : null;
  const whatIfRange = card && result.value ? estimateRange(card.reliability.bins, result.value.probability) : null;
  const ladder = score?.recourse.status === "found" && card ? buildLadder(score.recourse.changes, card.features) : [];
  const emptyLadder =
    score?.recourse.status === "not_applicable" ? LADDER_EMPTY["not-applicable"] : score?.recourse.status === "infeasible" ? LADDER_EMPTY.infeasible : LADDER_EMPTY.none;
  const delta = result.value && score ? result.value.probability - score.probability : 0;
  const whatIfCopy =
    result.status === "loading" ? t("home.whatifLoading") : result.status === "ready" ? whatIfSentence(delta) : result.status === "error" ? t("home.whatifError") : t("home.whatifIdle");
  const sliders = card ? SLIDERS.map((key) => card.features.find((f) => f.feature === key)).filter((f): f is NonNullable<typeof f> => !!f) : [];
  const shown = result.value ?? base;

  const gapState = range && score ? (range.low >= score.thresholds.approve ? "past" : gapPoints(range, score.thresholds) === 0 ? "touching" : "gap") : "gap";
  const gapText = range && score ? readAlong([`${t("improve.gapTitle")}.`, `${t(`improve.gap.${gapState}`, { points: gapPoints(range, score.thresholds) })}.`, t("improve.gapNote")]) : "";
  const ladderText = readAlong([`${t("improve.ladderTitle")}.`, ...(ladder.length ? ladder.map((s) => s.sentence) : [emptyLadder]), t("home.goalsNote")]);
  const whatIfText = readAlong([`${t("home.whatif")}.`, whatIfCopy]);
  const peopleText = readAlong([`${t("people.title")}.`, t("people.lede"), t("people.note")]);

  return (
    <ApplicantPageFrame art="improve" title={t("improve.title")} lede={t("improve.lede")} phase={phase} error={error} onRetry={reload} name={session?.name}>
      <LoanSwitcher />
      {score && card && range ? (
        <Stagger className="cs-applicant-page__grid cs-improve" count={4}>
          <Stagger.Item as="section" className="cs-card cs-improve__gap" aria-labelledby="improve-gap">
            <div className="cs-tile__head">
              <h2 className="cs-tile__title" id="improve-gap">
                {t("improve.gapTitle")}
              </h2>
              <CardListen id="improve-gap" text={gapText} />
            </div>
            <GapBridge
              range={range}
              thresholds={score.thresholds}
              whatIf={whatIfRange}
              whatIfProb={result.value?.probability ?? null}
              steps={ladder}
            />
            {whatIfRange ? <p className="cs-tile__note">{t("improve.whatifCompare")}</p> : null}
          </Stagger.Item>

          <Stagger.Item as="section" className="cs-card cs-improve__ladder" aria-labelledby="improve-ladder">
            <div className="cs-tile__head">
              <h2 className="cs-tile__title" id="improve-ladder">
                {t("improve.ladderTitle")}
              </h2>
              <CardListen id="improve-ladder" text={ladderText} />
            </div>
            {ladder.length ? (
              <ol className="cs-ladder">
                {ladder.map((step) => {
                  const pct = Math.round(step.progress * 100);
                  return (
                    <li className="cs-ladder__step" key={step.key}>
                      <div className="cs-ladder__head">
                        <span className="cs-ladder__title">{step.title}</span>
                        <span className="cs-ladder__count">{t("home.ofTheWay", { pct })}</span>
                      </div>
                      <div
                        className="cs-ladder__track"
                        role="progressbar"
                        aria-label={`${step.title}: ${t("home.ofTheWay", { pct })}`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={pct}
                      >
                        <span className="cs-ladder__fill" style={{ transform: `scaleX(${pct / 100})` }} />
                      </div>
                      <p className="cs-ladder__sentence">
                        {step.small ? <span className="cs-ladder__flag">{t("home.smallFlag")}</span> : null}
                        {step.sentence}
                      </p>
                      {estimates[step.key] !== undefined ? (
                        <p className="cs-ladder__estimate">
                          <span>{t("improve.onItsOwn")}</span> {whatIfSentence(estimates[step.key])}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="cs-tile__note">{emptyLadder}</p>
            )}
            <p className="cs-tile__note">{t("home.goalsNote")}</p>
          </Stagger.Item>

          <Stagger.Item as="section" className="cs-card cs-improve__whatif" aria-labelledby="improve-whatif">
            <div className="cs-tile__head">
              <h2 className="cs-tile__title" id="improve-whatif">
                {t("home.whatif")}
              </h2>
              <Pill>{t("home.notSaved")}</Pill>
              <CardListen id="improve-whatif" text={whatIfText} />
            </div>
            <div className="cs-sliders">
              {sliders.map((info) => {
                const key = info.feature as keyof Features;
                const value = draft[key] ?? data!.detail.features[key] ?? info.min;
                const ends = featureEnds(info.feature);
                const id = `improve-${info.feature}`;
                return (
                  <div className="cs-slider" key={info.feature}>
                    <div className="cs-slider__top">
                      <label className="cs-slider__label" htmlFor={id}>
                        {featureLabel(info.feature, info.label)}
                      </label>
                      <output className="cs-slider__value" htmlFor={id}>
                        {formatFeature(info.feature, Number(value))}
                      </output>
                    </div>
                    <input
                      id={id}
                      type="range"
                      min={info.min}
                      max={info.max}
                      step={(info.max - info.min) / 100}
                      value={Number(value)}
                      onChange={(event) => setDraft((d) => ({ ...d, [key]: Number(event.target.value) }))}
                    />
                    <div className="cs-slider__ends" aria-hidden="true">
                      <span>{ends.left}</span>
                      <span>{ends.right}</span>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="cs-whatif__status">
              <p className="cs-tile__note" role="status">
                {whatIfCopy}
              </p>
              {changed ? (
                <Button variant="secondary" size="sm" onClick={() => setDraft({})}>
                  <RotateCcw aria-hidden="true" focusable="false" size={16} />
                  {t("improve.reset")}
                </Button>
              ) : null}
              {result.status === "error" ? (
                <Button variant="secondary" size="sm" onClick={() => setNonce((n) => n + 1)}>
                  {t("home.tryAgain")}
                </Button>
              ) : null}
            </div>
          </Stagger.Item>

          <Stagger.Item as="section" className="cs-card cs-improve__people" aria-labelledby="improve-people">
            <div className="cs-tile__head">
              <h2 className="cs-tile__title" id="improve-people">
                {t("people.title")}
              </h2>
              <CardListen id="improve-people" text={peopleText} />
            </div>
            <p className="cs-tile__note">{t("people.ledeImprove")}</p>
            {map && shown ? (
              <ConstellationMap
                points={map.points}
                position={shown.position ?? null}
                neighbours={shown.neighbours ?? null}
                previous={result.value ? base?.position ?? null : null}
              />
            ) : (
              <p className="cs-tile__note" role="status">
                {t("people.loading")}
              </p>
            )}
          </Stagger.Item>
        </Stagger>
      ) : (
        <p className="cs-tile__note">{t("home.noRange")}</p>
      )}
    </ApplicantPageFrame>
  );
}
