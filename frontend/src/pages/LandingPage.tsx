import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate } from "react-router-dom";
import { ArrowRight, BadgeCheck, Gauge, PlayCircle, RotateCcw, ShieldCheck, Smartphone, UserCheck } from "lucide-react";
import { useDemo } from "../demo/DemoTour";
import { useAuth } from "../auth";
import type { ClaimRow, ConstellationPoint, ModelCard } from "../api";
import { BandGauge, Button, Pill, Skeleton, SyntheticStrip, VerdictChip } from "../components/ui";
import { LanguageMenu } from "../components/chrome/LanguageMenu";
import { SetuMark } from "../design/logo";
import { ConstellationField } from "../components/chrome/ConstellationField";
import { HERO_LAYERS, ROLE_ICONS, type RoleKey } from "../brand/illustrations";
import { FAIRNESS_SECTION, useLandingData, type LandingData, type Loadable } from "../landing/useLandingData";
import { VERDICT_LABEL, VERDICT_SUMMARY, verdictFor } from "../lib/dashboard";
import { estimateRange } from "../lib/stats";
import { isMotionReduced } from "../motion";
import { roleHome } from "../navigation";
import { prefetchLogin } from "../routes";
import { translationReview } from "../i18n";
import { useTheme } from "../theme";

// The similarity map loads after the page (it is below the fold and not in the first paint).
const ConstellationMap = lazy(() =>
  import("../components/applicant/ConstellationMap").then((m) => ({ default: m.ConstellationMap })),
);

const SECTIONS = ["about", "features", "businesses", "resources"] as const;

/** Six ways in: the applicant signs in at /login; staff roles open /staff on their demo account. */
const ROLE_CARDS: Array<{ key: RoleKey; to: string }> = [
  { key: "applicant", to: "/login" },
  { key: "officer", to: "/staff?demo=1&role=officer" },
  { key: "researcher", to: "/staff?demo=1&role=researcher" },
  { key: "admin", to: "/staff?demo=1&role=admin" },
  { key: "supervisor", to: "/staff?demo=1&role=supervisor" },
  { key: "compliance", to: "/staff?demo=1&role=compliance" },
];

/**
 * Public landing ("/" when signed out). Every figure on the page comes from an API response
 * (GET /api/public/landing) or a registered claim; nothing is typed in. Marketing copy is in
 * the locale files (landing.*). Prerendered at build time (src/entry-prerender.tsx): the first
 * render must not depend on anything only the browser knows, so the parallax starts at rest.
 */
export function LandingPage() {
  const { session } = useAuth();
  const { t, i18n } = useTranslation();
  const { theme } = useTheme();
  const demo = useDemo();
  const data = useLandingData();
  // /login is its own chunk: warm it once the landing has settled, so "Sign in" opens at once.
  useEffect(() => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (!w.requestIdleCallback) {
      const timer = window.setTimeout(prefetchLogin, 2000);
      return () => window.clearTimeout(timer);
    }
    const id = w.requestIdleCallback(prefetchLogin, { timeout: 4000 });
    return () => w.cancelIdleCallback?.(id);
  }, []);
  if (session) return <Navigate to={roleHome(session.role)} replace />;

  const points = data.constellation.state === "ready" ? data.constellation.value.points : null;
  const pending = i18n.language !== "en" && translationReview(i18n.language) === "pending";

  return (
    <div className="cs-landing cs-landing--bharat">
      <SyntheticStrip className="cs-demo-strip cs-landing__strip" icon={false}>
        {t("appNav.strip")}
      </SyntheticStrip>

      <header className="cs-landing__bar">
        <Link className="cs-landing__brand" to="/" aria-label={t("landing.nav.home")}>
          <SetuMark size={36} variant={theme === "night" ? "dark" : "light"} title="" />
          <span className="cs-brand__name">CreditSetu</span>
        </Link>
        <nav className="cs-landing__nav" aria-label={t("landing.nav.sections")}>
          {SECTIONS.map((id) => (
            <a key={id} href={`#${id}`}>
              {t(`landing.nav.${id}`)}
            </a>
          ))}
        </nav>
        <div className="cs-landing__bar-actions">
          <LanguageMenu label={t("landing.nav.language")} />
          <Link className="cs-btn cs-btn--primary cs-btn--sm" to="/staff?demo=1">
            {t("landing.nav.tryDemo")}
          </Link>
        </div>
      </header>

      <main id="main">
        <section className="cs-landing__hero" aria-labelledby="landing-headline">
          <ConstellationField className="cs-constellation cs-constellation--hero" />
          <div className="cs-landing__hero-inner">
            <div className="cs-landing__hero-copy">
              <p className="cs-landing__greeting">
                <span className="cs-landing__namaste">{t("landing.greeting")}</span>
                <span>{t("landing.welcome")}</span>
              </p>
              <h1 className="cs-landing__headline" id="landing-headline">
                {t("landing.headline")
                  .split(/[[\]]/)
                  .map((part, i) => (i % 2 ? <em key={i}>{part}</em> : part))}
              </h1>
              <p className="cs-landing__sub">{t("landing.sub")}</p>
              <div className="cs-landing__ctas">
                <Link className="cs-btn cs-btn--primary" to="/staff?demo=1">
                  {t("landing.nav.tryDemo")}
                  <ArrowRight aria-hidden="true" focusable="false" size={18} />
                </Link>
                <Button variant="secondary" onClick={demo.start} data-tour-start="landing">
                  <PlayCircle aria-hidden="true" focusable="false" size={18} />
                  {t("landing.ctaTour")}
                </Button>
              </div>
              <ul className="cs-landing__badges" aria-label={t("landing.badges")}>
                <li className="cs-landing__badge">
                  <span className="cs-landing__badge-mark cs-landing__badge-mark--sdg" aria-hidden="true">9.3</span>
                  <span>
                    <strong>{t("landing.badgeSdg")}</strong>
                    <small>{t("landing.badgeSdgNote")}</small>
                  </span>
                </li>
                <li className="cs-landing__badge">
                  <span className="cs-landing__badge-mark" aria-hidden="true">
                    <ShieldCheck focusable="false" size={18} />
                  </span>
                  <span>
                    <strong>{t("landing.badgeRbi")}</strong>
                    <small>{t("landing.badgeRbiNote")}</small>
                  </span>
                </li>
              </ul>
            </div>
            <HeroArt />
          </div>
        </section>

        <AboutSection card={data.card} onRetry={data.retry} />
        <FeaturesSection card={data.card} points={points} data={data} onRetry={data.retry} />
        <RolesSection />
        <ResourcesSection claims={data.claims} onRetry={data.retry} />
        <ImpactBand data={data} />
      </main>

      <footer className="cs-landing__footer">
        <p>{t("landing.footer")}</p>
        {pending ? <p className="cs-landing__fine">{t("landing.reviewNote")}</p> : null}
      </footer>
    </div>
  );
}

/* -------------------------------------------------------------------- Hero illustration */

/**
 * The layered hero (sky, skyline, arch bridge, kirana, shopkeeper), each layer drawn into a
 * fixed box from the manifest so swapping art never moves the layout. A gentle parallax moves
 * the layers at their own depth while the hero scrolls; it is off with reduced motion and
 * starts at rest (the prerendered first paint and React's first render are identical).
 */
function HeroArt() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || isMotionReduced()) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const shift = Math.max(0, Math.min(window.scrollY, 600));
      el.style.setProperty("--parallax", String(shift));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);
  const layer = (key: keyof typeof HERO_LAYERS, eager = false) => {
    const item = HERO_LAYERS[key];
    return (
      <img
        className={`cs-hero-art__layer cs-hero-art__${key}`}
        src={item.src}
        width={item.width}
        height={item.height}
        alt=""
        decoding="async"
        loading={eager ? "eager" : "lazy"}
        // The sky is the largest paint on the landing (its LCP element): fetch it first. At
        // "low" it queued behind scripts and fonts and LCP slid to 3-4.5 s on a busy machine.
        {...{ fetchpriority: key === "sky" ? "high" : "low" }}
        style={{ ["--depth" as string]: item.depth }}
      />
    );
  };
  return (
    <div className="cs-landing__showcase cs-hero-art" ref={ref} aria-hidden="true">
      {layer("sky", true)}
      {layer("skyline", true)}
      {layer("arch", true)}
      {layer("artisan", true)}
      {layer("kirana", true)}
      {layer("shopkeeper", true)}
      {layer("foreground", true)}
    </div>
  );
}

function SectionError({ what, onRetry }: { what: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="cs-landing__error" role="status">
      <p>{t("landing.error.loadFailed", { what })}</p>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        <RotateCcw aria-hidden="true" focusable="false" size={16} />
        {t("landing.error.retry")}
      </Button>
    </div>
  );
}

/** The model's own inputs (the card also describes fields the model does not use, e.g. age). */
function modelSignals(card: ModelCard) {
  return card.features.filter((feature) => card.model.features.includes(feature.feature));
}

/* -------------------------------------------------------------------------- About */
function AboutSection({ card, onRetry }: { card: Loadable<ModelCard>; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <section className="cs-landing__section" id="about" aria-labelledby="about-title">
      <p className="cs-eyebrow">{t("landing.about.eyebrow")}</p>
      <h2 className="cs-landing__h2" id="about-title">
        {t("landing.about.title")}
      </h2>
      <div className="cs-landing__split">
        <p className="cs-landing__lede">{t("landing.about.lede")}</p>
        <div className="cs-landing__panel">
          {card.state === "ready" ? (
            <>
              <p className="cs-landing__panel-title">
                {t("landing.about.signals", { count: modelSignals(card.value).length })}
              </p>
              <ul className="cs-landing__signals">
                {modelSignals(card.value).map((feature) => (
                  <li key={feature.feature}>
                    <Pill>{feature.label}</Pill>
                  </li>
                ))}
              </ul>
              <p className="cs-landing__fine">
                {t("landing.about.trained", { n: card.value.test_metrics.n_train.toLocaleString("en-IN") })}
              </p>
            </>
          ) : card.state === "loading" ? (
            <Skeleton height={168} />
          ) : (
            <SectionError what={t("landing.about.eyebrow")} onRetry={onRetry} />
          )}
        </div>
      </div>
    </section>
  );
}

/* ----------------------------------------------------------------------- Features */
function FeaturesSection({
  card,
  points,
  data,
  onRetry,
}: {
  card: Loadable<ModelCard>;
  points: ConstellationPoint[] | null;
  data: LandingData;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const steps = [
    { Icon: Smartphone, title: t("landing.features.step1Title"), text: t("landing.features.step1Text") },
    { Icon: Gauge, title: t("landing.features.step2Title"), text: t("landing.features.step2Text") },
    { Icon: UserCheck, title: t("landing.features.step3Title"), text: t("landing.features.step3Text") },
  ];
  return (
    <section className="cs-landing__section" id="features" aria-labelledby="features-title">
      <p className="cs-eyebrow">{t("landing.features.eyebrow")}</p>
      <h2 className="cs-landing__h2" id="features-title">
        {t("landing.features.title")}
      </h2>
      <ol className="cs-landing__steps">
        {steps.map(({ Icon, title, text }, index) => (
          <li className="cs-landing__step" key={title}>
            <span className="cs-landing__step-icon" aria-hidden="true">
              <Icon focusable="false" size={22} />
            </span>
            <span className="cs-landing__step-num">{index + 1}</span>
            <h3 className="cs-landing__step-title">{title}</h3>
            <p className="cs-landing__step-text">{text}</p>
          </li>
        ))}
      </ol>
      <UncertaintyDemo card={card} points={points} data={data} onRetry={onRetry} />
    </section>
  );
}

/** The live gauge (a real sampled applicant, scored by the served model) and its people map. */
function UncertaintyDemo({
  card,
  points,
  data,
  onRetry,
}: {
  card: Loadable<ModelCard>;
  points: ConstellationPoint[] | null;
  data: LandingData;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const sorted = useMemo(() => (points ? [...points].sort((a, b) => a.p - b.p) : []), [points]);
  const ready = card.state === "ready" && sorted.length > 0;
  const bins = card.state === "ready" ? card.value.reliability.bins : [];
  const thresholds = card.state === "ready" ? card.value.thresholds : null;
  const tooCloseIndex = useMemo(() => {
    if (!thresholds) return -1;
    return sorted.findIndex((p) => verdictFor(estimateRange(bins, p.p), thresholds) === "too-close");
  }, [sorted, bins, thresholds]);
  const [picked, setPicked] = useState<number | null>(null);
  const index = picked ?? (tooCloseIndex >= 0 ? tooCloseIndex : Math.floor(sorted.length / 2));
  const point = sorted[index];
  const range = ready && point ? estimateRange(bins, point.p) : null;
  const verdict = thresholds ? verdictFor(range, thresholds) : "unavailable";
  const allPoints = data.constellation.state === "ready" ? data.constellation.value.points : [];

  return (
    <div className="cs-landing__demo" id="uncertainty">
      <div className="cs-landing__copy">
        <h3 className="cs-landing__h3">{t("landing.gauge.title")}</h3>
        <p className="cs-landing__lede">{t("landing.gauge.lede")}</p>
        {ready ? (
          <div className="cs-landing__demo-controls">
            <label className="cs-slider__label" htmlFor="landing-demo">
              {t("landing.gauge.walk", { count: sorted.length })}
            </label>
            <input
              id="landing-demo"
              type="range"
              min={0}
              max={sorted.length - 1}
              step={1}
              value={index}
              onChange={(event) => setPicked(Number(event.target.value))}
              aria-valuetext={VERDICT_LABEL[verdict]}
            />
            {tooCloseIndex >= 0 ? (
              <Button variant="secondary" size="sm" onClick={() => setPicked(tooCloseIndex)}>
                {t("landing.gauge.tooClose")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="cs-landing__panel cs-landing__gauge">
        {ready && thresholds ? (
          range ? (
            <>
              <BandGauge
                value={range.estimate}
                low={range.low}
                high={range.high}
                thresholds={thresholds}
                size="lg"
                largeNumeral
                sampleSize={range.n}
                label={t("landing.gauge.label")}
                explain
                intro={false}
              />
              <p className="cs-landing__verdict" role="status">
                <Pill>{VERDICT_LABEL[verdict]}</Pill>
                <span>{VERDICT_SUMMARY[verdict]}</span>
              </p>
            </>
          ) : (
            <p className="cs-landing__fine">{t("landing.gauge.noRange")}</p>
          )
        ) : card.state === "error" ? (
          <SectionError what={t("landing.gauge.label")} onRetry={onRetry} />
        ) : (
          <Skeleton height={320} />
        )}
      </div>
      <div className="cs-landing__panel cs-landing__people">
        <h3 className="cs-landing__panel-title">{t("landing.gauge.people")}</h3>
        {/* The map's box keeps its drawing's aspect ratio before and after the lazy chunk
            arrives, and its words are the page's own: nothing below it can move. */}
        <div className="cs-landing__map-slot">
          {ready && point ? (
            <Suspense fallback={<Skeleton height="100%" />}>
              <ConstellationMap
                points={allPoints}
                position={[point.x, point.y]}
                neighbours={null}
                wording={{
                  me: t("landing.gauge.me"),
                  pair: (you, them) => t("people.youThem", { you, them }),
                  hint: "",
                  note: "",
                  neighbour: (n) => t("people.neighbour", { n }),
                  mapLabel: (n) => t("landing.gauge.mapLabel", { n }),
                }}
              />
            </Suspense>
          ) : (
            <Skeleton height="100%" />
          )}
        </div>
        <p className="cs-landing__fine">{t("landing.gauge.peopleNote")}</p>
        <p className="cs-landing__fine">{t("people.note")}</p>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------- For Businesses */
function RolesSection() {
  const { t } = useTranslation();
  return (
    <section className="cs-landing__section" id="businesses" aria-labelledby="roles-title">
      <p className="cs-eyebrow">{t("landing.roles.eyebrow")}</p>
      <h2 className="cs-landing__h2" id="roles-title">
        {t("landing.roles.title")}
      </h2>
      <p className="cs-landing__lede">{t("landing.roles.lede")}</p>
      <ul className="cs-landing__roles">
        {ROLE_CARDS.map(({ key, to }) => (
          <li key={key}>
            <Link className="cs-landing__role" to={to} data-role={key}>
              <img src={ROLE_ICONS[key].src} width={88} height={88} alt="" loading="lazy" decoding="async" />
              <span className="cs-landing__role-name">{t(`landing.roles.${key}`)}</span>
              <span className="cs-landing__role-text">{t(`landing.roles.${key}Text`)}</span>
              <ArrowRight className="cs-landing__role-arrow" aria-hidden="true" focusable="false" size={18} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------------ Resources */
function ResourcesSection({
  claims,
  onRetry,
}: {
  claims: Loadable<{ source: string; rows: ClaimRow[] }>;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const audit = claims.state === "ready" ? claims.value.rows.filter((row) => row.section === FAIRNESS_SECTION) : [];
  return (
    <section className="cs-landing__section" id="resources" aria-labelledby="resources-title">
      <p className="cs-eyebrow">{t("landing.resources.eyebrow")}</p>
      <h2 className="cs-landing__h2" id="resources-title">
        {t("landing.resources.title")}
      </h2>
      <p className="cs-landing__lede">
        {t("landing.resources.lede")}
        {claims.state === "ready" && claims.value.source === "quick" ? ` ${t("landing.resources.quick")}` : ""}
      </p>
      {claims.state === "ready" ? (
        audit.length ? (
          <ul className="cs-landing__claims" id="fairness">
            {audit.map((row) => (
              <li className="cs-landing__claim" key={row.id}>
                <div className="cs-landing__claim-head">
                  <span className="cs-mono">{row.id}</span>
                  <VerdictChip kind="claim" status={row.status} />
                </div>
                <p className="cs-landing__claim-text">{row.statement}</p>
                <p className="cs-landing__fine">{row.evidence}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="cs-landing__fine">{t("landing.resources.none")}</p>
        )
      ) : claims.state === "loading" ? (
        <Skeleton height={180} />
      ) : (
        <SectionError what={t("landing.resources.eyebrow")} onRetry={onRetry} />
      )}
      <div className="cs-landing__links">
        <Link className="cs-link" to="/staff?demo=1&role=researcher">
          {t("landing.resources.transparency")}
          <ArrowRight aria-hidden="true" focusable="false" size={16} />
        </Link>
        <Link className="cs-link" to="/verify">
          {t("landing.resources.verify")}
          <ArrowRight aria-hidden="true" focusable="false" size={16} />
        </Link>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------------ Our impact */

/** Live counters, all from GET /api/public/landing: decisions scored (updated by the public
 *  stream), registered claims that pass, and the hash-chained ledger's status. */
function ImpactBand({ data }: { data: LandingData }) {
  const { t } = useTranslation();
  const { summary, claimsSummary, ledger } = data;
  const failed = summary.state === "error" && ledger.state === "error";
  return (
    <section className="cs-landing__impact" id="impact" aria-labelledby="impact-title">
      <div className="cs-landing__impact-inner">
        <p className="cs-eyebrow">{t("landing.impact.eyebrow")}</p>
        <h2 className="cs-landing__h2" id="impact-title">
          {t("landing.impact.title")}
        </h2>
        {failed ? (
          <SectionError what={t("landing.impact.eyebrow")} onRetry={data.retry} />
        ) : (
          <dl className="cs-landing__counters">
            <Counter
              state={summary.state}
              label={t("landing.impact.decisions")}
              value={summary.state === "ready" ? summary.value.total_scores.toLocaleString("en-IN") : ""}
              note={t("landing.impact.decisionsNote")}
              Icon={Gauge}
            />
            <Counter
              state={claimsSummary.state}
              label={t("landing.impact.claims")}
              value={claimsSummary.state === "ready"
                ? t("landing.impact.claimsValue", { verified: claimsSummary.value.verified, total: claimsSummary.value.total })
                : ""}
              note={claimsSummary.state === "ready" ? t("landing.impact.claimsNote", { source: claimsSummary.value.source }) : ""}
              Icon={BadgeCheck}
            />
            <Counter
              state={ledger.state}
              label={t("landing.impact.ledger")}
              value={ledger.state === "ready" ? (ledger.value.valid ? t("landing.impact.ledgerOk") : t("landing.impact.ledgerBroken")) : ""}
              note={ledger.state === "ready"
                ? ledger.value.valid
                  ? t("landing.impact.ledgerNote", { n: ledger.value.rows.toLocaleString("en-IN"), chains: ledger.value.chains })
                  : t("landing.impact.ledgerBrokenNote")
                : ""}
              Icon={ShieldCheck}
              tone={ledger.state === "ready" && !ledger.value.valid ? "warn" : undefined}
            />
          </dl>
        )}
      </div>
    </section>
  );
}

function Counter({
  state,
  label,
  value,
  note,
  Icon,
  tone,
}: {
  state: Loadable<unknown>["state"];
  label: string;
  value: string;
  note: string;
  Icon: typeof Gauge;
  tone?: "warn";
}) {
  return (
    <div className="cs-landing__counter" data-state={state} data-tone={tone}>
      <dt>
        <Icon aria-hidden="true" focusable="false" size={20} />
        {label}
      </dt>
      <dd className="cs-landing__counter-value">{state === "ready" ? value : state === "loading" ? <Skeleton width={96} height={32} /> : "—"}</dd>
      <dd className="cs-landing__counter-note">{state === "ready" ? note : " "}</dd>
    </div>
  );
}
