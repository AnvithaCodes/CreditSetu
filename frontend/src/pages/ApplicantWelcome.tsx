import { useEffect, useRef, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, Check, Landmark, ReceiptText, Smartphone } from "lucide-react";
import { api, type DataSource } from "../api";
import { getTTS } from "../lib/tts";
import { estimateRange } from "../lib/stats";
import { reasonText, VERDICT_LABEL, VERDICT_SUMMARY, verdictFor } from "../lib/dashboard";
import { useMyApplication } from "../lib/useMyApplication";
import { useAuth } from "../auth";
import { roleHome } from "../navigation";
import {
  BandGauge,
  Button,
  LanguageTile,
  Pill,
  Switch,
  SyntheticStrip,
} from "../components/ui";
import { Pictogram } from "../design/pictograms";
import { SetuMark } from "../design/logo";
import { LANGUAGES, type LangCode } from "../i18n";
import i18n from "../i18n";
import { hasOnboarded, markOnboarded } from "../onboarding";

const STEP_KEYS = ["language", "consent", "sources", "result"] as const;

const PICTO = [
  { name: "language", key: "wizard.read" },
  { name: "speaker", key: "wizard.listen" },
  { name: "microphone", key: "wizard.speak" },
] as const;

const SOURCE_ICON = { upi: Landmark, recharge: Smartphone, gst: ReceiptText } as const;

function rememberLanguage(code: string): void {
  try {
    localStorage.setItem("creditsetu-lang", code);
  } catch {
    /* storage can be unavailable in private mode */
  }
  void i18n.changeLanguage(code);
}

/** Speak the language's own sample sentence, in that language (device or server voice). Locales
 *  load on demand (src/i18n.ts), so wait for this one before reading its sentence. */
function speakSample(code: LangCode) {
  const tts = getTTS();
  tts.cancel();
  void i18n.loadLanguages(code).then(() => {
    const sample = i18n.getFixedT(code)("wizard.sample");
    return tts.speakSentences([sample], code);
  }).catch(() => undefined);
}

/**
 * First-run applicant flow: language → consent → data sources → result.
 * Language is a hard gate: Continue stays disabled until one is chosen, so no
 * later step can be seen without it. Every control is a button, radio or
 * switch, so the whole wizard works from the keyboard alone.
 */
export function ApplicantWelcome() {
  const { t } = useTranslation();
  const { status, session, reload: reloadSession } = useAuth();
  // A new account has no application yet: the consent step creates it. Read once, so the
  // wizard does not jump to /home the moment that application exists.
  const hadApplication = useRef(Boolean(session?.applicationId));
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  // A new account chose its language on /register: start from it (still changeable here).
  const [language, setLanguage] = useState<LangCode | null>(() =>
    LANGUAGES.some((entry) => entry.code === session?.language) ? (session?.language as LangCode) : null,
  );
  const [consentDecision, setConsentDecision] = useState(true);
  const [consentHuman, setConsentHuman] = useState(true);
  const [consentResearch, setConsentResearch] = useState(false);
  const [saved, setSaved] = useState<"idle" | "saved" | "failed">("idle");
  const [sources, setSources] = useState<{ state: "loading" | "ready" | "error"; value: DataSource[] }>({ state: "loading", value: [] });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const app = useMyApplication();

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  useEffect(() => {
    if (step !== 2 || !app.identity || saved === "idle") return;
    api.myDataSources().then(
      (value) => setSources({ state: "ready", value }),
      () => setSources({ state: "error", value: [] }),
    );
  }, [step, app.identity, saved]);

  if (status === "loading") return null;
  if (!session) return <Navigate to="/login" replace />;
  if (session.role !== "applicant") return <Navigate to={roleHome(session.role)} replace />;
  if (hasOnboarded() && hadApplication.current) return <Navigate to="/home" replace />;

  const canContinue = step === 0 ? language !== null : step === 1 ? consentDecision : true;
  const last = step === STEP_KEYS.length - 1;
  const stepName = (i: number) => t(`wizard.step.${STEP_KEYS[i]}`);

  function back() {
    setStep((current) => Math.max(0, current - 1));
  }

  /** Leaving the consent step records the choices: one event in the tamper-evident ledger.
   *  A new account's application starts here, from its connected data sources. */
  function saveConsent() {
    const purposes = { decision: consentDecision, human_review: consentHuman, research: consentResearch };
    const id = app.data?.detail.applicant_id;
    const write = id ? api.recordConsent(id, purposes) : api.startApplication(purposes);
    write.then(
      () => {
        setSaved("saved");
        if (!id) {
          app.reload();
          void reloadSession();
        }
      },
      () => setSaved("failed"),
    );
  }

  function next() {
    if (!canContinue) return;
    if (step === 1) saveConsent();
    setStep((current) => Math.min(STEP_KEYS.length - 1, current + 1));
  }

  function finish() {
    markOnboarded();
    navigate("/home");
  }

  const score = app.score;
  const range = score && app.data ? estimateRange(app.data.card.reliability.bins, score.probability) : null;
  const verdict = score ? verdictFor(range, score.thresholds) : "unavailable";
  const reasons = (score?.explanation?.contributions ?? []).slice(0, 3);

  return (
    <div className="cs-wizard" data-density="comfortable">
      <header className="cs-wizard__bar">
        <span className="cs-wizard__brand">
          <SetuMark size={28} variant="light" title="CreditSetu" />
          <span>CreditSetu</span>
        </span>
        <Pill>{t("wizard.setup")}</Pill>
      </header>

      <SyntheticStrip className="cs-demo-strip" icon={false}>
        {t("appNav.strip")}
      </SyntheticStrip>

      <main className="cs-wizard__main">
        <section className="cs-wizard__panel" aria-labelledby="wizard-title">
          <div
            className="cs-wizard__progress"
            role="progressbar"
            aria-label={t("wizard.progress")}
            aria-valuemin={1}
            aria-valuemax={STEP_KEYS.length}
            aria-valuenow={step + 1}
            aria-valuetext={`${t("wizard.stepOf", { n: step + 1, total: STEP_KEYS.length })}: ${stepName(step)}`}
          >
            <span className="cs-wizard__progress-fill" style={{ transform: `scaleX(${(step + 1) / STEP_KEYS.length})` }} />
          </div>
          <p className="cs-wizard__meta">
            <span>{t("wizard.stepOf", { n: step + 1, total: STEP_KEYS.length })}</span>
            <span>{stepName(step)}</span>
          </p>

          <h1 className="cs-wizard__title" id="wizard-title" ref={headingRef} tabIndex={-1}>
            {t(`wizard.title.${STEP_KEYS[step]}`)}
          </h1>
          <p className="cs-wizard__lede">{t(`wizard.lede.${STEP_KEYS[step]}`)}</p>

          <div className="cs-wizard__body">
            {step === 0 ? (
              <>
                <ul className="cs-wizard__pictos">
                  {PICTO.map((item) => (
                    <li key={item.name}>
                      <Pictogram name={item.name} size={20} />
                      {t(item.key)}
                    </li>
                  ))}
                </ul>

                <div className="cs-lang-grid cs-wizard__langs" role="group" aria-label={t("login.language")}>
                  {LANGUAGES.map((entry) => (
                    <LanguageTile
                      key={entry.code}
                      code={entry.code}
                      native={entry.native}
                      label={entry.label}
                      selected={language === entry.code}
                      speaks
                      onSelect={(code) => {
                        setLanguage(code as LangCode);
                        rememberLanguage(code);
                        // Choosing a tile plays its sample, in its own language.
                        speakSample(code as LangCode);
                      }}
                    />
                  ))}
                </div>

                <p className="cs-wizard__hint" aria-live="polite">
                  {language
                    ? t("wizard.selected", { lang: LANGUAGES.find((entry) => entry.code === language)?.label })
                    : t("wizard.choose")}
                </p>
              </>
            ) : null}

            {step === 1 ? (
              <div className="cs-wizard__consent">
                <Switch label={t("home.consentDecision")} description={t("consentPage.decisionDesc")} checked={consentDecision} onChange={setConsentDecision} />
                <Switch label={t("home.consentReview")} description={t("home.consentReviewDesc")} checked={consentHuman} onChange={setConsentHuman} />
                <Switch label={t("home.consentResearch")} description={t("home.consentResearchDesc")} checked={consentResearch} onChange={setConsentResearch} />
                {consentDecision ? null : (
                  <p className="cs-wizard__hint" aria-live="polite">
                    {t("wizard.consentNeeded")}
                  </p>
                )}
              </div>
            ) : null}

            {step === 2 ? (
              <>
                {sources.state === "ready" ? (
                  <ul className="cs-wizard__sources">
                    {sources.value.map((source) => {
                      const Icon = SOURCE_ICON[source.id];
                      return (
                        <li className="cs-wizard__source" key={source.id}>
                          <span className="cs-wizard__source-icon" aria-hidden="true">
                            <Icon size={18} />
                          </span>
                          <span className="cs-wizard__source-text">
                            <span className="cs-wizard__source-name">{t(`sources.${source.id}.name`)}</span>
                            <span className="cs-wizard__source-detail">{t(`sources.${source.id}.purpose`)}</span>
                          </span>
                          <Pill>{t(source.in_use ? "consentPage.inUse" : "consentPage.paused")}</Pill>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="cs-wizard__hint" role="status">
                    {sources.state === "loading" ? t("common.loading") : t("consentPage.sourcesError")}
                  </p>
                )}
                <p className="cs-wizard__note">{t("wizard.sourcesNote")}</p>
                <p className="cs-wizard__note" role="status">
                  {saved === "saved" ? t("wizard.saved") : saved === "failed" ? t("wizard.saveFailed") : ""}
                </p>
              </>
            ) : null}

            {step === 3 ? (
              score && range ? (
                <div className="cs-wizard__result">
                  <div>
                    <Pill>{VERDICT_LABEL[verdict]}</Pill>
                    <p className="cs-wizard__result-summary">{VERDICT_SUMMARY[verdict]}</p>
                    <ul className="cs-wizard__reasons">
                      {reasons.map((reason) => (
                        <li key={reason.feature}>
                          <Check aria-hidden="true" focusable="false" size={16} />
                          {reasonText(reason)}
                        </li>
                      ))}
                    </ul>
                    <p className="cs-wizard__note">{t("wizard.resultNote")}</p>
                  </div>
                  <BandGauge value={range.estimate} low={range.low} high={range.high} thresholds={score.thresholds} label={t("home.gaugeLabel")} />
                </div>
              ) : (
                <p className="cs-wizard__hint" role="status">
                  {app.phase === "loading" ? t("common.loading") : app.phase === "unlinked" ? t("home.unlinkedTitle") : t("wizard.previewLater")}
                </p>
              )
            ) : null}
          </div>

          <footer className="cs-wizard__footer">
            <Button variant="secondary" onClick={back} disabled={step === 0}>
              {t("wizard.back")}
            </Button>
            {last ? (
              <Button onClick={finish}>
                {t("wizard.finish")}
                <ArrowRight aria-hidden="true" focusable="false" size={18} />
              </Button>
            ) : (
              <Button onClick={next} disabled={!canContinue}>
                {t("wizard.continue")}
                <ArrowRight aria-hidden="true" focusable="false" size={18} />
              </Button>
            )}
          </footer>
        </section>
      </main>
    </div>
  );
}
