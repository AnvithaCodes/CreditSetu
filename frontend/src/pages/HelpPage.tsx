import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, Mic, Send, Volume2 } from "lucide-react";
import { api, ApiError, type CaseEventOut, type TimelineItem } from "../api";
import { ApplicantPageFrame } from "../components/applicant/ApplicantPageFrame";
import { CardListen } from "../components/applicant/CardListen";
import { Button } from "../components/ui";
import { formatDayTime } from "../lib/format";
import { readAlong } from "../lib/speech";
import { useMyApplication } from "../lib/useMyApplication";
import { Stagger } from "../motion";

/** Applicant-facing glossary terms (locale keys glossary.<term>.term / .def). */
export const GLOSSARY_TERMS = ["range", "estimate", "policyLine", "tooClose", "reasons", "steps", "calibration", "synthetic"] as const;
/** FAQ entries (locale keys faq.<id>.q / .a). */
export const FAQ_IDS = ["range", "promise", "who", "withdraw", "person", "voice"] as const;
const MAX_MESSAGE = 500;

/**
 * /help: ask for a person to review the decision (an append-only ledger event; blocked, with
 * the reason, while consent for human review is withdrawn), a plain-language glossary, an FAQ
 * accordion and voice help. Every card can be read aloud.
 */
export function HelpPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { data, phase, error, reload, identity, session } = useMyApplication();
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState<{ state: "idle" | "sending" | "sent" | "failed" | "blocked"; event?: CaseEventOut; error?: string }>({
    state: "idle",
  });
  const [lastRequest, setLastRequest] = useState<TimelineItem | null>(null);

  const latestConsent = data?.detail.consents?.[data.detail.consents.length - 1];
  const reviewAllowed = latestConsent ? latestConsent.purposes.human_review : true;

  useEffect(() => {
    if (!identity || phase !== "ready") return;
    api.myTimeline().then(
      (items) => setLastRequest(items.find((item) => item.kind === "review_request") ?? null),
      () => undefined,
    );
  }, [identity, phase, sent.state]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!identity || !reviewAllowed) return;
    setSent({ state: "sending" });
    api.requestReview(message.trim() || undefined).then(
      (ev) => {
        setSent({ state: "sent", event: ev });
        setMessage("");
      },
      (cause: unknown) =>
        setSent(
          cause instanceof ApiError && cause.status === 409
            ? { state: "blocked" }
            : { state: "failed", error: cause instanceof Error ? cause.message : t("home.noAnswer") },
        ),
    );
  }

  const voiceCommands = [t("voice.hintOpenWhy"), t("voice.hintOpenImprove"), t("voice.hintRead"), t("voice.hintLang")];

  const copilotText = readAlong([`${t("copilot.name")}.`, t("copilot.welcome")]);
  const reviewText = readAlong([`${t("help.reviewTitle")}.`, t("help.reviewLede")]);
  const glossaryText = readAlong([
    `${t("help.glossaryTitle")}.`,
    ...GLOSSARY_TERMS.map((term) => `${t(`glossary.${term}.term`)}: ${t(`glossary.${term}.def`)}`),
  ]);
  const faqText = readAlong([`${t("help.faqTitle")}.`, ...FAQ_IDS.map((id) => `${t(`faq.${id}.q`)} ${t(`faq.${id}.a`)}`)]);
  const voiceText = readAlong([`${t("help.voiceTitle")}.`, t("help.voiceLede"), ...voiceCommands.map((c) => `${c}.`)]);

  return (
    <ApplicantPageFrame art="help" title={t("help.title")} lede={t("help.lede")} phase={phase} error={error} onRetry={reload} name={session?.name}>
      <section className="cs-card cs-helppage__copilot" aria-labelledby="help-copilot">
        <div className="cs-tile__head">
          <h2 className="cs-tile__title" id="help-copilot">
            {t("copilot.name")}
          </h2>
          <CardListen id="help-copilot" text={copilotText} />
        </div>
        <Link className="cs-btn cs-btn--secondary" to="/copilot" state={{from:"/help"}}>{t("copilot.name")} <ArrowRight size={16} aria-hidden="true" /></Link>
      </section>

      <Stagger className="cs-applicant-page__grid cs-helppage" count={4}>
        <Stagger.Item as="section" className="cs-card cs-helppage__review" aria-labelledby="help-review">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="help-review">
              {t("help.reviewTitle")}
            </h2>
            <CardListen id="help-review" text={reviewText} />
          </div>
          <p className="cs-tile__note">{t("help.reviewLede")}</p>
          {reviewAllowed ? (
            <form className="cs-helppage__form" onSubmit={submit}>
              <label className="cs-slider__label" htmlFor="help-message">
                {t("help.messageLabel")}
              </label>
              <textarea
                id="help-message"
                className="cs-input cs-helppage__textarea"
                value={message}
                maxLength={MAX_MESSAGE}
                rows={3}
                placeholder={t("help.messagePlaceholder")}
                onChange={(e) => setMessage(e.target.value)}
              />
              <span className="cs-helppage__count" aria-live="off">
                {message.length}/{MAX_MESSAGE}
              </span>
              <Button type="submit" className="cs-btn--gradient" disabled={sent.state === "sending"}>
                <Send aria-hidden="true" focusable="false" size={16} />
                {sent.state === "sending" ? t("help.sending") : t("help.send")}
              </Button>
            </form>
          ) : (
            <p className="cs-helppage__blocked" role="status">
              {t("help.blocked")}{" "}
              <Link className="cs-link" to="/consent">
                {t("home.manageConsent")}
                <ArrowRight aria-hidden="true" focusable="false" size={14} />
              </Link>
            </p>
          )}
          <p className="cs-helppage__status" role="status">
            {sent.state === "sent" && sent.event
              ? t("help.sent", { time: formatDayTime(sent.event.created_at, lang) })
              : sent.state === "failed"
                ? t("help.failed", { message: sent.error ?? "" })
                : sent.state === "blocked"
                  ? t("help.blocked")
                  : lastRequest
                    ? t("help.lastRequest", { time: formatDayTime(lastRequest.at, lang) })
                    : ""}
          </p>
        </Stagger.Item>

        <Stagger.Item as="section" className="cs-card cs-helppage__voice" aria-labelledby="help-voice">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="help-voice">
              {t("help.voiceTitle")}
            </h2>
            <CardListen id="help-voice" text={voiceText} />
          </div>
          <p className="cs-tile__note">{t("help.voiceLede")}</p>
          <ul className="cs-helppage__commands">
            {voiceCommands.map((command) => (
              <li key={command}>
                <Mic aria-hidden="true" focusable="false" size={14} />
                <span lang={lang === "hing" ? "hi-Latn" : lang}>{command}</span>
              </li>
            ))}
          </ul>
          <p className="cs-tile__note">
            <Volume2 aria-hidden="true" focusable="false" size={14} /> {t("help.listenTip")}
          </p>
          <Link className="cs-link" to="/home">
            {t("help.tryOnHome")}
            <ArrowRight aria-hidden="true" focusable="false" size={14} />
          </Link>
        </Stagger.Item>

        <Stagger.Item as="section" className="cs-card cs-helppage__glossary" aria-labelledby="help-glossary">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="help-glossary">
              {t("help.glossaryTitle")}
            </h2>
            <CardListen id="help-glossary" text={glossaryText} />
          </div>
          <dl className="cs-glossary">
            {GLOSSARY_TERMS.map((term) => (
              <div key={term}>
                <dt>{t(`glossary.${term}.term`)}</dt>
                <dd>{t(`glossary.${term}.def`)}</dd>
              </div>
            ))}
          </dl>
        </Stagger.Item>

        <Stagger.Item as="section" className="cs-card cs-helppage__faq" aria-labelledby="help-faq">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="help-faq">
              {t("help.faqTitle")}
            </h2>
            <CardListen id="help-faq" text={faqText} />
          </div>
          <div className="cs-faq">
            {FAQ_IDS.map((id) => (
              <details className="cs-faq__item" key={id}>
                <summary className="cs-faq__q">{t(`faq.${id}.q`)}</summary>
                <p className="cs-faq__a">{t(`faq.${id}.a`)}</p>
              </details>
            ))}
          </div>
        </Stagger.Item>
      </Stagger>
    </ApplicantPageFrame>
  );
}
