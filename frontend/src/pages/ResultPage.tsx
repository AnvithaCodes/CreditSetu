import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { ArrowLeft, ArrowRight, BadgeCheck, MessageSquareText, RotateCcw } from "lucide-react";
import { api, ApiError, formatFeature } from "../api";
import { LoanSwitcher } from "../components/applicant/LoanSwitcher";
import { loanCacheKey, useSelectedLoan } from "../lib/selectedLoan";
import { useAuth } from "../auth";
import { BandGauge, Button, EmptyState, Pill, Skeleton } from "../components/ui";
import { APPLICANT_GAUGE, reasonText, VERDICT_LABEL, VERDICT_SUMMARY, verdictFor } from "../lib/dashboard";
import { readAlong } from "../lib/speech";
import { CardListen } from "../components/applicant/CardListen";
import { ConstellationMap } from "../components/applicant/ConstellationMap";
import { DecisionTheater } from "../components/applicant/DecisionTheater";
import { FairnessReceipt } from "../components/applicant/FairnessReceipt";
import { TeachBackCard } from "../components/applicant/TeachBackCard";
import { ScoreWaterfall } from "../components/applicant/ScoreWaterfall";
import { PageArt } from "../components/applicant/PageArt";
import type { ConstellationPoint, Neighbour } from "../api";
import { cacheApplication, cachedApplication, type MyApplication } from "../lib/myApplication";
import { estimateRange } from "../lib/stats";
import { cameFrom, Crossfade, Stagger } from "../motion";
import { SharedElement } from "../motion/SharedElement";

type Phase = "loading" | "ready" | "empty" | "unlinked" | "error";

/**
 * "My result": the honest range on the gauge, what it means, and the three strongest
 * reasons. Arriving from /home, the gauge travels from the home hero (shared layoutId) and
 * the page renders from the cached application on its first frame.
 */
export function ResultPage() {
  const { t } = useTranslation();
  const { session } = useAuth();
  const identity = (session?.id ?? null);
  const [loan] = useSelectedLoan(identity);
  const cacheKey = loanCacheKey(identity, loan);
  const initial = cachedApplication(cacheKey);
  const [data, setData] = useState<MyApplication | null>(initial);
  const [phase, setPhase] = useState<Phase>(initial ? "ready" : "loading");
  const [error, setError] = useState("");
  // Arriving from /home with the data cached, the gauge morphs into place -- it must not also
  // replay its own sweep. (From any other route it plays normally.)
  const [arrivedShared] = useState(Boolean(initial) && cameFrom() === "/home");
  const [stale, setStale] = useState(false);

  const load = useCallback(async () => {
    if (!identity) {
      setPhase("unlinked");
      return;
    }
    try {
      const [detail, card] = await Promise.all([api.myApplicant(loan), api.modelCard()]);
      const next = { detail, card };
      cacheApplication(cacheKey, next);
      setData(next);
      setStale(false);
      setPhase(detail.history.length ? "ready" : "empty");
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 404) setPhase("unlinked");
      else {
        setError(cause instanceof Error ? cause.message : t("home.noAnswer"));
        // Keep showing cached data if we have it -- and say so; otherwise the error state.
        setStale(true);
        setPhase((current) => (current === "ready" ? current : "error"));
      }
    }
  }, [identity, loan, cacheKey, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // People like you: the similarity map and where this application sits on it (a what-if of
  // no change returns the live position and the 5 nearest sampled applicants).
  const [people, setPeople] = useState<
    | { state: "loading" | "error" }
    | { state: "ready"; points: ConstellationPoint[]; position: [number, number] | null; neighbours: Neighbour[] | null }
  >({ state: "loading" });
  useEffect(() => {
    if (!data) return;
    let alive = true;
    Promise.all([api.constellation(), api.whatIf(data.detail.features)]).then(
      ([map, here]) =>
        alive && setPeople({ state: "ready", points: map.points, position: here.position ?? null, neighbours: here.neighbours ?? null }),
      () => alive && setPeople({ state: "error" }),
    );
    return () => {
      alive = false;
    };
  }, [data]);

  const header = (
    <header className="cs-result__head cs-greet">
      <div>
        <p className="cs-eyebrow">{t("home.eyebrow")}</p>
        <h1>{t("result.title")}</h1>
        <p className="cs-lede">{t("result.lede")}</p>
        <LoanSwitcher />
      </div>
      <PageArt kind="result" />
    </header>
  );

  const score = data?.detail.history[data.detail.history.length - 1];
  const range = data && score ? estimateRange(data.card.reliability.bins, score.probability) : null;

  let body;
  if (phase === "loading") {
    body = (
      <div className="cs-result__grid" role="status" aria-label={t("result.loading")}>
        <Skeleton height={360} />
        <Skeleton height={360} />
      </div>
    );
  } else if (phase === "unlinked") {
    body = (
      <EmptyState
        title={t("home.unlinkedTitle")}
        description={t("result.unlinkedBody", { name: session?.name ?? t("home.thisAccount") })}
      />
    );
  } else if (phase === "empty" || (phase === "ready" && !score)) {
    body = (
      <EmptyState
        title={t("result.emptyTitle")}
        description={t("result.emptyBody")}
      />
    );
  } else if (phase === "error" || !data || !score) {
    body = (
      <EmptyState
        title={t("result.errorTitle")}
        description={error || t("home.errorBody")}
        action={
          <Button onClick={() => void load()}>
            <RotateCcw aria-hidden="true" focusable="false" size={18} />
            {t("home.tryAgain")}
          </Button>
        }
      />
    );
  } else {
    const verdict = verdictFor(range, score.thresholds);
    const gaugeText = readAlong([
      `${t("result.range")}.`,
      VERDICT_SUMMARY[verdict],
      t("home.rangeNote"),
    ]);
    const peopleText = readAlong([`${t("people.title")}.`, t("people.lede"), t("people.note")]);
    body = (
      <div className="cs-result__layout">
        <Stagger className="cs-result__grid" count={2}>
          {/* The Stagger item is a plain wrapper: on the card itself Framer's rise fought the
              card's own CSS transform transition (double tween, broken hover lift). */}
          <Stagger.Item className="cs-result__cell">
            <section className="cs-card cs-result__gauge" aria-labelledby="result-range">
              <div className="cs-tile__head">
                <h2 className="cs-tile__title" id="result-range">
                  {t("result.range")}
                </h2>
                <CardListen id="result-range" text={gaugeText} />
              </div>
              {range ? (
                <SharedElement id={APPLICANT_GAUGE} className="cs-shared-gauge">
                  <BandGauge
                    value={range.estimate}
                    low={range.low}
                    high={range.high}
                    thresholds={score.thresholds}
                    size="lg"
                    largeNumeral
                    sampleSize={range.n}
                    label={t("home.gaugeLabel")}
                    intro={!arrivedShared}
                  />
                </SharedElement>
              ) : (
                <p className="cs-tile__note">{t("home.noRange")}</p>
              )}
              <p className="cs-result__state">
                <Pill>{VERDICT_LABEL[verdict]}</Pill>
              </p>
              <p className="cs-result__summary">{VERDICT_SUMMARY[verdict]}</p>
              {stale ? (
                <p className="cs-result__stale" role="status">
                  {t("result.stale", { error })}
                </p>
              ) : null}
              <div className="cs-result__links">
                <Link className="cs-btn cs-btn--secondary cs-btn--sm" to="/home">
                  <ArrowLeft aria-hidden="true" focusable="false" size={15} />
                  {t("result.back")}
                </Link>
                <Link className="cs-btn cs-btn--secondary cs-btn--sm" to="/passport">
                  <BadgeCheck aria-hidden="true" focusable="false" size={15} />
                  {t("home.passport")}
                </Link>
                <Link className="cs-btn cs-btn--secondary cs-btn--sm" to="/help#help-review">
                  <MessageSquareText aria-hidden="true" focusable="false" size={15} />
                  {t("result.requestReview")}
                </Link>
                <Link className="cs-link" to="/improve">
                  {t("result.improve")}
                  <ArrowRight aria-hidden="true" focusable="false" size={16} />
                </Link>
              </div>
            </section>
          </Stagger.Item>

          <Stagger.Item className="cs-result__cell">
            <section className="cs-card cs-result__people" aria-labelledby="result-people">
              <div className="cs-tile__head">
                <h2 className="cs-tile__title" id="result-people">
                  {t("people.title")}
                </h2>
                <CardListen id="result-people" text={peopleText} />
              </div>
              <p className="cs-tile__note">{t("people.lede")}</p>
              {people.state === "ready" ? (
                <ConstellationMap points={people.points} position={people.position} neighbours={people.neighbours} />
              ) : (
                <p className="cs-tile__note" role="status">
                  {people.state === "error" ? t("people.error") : t("people.loading")}
                </p>
              )}
            </section>
          </Stagger.Item>
        </Stagger>
        <ApplicationInputs features={data.detail.features} />
        <section className="cs-card cs-result__theater" id="result-theater-card" data-source-target="reasons">
          <DecisionTheater score={score} card={data.card} />
          <CardListen
            id="result-theater"
            className="cs-result__theater-listen"
            text={readAlong([
              `${t("theater.title")}.`,
              t("theater.lede"),
              ...(score.explanation?.contributions ?? []).slice(0, 4).map((c) => `${reasonText(c)}.`),
            ])}
          />
        </section>
        <ScoreWaterfall score={score} />
        <FairnessReceipt card={data.card} id="result-fairness" />
        <TeachBackCard score={score} />
      </div>
    );
  }

  return (
    <div className="cs-page cs-result">
      {header}
      <Crossfade id={phase}>{body}</Crossfade>
    </div>
  );
}


/** What the applicant applied for (loan amount first) and the inputs the model was scored on. */
const INPUT_ORDER = [
  "loan_amount_requested",
  "transaction_frequency",
  "recharge_interval_cv",
  "transaction_amount_stability",
  "inventory_turnover_sim",
  "digital_engagement_score",
  "business_vintage_months",
] as const;

export function ApplicationInputs({ features: given }: { features: object }) {
  const { t } = useTranslation();
  const features = given as Record<string, number | undefined>;
  const rows = INPUT_ORDER.filter((k) => typeof features[k] === "number");
  if (!rows.length) return null;
  return (
    <section className="cs-card cs-result__inputs" aria-labelledby="result-inputs">
      <div className="cs-tile__head">
        <h2 className="cs-tile__title" id="result-inputs">
          {t("application.title")}
        </h2>
        <CardListen
          id="result-inputs"
          text={readAlong([
            `${t("application.title")}.`,
            ...rows.map((k) => `${t(`feature.${k}`)}: ${formatFeature(k, features[k] as number)}.`),
          ])}
        />
      </div>
      <p className="cs-tile__note">{t("application.note")}</p>
      <dl className="cs-result__inputs-list">
        {rows.map((k) => (
          <div key={k} className={k === "loan_amount_requested" ? "cs-result__input cs-result__input--lead" : "cs-result__input"}>
            <dt>{t(`feature.${k}`)}</dt>
            <dd>{formatFeature(k, features[k] as number)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
