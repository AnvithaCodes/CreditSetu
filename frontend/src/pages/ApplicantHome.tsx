import { createPortal } from "react-dom";
import { startTransition, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, BadgeCheck, FileText, RotateCcw } from "lucide-react";
import {
  api,
  ApiError,
  formatFeature,
  type ApplicantDetail,
  type ConsentEventOut,
  type Contribution,
  type Features,
  type ModelCard,
  type ScoreResponse,
} from "../api";
import {
  BandGauge,
  Button,
  Dialog,
  EmptyState,
  FactorChip,
  Pill,
  Skeleton,
  Stepper,
  Switch,
} from "../components/ui";
import { CardListen } from "../components/applicant/CardListen";
import { DataSourcesTile, QuickActionsTile } from "../components/applicant/HomeTiles";
import { VoiceCommands } from "../components/applicant/VoiceCommands";
import { PageArt } from "../components/applicant/PageArt";
import { useAuth } from "../auth";
import { Crossfade, isMotionReduced, Reveal, Stagger } from "../motion";
import { SharedElement } from "../motion/SharedElement";
import { prefetchResult } from "../routes";
import { cacheApplication } from "../lib/myApplication";
import { useTranslation } from "react-i18next";
import i18n, { LANGUAGES, type LangCode } from "../i18n";
import { getTTS } from "../lib/tts";
import { readAlong, splitSentences } from "../lib/speech";
import type { VoiceCommand, VoiceTarget } from "../lib/voiceCommands";
import { estimateRange, type EstimateRange } from "../lib/stats";
import {
  APPLICANT_GAUGE,
  buildLadder,
  factorPictogram,
  featureEnds,
  featureLabel,
  LADDER_EMPTY,
  reasonText,
  VERDICT_LABEL,
  VERDICT_SUMMARY,
  verdictFor,
  whatIfSentence,
} from "../lib/dashboard";

const TOUR_KEY = "creditsetu-tour";
const WHATIF_DEBOUNCE_MS = 400;

/** Sliders offered under "Try changes", in the order the brief lists them. */
const WHATIF_ORDER = [
  "transaction_frequency",
  "recharge_interval_cv",
  "transaction_amount_stability",
  "inventory_turnover_sim",
] as const;

/** Coachmark steps: locale keys home.tour{n}Title / home.tour{n}Text. */
const TOUR_STEPS = [1, 2, 3] as const;

type Phase = "loading" | "error" | "empty" | "unlinked" | "ready";

type Consent = { decision: boolean; review: boolean; research: boolean };
/** Shown until the first consent event exists; nothing is in the ledger yet. */
const DEFAULT_CONSENT: Consent = { decision: true, review: true, research: false };

type ConsentStatus =
  | { state: "unrecorded" }
  | { state: "saving" }
  | { state: "recorded"; at: string }
  | { state: "failed"; message: string };

function fromEvent(event: ConsentEventOut): Consent {
  return {
    decision: event.purposes.decision,
    review: event.purposes.human_review,
    research: event.purposes.research,
  };
}

function consentTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date
        .toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
        // keep "12:02 am" together on narrow screens (non-breaking space before am/pm)
        .replace(/ (am|pm)$/i, `${String.fromCharCode(160)}$1`);
}

interface Ready {
  card: ModelCard;
  detail: ApplicantDetail;
  score: ScoreResponse;
}

interface WhatIfState {
  status: "idle" | "loading" | "ready" | "error";
  delta: number;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function readTourSeen(): boolean {
  try {
    return localStorage.getItem(TOUR_KEY) === "1";
  } catch {
    return true;
  }
}

function writeTourSeen(): void {
  try {
    localStorage.setItem(TOUR_KEY, "1");
  } catch {
    /* storage may be unavailable */
  }
}

/**
 * Applicant home: a 12-column bento of the honest likelihood range, where the
 * application stands, why, what would help, what to try, and consent.
 *
 * The page never prints one exact percentage — the gauge always reads as a
 * 95% Wilson range — and it never promises an outcome.
 */
export function ApplicantHome() {
  useEffect(() => {
    prefetchResult();
  }, []);
  const { t } = useTranslation();
  const { session } = useAuth();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState("");
  const [data, setData] = useState<Ready | null>(null);

  const [draft, setDraft] = useState<Partial<Features>>({});
  const [whatIf, setWhatIf] = useState<WhatIfState>({ status: "idle", delta: 0 });
  const [whatIfNonce, setWhatIfNonce] = useState(0);

  const [consent, setConsent] = useState<Consent>(DEFAULT_CONSENT);
  const [consentStatus, setConsentStatus] = useState<ConsentStatus>({ state: "unrecorded" });
  const [receiptOpen, setReceiptOpen] = useState(false);

  const [sourcesInUse, setSourcesInUse] = useState<number | null>(null);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourStep, setTourStep] = useState(0);
  const tourTitleRef = useRef<HTMLParagraphElement>(null);
  const lastTourStep = useRef(0); // matches the initial step

  const load = useCallback(async () => {
    setPhase("loading");
    setError("");
    try {
      // Only ever the application linked to the logged-in demo identity -- never another
      // applicant's as a fallback.
      const identity = (session?.id ?? null);
      if (!identity) {
        setPhase("unlinked");
        return;
      }
      const [application, model] = await Promise.allSettled([api.myApplicant(), api.modelCard()]);
      if (application.status === "rejected") {
        if (application.reason instanceof ApiError && application.reason.status === 404) {
          setPhase("unlinked");
          return;
        }
        throw application.reason;
      }
      if (model.status === "rejected") throw model.reason;
      const detail = application.value;
      const card = model.value;
      const score = detail.history[detail.history.length - 1];
      if (!score) {
        setPhase("empty");
        return;
      }
      cacheApplication(identity, { card, detail });
      const current = detail.consents?.[detail.consents.length - 1];
      // Skeleton -> full bento is the page's biggest render: a transition, so it is sliced
      // (the skeleton stays up until the commit) instead of one long main-thread task.
      startTransition(() => {
        setData({ card, detail, score });
        setConsent(current ? fromEvent(current) : DEFAULT_CONSENT);
        setConsentStatus(current ? { state: "recorded", at: current.created_at } : { state: "unrecorded" });
        setDraft({});
        setWhatIf({ status: "idle", delta: 0 });
        setPhase("ready");
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : i18n.t("common.error"));
      setPhase("error");
    }
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const identity = (session?.id ?? null);
    if (!identity) return;
    let alive = true;
    api.myDataSources().then(
      (sources) => alive && setSourcesInUse(sources.filter((s) => s.in_use).length),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [session]);

  useEffect(() => {
    if (!readTourSeen()) setTourOpen(true);
  }, []);

  useEffect(() => {
    // Focus the coachmark when the dashboard first lands (nothing focused yet)
    // or when the step changes — but never yank focus away from something the
    // visitor is already using.
    if (!tourOpen || phase !== "ready") return;
    const stepChanged = lastTourStep.current !== tourStep;
    const active = document.activeElement;
    const idle = !active || active === document.body;
    if (!stepChanged && !idle) return;
    lastTourStep.current = tourStep;
    tourTitleRef.current?.focus();
  }, [tourOpen, tourStep, phase]);

  // Debounced what-if: the sliders only talk to /whatif after the user pauses.
  useEffect(() => {
    if (phase !== "ready" || !data) return;
    const changed = Object.entries(draft).some(
      ([key, value]) => value !== undefined && value !== data.detail.features[key as keyof Features],
    );
    if (!changed) {
      setWhatIf({ status: "idle", delta: 0 });
      return;
    }
    setWhatIf((current) => ({ ...current, status: "loading" }));
    const timer = setTimeout(() => {
      const features: Features = { ...data.detail.features, ...(draft as Features) };
      api
        .whatIf(features)
        .then((result) =>
          setWhatIf({ status: "ready", delta: result.probability - data.score.probability }),
        )
        .catch(() => setWhatIf({ status: "error", delta: 0 }));
    }, WHATIF_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [phase, data, draft, whatIfNonce]);

  function closeTour() {
    setTourOpen(false);
    writeTourSeen();
  }

  // Entrance choreography: the header rises first, then the tiles stagger in (Stagger below).
  // The greeting is in the chosen language; "Read aloud" for the whole page is always in the
  // header (each card also has its own).
  const greeting = session?.name ? t("home.greeting", { name: session.name }) : t("home.greetingAnon");
  // The greeting is known before the data (it needs only the session), so the loading state
  // shows the real header: the page's largest text paints at once instead of after the whole
  // bento renders (it was the mobile LCP element, ~5 s late). Once shown, it does not rise again.
  const headerShown = useRef(false);
  const renderHeader = (pageReadText: string | null, still = headerShown.current) => {
    const content = (
      <>
          <div className="cs-greet__text">
            <p className="cs-eyebrow">{t("home.eyebrow")}</p>
            <h1 className="cs-bento__h1">{greeting}</h1>
            <p className="cs-lede">{t("home.welcomeLine")}</p>
            <div className="cs-row cs-greet__actions">
              {pageReadText ? <CardListen id="home-page" text={pageReadText} /> : null}
              <Link className="cs-btn cs-btn--secondary cs-btn--sm" to="/passport">
                <BadgeCheck aria-hidden="true" focusable="false" size={16} />
                {t("home.passport")}
              </Link>
              <Pill>{t("home.synthetic")}</Pill>
            </div>
          </div>
          <PageArt kind="street" />
      </>
    );
    return still ? (
      <header className="cs-bento__head cs-greet">{content}</header>
    ) : (
      <Reveal as="header" className="cs-bento__head cs-greet">
        {content}
      </Reveal>
    );
  };

  if (phase === "loading") {
    headerShown.current = true;
    return (
      <Crossfade id="loading">
        <BentoSkeleton header={renderHeader(null, true)} />
      </Crossfade>
    );
  }

  if (phase === "error") {
    return (
      <Crossfade id="error">
      <div className="cs-bento-page">
        {renderHeader(null)}
        <EmptyState
          title={t("home.errorTitle")}
          description={error || t("home.errorBody")}
          action={
            <Button onClick={() => void load()}>
              <RotateCcw aria-hidden="true" focusable="false" size={18} />
              {t("home.tryAgain")}
            </Button>
          }
        />
      </div>
      </Crossfade>
    );
  }

  if (phase === "unlinked") {
    return (
      <Crossfade id="unlinked">
      <div className="cs-bento-page">
        {renderHeader(null)}
        <EmptyState
          title={t("home.unlinkedTitle")}
          description={t("home.unlinkedBody", { name: session?.name ?? t("home.thisAccount") })}
          action={
            <span className="cs-empty__actions">
              <Button onClick={() => navigate("/welcome")}>
                {t("home.startApplication")}
                <ArrowRight aria-hidden="true" focusable="false" size={18} />
              </Button>
              <Button variant="secondary" onClick={() => void load()}>
                <RotateCcw aria-hidden="true" focusable="false" size={18} />
                {t("home.checkAgain")}
              </Button>
            </span>
          }
        />
      </div>
      </Crossfade>
    );
  }

  if (phase === "empty" || !data) {
    return (
      <Crossfade id="empty">
      <div className="cs-bento-page">
        {renderHeader(null)}
        <EmptyState
          title={t("home.emptyTitle")}
          description={t("home.emptyBody")}
          action={
            <Button variant="secondary" onClick={() => void load()}>
              <RotateCcw aria-hidden="true" focusable="false" size={18} />
              {t("home.checkAgain")}
            </Button>
          }
        />
      </div>
      </Crossfade>
    );
  }

  const { card, detail, score } = data;
  const range: EstimateRange | null = estimateRange(card.reliability.bins, score.probability);
  const verdict = verdictFor(range, score.thresholds);
  const summary = VERDICT_SUMMARY[verdict];

  const contributions: Contribution[] = score.explanation?.contributions ?? [];
  const helps = contributions.filter((entry) => entry.effect === "raises").slice(0, 3);
  const holds = contributions.filter((entry) => entry.effect === "lowers").slice(0, 3);
  const chipDetail = (entry: Contribution) => {
    const info = card.features.find((f) => f.feature === entry.feature);
    return t("home.chipDetail", {
      value: formatFeature(entry.feature, entry.value),
      min: formatFeature(entry.feature, info?.min ?? 0),
      max: formatFeature(entry.feature, info?.max ?? 0),
    });
  };

  const ladder =
    score.recourse.status === "found" ? buildLadder(score.recourse.changes, card.features) : [];
  const emptyLadder =
    score.recourse.status === "not_applicable"
      ? LADDER_EMPTY["not-applicable"]
      : score.recourse.status === "infeasible"
        ? LADDER_EMPTY.infeasible
        : LADDER_EMPTY.none;

  const stage =
    verdict === "unavailable" ? 1 : verdict === "too-close" || score.decision === "REFER" ? 2 : 3;

  const steps = [
    { label: t("home.stepReceived"), description: formatDate(detail.created_at) },
    // How many sources feed this application comes from the API, never a fixed claim.
    { label: t("home.stepData"), description: sourcesInUse === null ? "" : t("home.stepDataDesc", { n: sourcesInUse }) },
    { label: t("home.stepReview"), description: t("home.stepReviewDesc") },
    { label: t("home.stepDecision"), description: t("home.stepDecisionDesc") },
  ];

  const sliders = WHATIF_ORDER.map((key) =>
    card.features.find((entry) => entry.feature === key),
  ).filter((entry): entry is NonNullable<typeof entry> => entry != null);

  const whatIfCopy =
    whatIf.status === "loading"
      ? t("home.whatifLoading")
      : whatIf.status === "ready"
        ? whatIfSentence(whatIf.delta)
        : whatIf.status === "error"
          ? t("home.whatifError")
          : t("home.whatifIdle");

  const language = (i18n.language as LangCode) ?? "en";
  const nativeLanguage = LANGUAGES.find((entry) => entry.code === language)?.native ?? "English";

  /** A heading spoken as its own sentence in the read-along. */
  const heading = (text: string) => `${text}.`;
  const likelihoodText = readAlong([summary, t("home.rangeNote")]);
  // The whole page, read in order: greeting, the range, where the application is.
  const pageText = readAlong([
    `${greeting}.`,
    t("home.welcomeLine"),
    summary,
    t("home.rangeNotPromise") + ".",
    ...steps.map((step) => `${step.label}: ${step.description}.`),
  ]);
  const statusText = readAlong([
    heading(t("home.status")),
    ...steps.map((step) => `${step.label}: ${step.description}.`),
  ]);
  const reasonsText = readAlong([
    heading(t("home.reasons")),
    helps.length ? heading(t("home.helping")) : "",
    ...helps.map((entry) => `${reasonText(entry)}.`),
    holds.length ? heading(t("home.holding")) : "",
    ...holds.map((entry) => `${reasonText(entry)}.`),
  ]);
  const goalsText = readAlong([
    heading(t("home.goals")),
    ...(ladder.length > 0 ? ladder.map((step) => step.sentence) : [emptyLadder]),
  ]);
  const whatIfReadText = readAlong([heading(t("home.whatif")), whatIfCopy]);
  /** Every switch change is one append-only consent event in the ledger (full state). */
  function changeConsent(key: keyof Consent, value: boolean) {
    if (!data) return;
    const previous = consent;
    const next = { ...consent, [key]: value };
    setConsent(next);
    setConsentStatus({ state: "saving" });
    api
      .recordConsent(
        data.detail.applicant_id,
        { decision: next.decision, human_review: next.review, research: next.research },
      )
      .then((event) => {
        setConsent(fromEvent(event));
        setConsentStatus({ state: "recorded", at: event.created_at });
      })
      .catch((cause: unknown) => {
        setConsent(previous);
        setConsentStatus({
          state: "failed",
          message: cause instanceof Error ? cause.message : i18n.t("home.noAnswer"),
        });
      });
  }

  const consentText = readAlong([
    heading(t("home.consent")),
    `${t("home.consentDecision")}: ${t("home.consentDecisionDesc")}`,
    `${t("home.consentReview")}: ${t("home.consentReviewDesc")}`,
    `${t("home.consentResearch")}: ${t("home.consentResearchDesc")}`,
    t("home.consentSummary"),
  ]);

  async function readSummary(): Promise<string> {
    const tts = getTTS();
    // Read the language the page is in *now* (a voice command may just have switched it).
    const current = (i18n.language as LangCode) ?? language;
    if ((await tts.routeFor(current)) === null) {
      return i18n.t("voice.noVoice", { lang: nativeLanguage });
    }
    void tts.speakSentences(splitSentences(likelihoodText), current).catch(() => undefined);
    return i18n.t("voice.heard", { text: i18n.t("voice.hintRead") });
  }

  const scrollTargets: Record<VoiceTarget, string> = {
    likelihood: "tile-likelihood",
    reasons: "tile-reasons",
    goals: "tile-goals",
    consent: "tile-consent",
  };

  async function handleCommand(command: VoiceCommand): Promise<string | void> {
    if (command.kind === "language") {
      const chosen = LANGUAGES.find((entry) => entry.code === command.code);
      localStorage.setItem("creditsetu-lang", command.code);
      await i18n.changeLanguage(command.code);
      return i18n.t("voice.heard", { text: chosen?.native ?? command.code });
    }
    if (command.kind === "scroll") {
      document.getElementById(scrollTargets[command.target])?.scrollIntoView({
        behavior: isMotionReduced() ? "auto" : "smooth",
        block: "start",
      });
      return undefined;
    }
    if (command.kind === "read") return readSummary();
    if (command.kind === "help") return i18n.t("voice.unknown");
    return undefined;
  }

  return (
    <Crossfade id="ready">
    <div className="cs-bento-page">
      {renderHeader(pageText)}
      <VoiceCommands onCommand={handleCommand} className="cs-bento__voice" />

      <Stagger className="cs-bento" count={8}>
        {/* ---------------------------------------------------------- Row A */}
        <Stagger.Item as="section" className="cs-tile cs-tile--hero" aria-labelledby="tile-likelihood">
          <div className="cs-tile__panel">
            <div className="cs-tile__head">
              <h2 className="cs-tile__title" id="tile-likelihood">
                {t("home.likelihood")}
              </h2>
              <CardListen id="likelihood" text={likelihoodText} />
            </div>

            <div className="cs-hero__body">
              {range ? (
                <SharedElement id={APPLICANT_GAUGE} className="cs-shared-gauge">
                <BandGauge
                  value={range.estimate}
                  low={range.low}
                  high={range.high}
                  thresholds={score.thresholds}
                  ghost={whatIf.status === "ready" ? score.probability + whatIf.delta : undefined}
                  size="lg"
                  largeNumeral
                  hero
                  sampleSize={range.n}
                  label={t("home.gaugeLabel")}
                  explain
                />
                </SharedElement>
              ) : (
                <p className="cs-tile__note">{t("home.noRange")}</p>
              )}

              <div className="cs-hero__side">
                <p className="cs-hero__state">
                  <Pill>{VERDICT_LABEL[verdict]}</Pill>
                </p>
                <p className="cs-hero__caption">{t("home.rangeNotPromise")}</p>
                <p className="cs-hero__summary">{summary}</p>
                <p className="cs-hero__note" role="status">
                  {whatIf.status === "idle"
                    ? t("home.rangeNote")
                    : whatIfCopy}
                </p>
              </div>
            </div>
          </div>
        </Stagger.Item>

        <Stagger.Item as="section" className="cs-tile cs-tile--status" aria-labelledby="tile-status">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="tile-status">
              {t("home.status")}
            </h2>
            <CardListen id="status" text={statusText} />
          </div>
          <Stepper steps={steps} current={stage} orientation="vertical" label={t("home.progress")} />
          <p className="cs-tile__note">
            {stage >= 2
              ? t("home.reviewNote")
              : t("home.reviewNoteEarly")}
          </p>
          <Link className="cs-link" to="/tracking">
            {t("home.quickTrack")}
            <ArrowRight aria-hidden="true" focusable="false" size={16} />
          </Link>
        </Stagger.Item>

        <Stagger.Item as="section" className="cs-tile cs-tile--sources" aria-labelledby="tile-sources">
          <DataSourcesTile />
        </Stagger.Item>

        <Stagger.Item as="section" className="cs-tile cs-tile--quick" aria-labelledby="tile-quick">
          <QuickActionsTile />
        </Stagger.Item>

        {/* ---------------------------------------------------------- Row B */}
        <Stagger.Item as="section" className="cs-tile cs-tile--reasons" aria-labelledby="tile-reasons">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="tile-reasons">
              {t("home.reasons")}
            </h2>
            <CardListen id="reasons" text={reasonsText} />
          </div>

          {contributions.length === 0 ? (
            <p className="cs-tile__note">{t("home.noReasons")}</p>
          ) : (
            <>
              <h3 className="cs-subhead">{t("home.helping")}</h3>
              <Stagger className="cs-chip-grid" count={helps.length + holds.length}>
                {helps.map((entry) => (
                  <Stagger.Item key={entry.feature}>
                  <FactorChip
                    key={entry.feature}
                    pictogram={factorPictogram(entry.feature)}
                    direction="helps"
                    detail={chipDetail(entry)}
                  >
                    {reasonText(entry)}
                  </FactorChip>
                  </Stagger.Item>
                ))}
                {helps.length === 0 ? (
                  <p className="cs-tile__note">{t("home.nothingHelps")}</p>
                ) : null}
              </Stagger>

              <h3 className="cs-subhead">{t("home.holding")}</h3>
              <Stagger className="cs-chip-grid" count={helps.length + holds.length}>
                {holds.map((entry) => (
                  <Stagger.Item key={entry.feature}>
                  <FactorChip
                    key={entry.feature}
                    pictogram={factorPictogram(entry.feature)}
                    direction="holds-back"
                    detail={chipDetail(entry)}
                  >
                    {reasonText(entry)}
                  </FactorChip>
                  </Stagger.Item>
                ))}
                {holds.length === 0 ? (
                  <p className="cs-tile__note">{t("home.nothingHolds")}</p>
                ) : null}
              </Stagger>
            </>
          )}
        </Stagger.Item>

        <Stagger.Item as="section" className="cs-tile cs-tile--goals" aria-labelledby="tile-goals">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="tile-goals">
              {t("home.goals")}
            </h2>
            <CardListen id="goals" text={goalsText} />
          </div>

          {ladder.length > 0 ? (
            <ol className="cs-ladder">
              {ladder.map((step) => (
                <li className="cs-ladder__step" key={step.key}>
                  <div className="cs-ladder__head">
                    <span className="cs-ladder__title">{step.title}</span>
                    <span className="cs-ladder__count">
                      {t("home.ofTheWay", { pct: Math.round(step.progress * 100) })}
                    </span>
                  </div>
                  <div
                    className="cs-ladder__track"
                    role="progressbar"
                    aria-label={`${step.title}: ${t("home.ofTheWay", { pct: Math.round(step.progress * 100) })}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(step.progress * 100)}
                  >
                    <span
                      className="cs-ladder__fill"
                      style={{ transform: `scaleX(${Math.round(step.progress * 100) / 100})` }}
                    />
                  </div>
                  <p className="cs-ladder__sentence">
                    {step.small ? (
                      <span className="cs-ladder__flag">{t("home.smallFlag")}</span>
                    ) : null}
                    {step.sentence}
                  </p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="cs-tile__note">{emptyLadder}</p>
          )}

          <p className="cs-tile__note">{t("home.goalsNote")}</p>
        </Stagger.Item>

        {/* ---------------------------------------------------------- Row C */}
        <Stagger.Item as="section" className="cs-tile cs-tile--whatif" aria-labelledby="tile-whatif">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="tile-whatif">
              {t("home.whatif")}
            </h2>
            <Pill>{t("home.notSaved")}</Pill>
            <CardListen id="whatif" text={whatIfReadText} />
          </div>

          <div className="cs-sliders">
            {sliders.map((info) => {
              const key = info.feature as keyof Features;
              const value = draft[key] ?? detail.features[key] ?? info.min;
              const ends = featureEnds(info.feature);
              const id = `whatif-${info.feature}`;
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
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, [key]: Number(event.target.value) }))
                    }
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
            {whatIf.status === "error" ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setWhatIfNonce((value) => value + 1)}
              >
                <RotateCcw aria-hidden="true" focusable="false" size={16} />
                {t("home.tryAgain")}
              </Button>
            ) : null}
          </div>
        </Stagger.Item>

        <Stagger.Item as="section" className="cs-tile cs-tile--consent" aria-labelledby="tile-consent">
          <div className="cs-tile__head">
            <h2 className="cs-tile__title" id="tile-consent">
              {t("home.consent")}
            </h2>
            <CardListen id="consent" text={consentText} />
          </div>

          <div className="cs-consent">
            <Switch
              label={t("home.consentDecision")}
              description={t("home.consentDecisionDesc")}
              checked={consent.decision}
              disabled={consentStatus.state === "saving"}
              onChange={(value) => changeConsent("decision", value)}
            />
            <Switch
              label={t("home.consentReview")}
              description={t("home.consentReviewDesc")}
              checked={consent.review}
              disabled={consentStatus.state === "saving"}
              onChange={(value) => changeConsent("review", value)}
            />
            <Switch
              label={t("home.consentResearch")}
              description={t("home.consentResearchDesc")}
              checked={consent.research}
              disabled={consentStatus.state === "saving"}
              onChange={(value) => changeConsent("research", value)}
            />
          </div>

          <p
            className={`cs-consent__status cs-consent__status--${consentStatus.state}`}
            role="status"
          >
            {consentStatus.state === "recorded"
              ? t("home.consentRecorded", { time: consentTime(consentStatus.at) })
              : consentStatus.state === "saving"
                ? t("home.consentSaving")
                : consentStatus.state === "failed"
                  ? t("home.consentFailed", { message: consentStatus.message })
                  : t("home.consentDefaults")}
          </p>

          <p className="cs-tile__note">{t("home.consentSummary")}</p>

          <div className="cs-tile__links">
            <button className="cs-link" type="button" onClick={() => setReceiptOpen(true)}>
              <FileText aria-hidden="true" focusable="false" size={16} />
              {t("home.viewReceipt")}
            </button>
            <Link className="cs-link" to="/consent">
              {t("home.manageConsent")}
              <ArrowRight aria-hidden="true" focusable="false" size={16} />
            </Link>
          </div>
        </Stagger.Item>
      </Stagger>

      {/* Portalled to <body>: the tour is position: fixed, and the page wrapper's entrance
          transform would otherwise make it jump when the rise ends. */}
      {tourOpen
        ? createPortal(
        <aside className="cs-tour" role="region" aria-label={t("home.tourRegion")}>
          <div className="cs-tour__head">
            <p className="cs-tour__count">
              {t("home.tourCount", { n: tourStep + 1, total: TOUR_STEPS.length })}
            </p>
            <button
              className="cs-icon-btn"
              type="button"
              aria-label={t("home.tourDismiss")}
              onClick={closeTour}
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
          <p className="cs-tour__title" tabIndex={-1} ref={tourTitleRef}>
            {t(`home.tour${TOUR_STEPS[tourStep]}Title`)}
          </p>
          <p className="cs-tour__text">{t(`home.tour${TOUR_STEPS[tourStep]}Text`)}</p>
          <div className="cs-tour__actions">
            <Button variant="ghost" size="sm" onClick={closeTour}>
              {t("home.tourSkip")}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                if (tourStep >= TOUR_STEPS.length - 1) closeTour();
                else setTourStep((value) => value + 1);
              }}
            >
              {tourStep >= TOUR_STEPS.length - 1 ? t("home.tourDone") : t("home.tourNext")}
            </Button>
          </div>
        </aside>,
            document.body,
          )
        : null}

      <Dialog
        open={receiptOpen}
        onClose={() => setReceiptOpen(false)}
        title={t("home.receipt")}
        footer={
          <Button variant="secondary" onClick={() => setReceiptOpen(false)}>
            {t("home.close")}
          </Button>
        }
      >
        <dl className="cs-receipt">
          <div>
            <dt>{t("home.receiptApplication")}</dt>
            <dd>{detail.reference ?? t("home.receiptDemo")}</dd>
          </div>
          <div>
            <dt>{t("home.receiptScored")}</dt>
            <dd>{formatDate(score.scored_at)}</dd>
          </div>
          <div>
            <dt>{t("home.receiptModel")}</dt>
            <dd>{score.model_version}</dd>
          </div>
          <div>
            <dt>{t("home.receiptPolicy")}</dt>
            <dd>
              {t("home.receiptPolicyValue", {
                refer: Math.round(score.thresholds.refer * 100),
                approve: Math.round(score.thresholds.approve * 100),
              })}
            </dd>
          </div>
          <div>
            <dt>{t("home.receiptSources")}</dt>
            <dd>{t("home.receiptSourcesValue")}</dd>
          </div>
        </dl>
        <p className="cs-tile__note">{t("home.receiptNote")}</p>
      </Dialog>
    </div>
    </Crossfade>
  );
}

/** Loading state: the same grid, so nothing jumps when the data lands. */
function BentoSkeleton({ header }: { header: ReactNode }) {
  return (
    <div className="cs-bento-page">
      {header}
      <span className="cs-sr-only" role="status" aria-label={i18n.t("common.loading")} />
      <div className="cs-bento" aria-hidden="true">
        <div className="cs-tile cs-tile--hero">
          <div className="cs-tile__panel">
            <Skeleton width={160} height={26} />
            <div className="cs-hero__body">
              <Skeleton width={320} height={197} />
              <div className="cs-hero__side">
                <Skeleton width={240} height={28} />
                <Skeleton width="100%" height={54} />
                <Skeleton width="90%" height={18} />
              </div>
            </div>
          </div>
        </div>
        <div className="cs-tile cs-tile--status">
          <Skeleton width={200} height={26} />
          <Skeleton width="100%" height={180} />
        </div>
        <div className="cs-tile cs-tile--reasons">
          <Skeleton width={180} height={26} />
          <Skeleton width="100%" height={190} />
        </div>
        <div className="cs-tile cs-tile--goals">
          <Skeleton width={180} height={26} />
          <Skeleton width="100%" height={190} />
        </div>
        <div className="cs-tile cs-tile--whatif">
          <Skeleton width={160} height={26} />
          <Skeleton width="100%" height={170} />
        </div>
        <div className="cs-tile cs-tile--consent">
          <Skeleton width={200} height={26} />
          <Skeleton width="100%" height={170} />
        </div>
      </div>
    </div>
  );
}
