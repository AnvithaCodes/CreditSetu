import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, FileText, Gavel, Landmark, ReceiptText, ShieldCheck, Smartphone, UserRound, type LucideIcon } from "lucide-react";
import { api, type ConsentEventOut, type DataSource, type TimelineItem } from "../api";
import { ApplicantPageFrame } from "../components/applicant/ApplicantPageFrame";
import { CardListen } from "../components/applicant/CardListen";
import { Pill, Switch } from "../components/ui";
import { featureLabel } from "../lib/dashboard";
import { formatDay, formatDayTime, retention } from "../lib/format";
import { readAlong } from "../lib/speech";
import { useMyApplication } from "../lib/useMyApplication";
import { Stagger } from "../motion";

type Consent = { decision: boolean; review: boolean; research: boolean };
const DEFAULT: Consent = { decision: true, review: true, research: false };

const SOURCE_ICON: Record<DataSource["id"], LucideIcon> = { upi: Landmark, recharge: Smartphone, gst: ReceiptText };
export const EVENT_ICON: Record<TimelineItem["kind"], LucideIcon> = {
  submitted: FileText,
  decision: Gavel,
  override: Gavel,
  consent: ShieldCheck,
  review_request: UserRound,
  access: Eye,
};

function fromEvent(e: ConsentEventOut): Consent {
  return { decision: e.purposes.decision, review: e.purposes.human_review, research: e.purposes.research };
}

/** One timeline entry in words (decisions as a direction, never a probability). */
export function timelineText(item: TimelineItem, t: (k: string, o?: Record<string, unknown>) => string): string {
  const d = item.detail;
  const decisionWord = (value: unknown) => t(`timeline.decision.${String(value)}`);
  const onOff = (value: unknown) => t(value ? "timeline.on" : "timeline.off");
  switch (item.kind) {
    case "submitted":
      return t("timeline.submitted");
    case "decision":
      return t("timeline.decisionRecorded", { decision: decisionWord(d.decision) });
    case "override":
      return t("timeline.override", { decision: decisionWord(d.decision) });
    case "consent":
      return t("timeline.consent", { decision: onOff(d.decision), review: onOff(d.human_review), research: onOff(d.research) });
    case "review_request":
      return t("timeline.reviewRequest");
    case "access":
      return t("timeline.access");
  }
}

/**
 * /consent: the three consent switches (each change, including a withdrawal, is an
 * append-only event in the tamper-evident ledger), where the data comes from (purpose,
 * inputs, retention, last sync) and an access timeline of everything that happened to the
 * application, all from the API.
 */
export function ConsentPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { data, phase, error, reload, identity, session } = useMyApplication();
  const [consent, setConsent] = useState<Consent>(DEFAULT);
  const [status, setStatus] = useState<{ state: "unrecorded" | "saving" | "recorded" | "failed"; at?: string; message?: string }>({
    state: "unrecorded",
  });
  const [sources, setSources] = useState<{ state: "loading" | "ready" | "error"; value: DataSource[] }>({ state: "loading", value: [] });
  const [timeline, setTimeline] = useState<{ state: "loading" | "ready" | "error"; value: TimelineItem[] }>({ state: "loading", value: [] });

  useEffect(() => {
    const latest = data?.detail.consents?.[data.detail.consents.length - 1];
    if (latest) {
      setConsent(fromEvent(latest));
      setStatus({ state: "recorded", at: latest.created_at });
    }
  }, [data]);

  const refreshSide = useCallback(() => {
    if (!identity) return;
    api.myDataSources().then(
      (value) => setSources({ state: "ready", value }),
      () => setSources((s) => ({ ...s, state: "error" })),
    );
    api.myTimeline().then(
      (value) => setTimeline({ state: "ready", value }),
      () => setTimeline((s) => ({ ...s, state: "error" })),
    );
  }, [identity]);

  useEffect(() => {
    if (phase === "ready") refreshSide();
  }, [phase, refreshSide]);

  function change(key: keyof Consent, value: boolean) {
    // Switches stay enabled while saving (disabling one drops keyboard focus); a change that
    // arrives mid-save is ignored, so the ledger only ever records one full state at a time.
    if (!data || status.state === "saving") return;
    const previous = consent;
    const next = { ...consent, [key]: value };
    setConsent(next);
    setStatus({ state: "saving" });
    api
      .recordConsent(data.detail.applicant_id, { decision: next.decision, human_review: next.review, research: next.research })
      .then((event) => {
        setConsent(fromEvent(event));
        setStatus({ state: "recorded", at: event.created_at });
        refreshSide();
      })
      .catch((cause: unknown) => {
        setConsent(previous);
        setStatus({ state: "failed", message: cause instanceof Error ? cause.message : t("home.noAnswer") });
      });
  }

  const statusText =
    status.state === "recorded" && status.at
      ? t("home.consentRecorded", { time: formatDayTime(status.at, lang) })
      : status.state === "saving"
        ? t("home.consentSaving")
        : status.state === "failed"
          ? t("home.consentFailed", { message: status.message ?? "" })
          : t("home.consentDefaults");

  const choicesText = readAlong([
    `${t("consentPage.choices")}.`,
    `${t("home.consentDecision")}: ${t(consent.decision ? "timeline.on" : "timeline.off")}.`,
    `${t("home.consentReview")}: ${t(consent.review ? "timeline.on" : "timeline.off")}.`,
    `${t("home.consentResearch")}: ${t(consent.research ? "timeline.on" : "timeline.off")}.`,
    t("consentPage.withdrawNote"),
  ]);
  const sourcesText = readAlong([
    `${t("consentPage.sources")}.`,
    ...sources.value.map((s) => `${t(`sources.${s.id}.name`)}: ${t(`sources.${s.id}.purpose`)}`),
  ]);
  const timelineRead = readAlong([
    `${t("consentPage.timeline")}.`,
    ...timeline.value.slice(0, 5).map((item) => `${formatDay(item.at, lang)}: ${timelineText(item, (k, o) => t(k, o ?? {}))}.`),
  ]);

  return (
    <ApplicantPageFrame art="consent" title={t("consentPage.title")} lede={t("consentPage.lede")} phase={phase} error={error} onRetry={reload} name={session?.name}>
      <Stagger className="cs-applicant-page__grid cs-consentpage" count={3}>
        <Stagger.Item as="section" className="cs-card cs-consentpage__choices" aria-labelledby="consent-choices">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="consent-choices">
              {t("consentPage.choices")}
            </h2>
            <CardListen id="consent-choices" text={choicesText} />
          </div>
          <div className="cs-consent">
            <Switch
              label={t("home.consentDecision")}
              description={t("consentPage.decisionDesc")}
              checked={consent.decision}
              onChange={(v) => change("decision", v)}
            />
            <Switch
              label={t("home.consentReview")}
              description={t("home.consentReviewDesc")}
              checked={consent.review}
              onChange={(v) => change("review", v)}
            />
            <Switch
              label={t("home.consentResearch")}
              description={t("home.consentResearchDesc")}
              checked={consent.research}
              onChange={(v) => change("research", v)}
            />
          </div>
          <p className={`cs-consent__status cs-consent__status--${status.state}`} role="status">
            {statusText}
          </p>
          <p className="cs-tile__note">{t("consentPage.withdrawNote")}</p>
        </Stagger.Item>

        <Stagger.Item as="section" className="cs-card cs-consentpage__sources" aria-labelledby="consent-sources">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="consent-sources">
              {t("consentPage.sources")}
            </h2>
            <CardListen id="consent-sources" text={sourcesText} />
          </div>
          {sources.state === "error" ? (
            <p className="cs-tile__note" role="status">
              {t("consentPage.sourcesError")}
            </p>
          ) : sources.state === "loading" ? (
            <p className="cs-tile__note" role="status">
              {t("common.loading")}
            </p>
          ) : sources.value.length === 0 ? (
            <p className="cs-tile__note" role="status">
              {t("consentPage.sourcesEmpty")}
            </p>
          ) : (
            <ul className="cs-sourcecards">
              {sources.value.map((s) => {
                const Icon = SOURCE_ICON[s.id];
                const keep = retention(s.retention_days);
                return (
                  <li className="cs-sourcecard" key={s.id} data-source={s.id}>
                    <div className="cs-sourcecard__head">
                      <span className="cs-sourcecard__icon" aria-hidden="true">
                        <Icon focusable="false" size={20} />
                      </span>
                      <h3 className="cs-sourcecard__name">{t(`sources.${s.id}.name`)}</h3>
                      <Pill>{t(s.in_use ? "consentPage.inUse" : "consentPage.paused")}</Pill>
                    </div>
                    <p className="cs-sourcecard__purpose">{t(`sources.${s.id}.purpose`)}</p>
                    <dl className="cs-sourcecard__facts">
                      <div>
                        <dt>{t("consentPage.feeds")}</dt>
                        <dd>{s.features.map((f) => featureLabel(f, f)).join(" · ")}</dd>
                      </div>
                      <div>
                        <dt>{t("consentPage.retention")}</dt>
                        <dd>{t(`consentPage.keep.${keep.n === 1 ? keep.unit.slice(0, -1) : keep.unit}`, { n: keep.n })}</dd>
                      </div>
                      <div>
                        <dt>{t("consentPage.lastSync")}</dt>
                        <dd>{formatDay(s.last_sync, lang)}</dd>
                      </div>
                    </dl>
                  </li>
                );
              })}
            </ul>
          )}
        </Stagger.Item>

        <Stagger.Item as="section" className="cs-card cs-consentpage__timeline" aria-labelledby="consent-timeline">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="consent-timeline">
              {t("consentPage.timeline")}
            </h2>
            <CardListen id="consent-timeline" text={timelineRead} />
          </div>
          {timeline.state === "error" ? (
            <p className="cs-tile__note" role="status">
              {t("consentPage.timelineError")}
            </p>
          ) : timeline.state === "loading" ? (
            <p className="cs-tile__note" role="status">
              {t("common.loading")}
            </p>
          ) : timeline.value.length === 0 ? (
            <p className="cs-tile__note" role="status">
              {t("consentPage.timelineEmpty")}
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
