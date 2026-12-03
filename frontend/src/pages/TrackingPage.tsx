import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, type TimelineItem } from "../api";
import { ApplicantPageFrame } from "../components/applicant/ApplicantPageFrame";
import { CardListen } from "../components/applicant/CardListen";
import { Stepper } from "../components/ui";
import { verdictFor } from "../lib/dashboard";
import { formatDay, formatDayTime } from "../lib/format";
import { readAlong } from "../lib/speech";
import { estimateRange } from "../lib/stats";
import { useMyApplication } from "../lib/useMyApplication";
import { Stagger } from "../motion";
import { EVENT_ICON, timelineText } from "./ConsentPage";

type Loadable<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "error" };

/**
 * /tracking: where the application is (the same four stages as Home) and everything that has
 * happened to it, newest first, from the tamper-evident ledger (GET /api/me/timeline).
 * Decisions carry the decision only, never a probability.
 */
export function TrackingPage() {
  const { t, i18n } = useTranslation();
  const { data, score, phase, error, reload, session } = useMyApplication();
  const [timeline, setTimeline] = useState<Loadable<TimelineItem[]>>({ state: "loading" });
  const [sourcesInUse, setSourcesInUse] = useState<number | null>(null);
  const lang = i18n.language;

  useEffect(() => {
    if (phase !== "ready") return;
    let alive = true;
    api.myTimeline().then(
      (value) => alive && setTimeline({ state: "ready", value }),
      () => alive && setTimeline({ state: "error" }),
    );
    api.myDataSources().then(
      (sources) => alive && setSourcesInUse(sources.filter((source) => source.in_use).length),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [phase]);

  const range = data && score ? estimateRange(data.card.reliability.bins, score.probability) : null;
  const verdict = score ? verdictFor(range, score.thresholds) : "unavailable";
  const stage = !score ? 0 : verdict === "unavailable" ? 1 : verdict === "too-close" || score.decision === "REFER" ? 2 : 3;
  const steps = [
    { label: t("home.stepReceived"), description: data ? formatDay(data.detail.created_at, lang) : "" },
    { label: t("home.stepData"), description: sourcesInUse === null ? "" : t("home.stepDataDesc", { n: sourcesInUse }) },
    { label: t("home.stepReview"), description: t("home.stepReviewDesc") },
    { label: t("home.stepDecision"), description: t("home.stepDecisionDesc") },
  ];
  const historyText =
    timeline.state === "ready"
      ? readAlong([
          `${t("tracking.history")}.`,
          ...timeline.value.slice(0, 8).map((item) => `${formatDay(item.at, lang)}: ${timelineText(item, (k, o) => t(k, o ?? {}))}.`),
        ])
      : "";

  return (
    <ApplicantPageFrame
      art="street"
      title={t("tracking.title")}
      lede={t("tracking.lede")}
      phase={phase}
      error={error}
      onRetry={reload}
      name={session?.name}
      className="cs-trackingpage"
    >
      <Stagger className="cs-applicant-page__grid cs-tracking" count={2}>
        <Stagger.Item as="section" className="cs-card" aria-labelledby="tracking-stages">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="tracking-stages">
              {t("tracking.stages")}
            </h2>
            <CardListen id="tracking-stages" text={readAlong(steps.map((step) => `${step.label}: ${step.description}.`))} />
          </div>
          <Stepper steps={steps} current={stage} orientation="vertical" label={t("home.progress")} />
        </Stagger.Item>

        <Stagger.Item as="section" className="cs-card" aria-labelledby="tracking-history">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="tracking-history">
              {t("tracking.history")}
            </h2>
            {historyText ? <CardListen id="tracking-history" text={historyText} /> : null}
          </div>
          {timeline.state === "loading" ? (
            <p className="cs-tile__note" role="status">
              {t("common.loading")}
            </p>
          ) : timeline.state === "error" ? (
            <p className="cs-tile__note" role="status">
              {t("tracking.error")}
            </p>
          ) : timeline.value.length === 0 ? (
            <p className="cs-tile__note" role="status">
              {t("tracking.empty")}
            </p>
          ) : (
            <ol className="cs-timeline">
              {timeline.value.map((item, i) => {
                const Icon = EVENT_ICON[item.kind];
                return (
                  <li className={`cs-timeline__item cs-timeline__item--${item.by}`} key={`${item.kind}-${item.at}-${i}`} data-kind={item.kind}>
                    <span className="cs-timeline__icon" aria-hidden="true">
                      <Icon focusable="false" size={16} />
                    </span>
                    <span className="cs-timeline__text">{timelineText(item, (k, o) => t(k, o ?? {}))}</span>
                    <time className="cs-timeline__when" dateTime={item.at}>
                      {formatDayTime(item.at, lang)}
                    </time>
                  </li>
                );
              })}
            </ol>
          )}
        </Stagger.Item>
      </Stagger>
    </ApplicantPageFrame>
  );
}
