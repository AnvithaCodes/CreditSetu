import { useEffect, useMemo, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { ArrowRight, Calculator, FileText, Gauge, PlayCircle, RotateCcw, Smartphone, UserCheck } from "lucide-react";
import { useDemo } from "../demo/DemoTour";
import { useAuth } from "../auth";
import type { ClaimRow, ConstellationPoint, ModelCard } from "../api";
import { BandGauge, Button, Pill, Skeleton, SyntheticStrip, VerdictChip } from "../components/ui";
import { SetuMark } from "../design/logo";
import { AuroraBackdrop } from "../brand/AuroraBackdrop";
import { HeroShowcase } from "../brand/HeroShowcase";
import { FAIRNESS_SECTION, useLandingData, type Loadable } from "../landing/useLandingData";
import { VERDICT_LABEL, VERDICT_SUMMARY, verdictFor } from "../lib/dashboard";
import { estimateRange } from "../lib/stats";
import { m, MOTION, presets, Stagger } from "../motion";
import { prefetchRoutes } from "../routes";
import { roleHome } from "../navigation";
import { useTheme } from "../theme";

const SECTIONS = [
  { id: "problem", label: "The problem" },
  { id: "how", label: "How it scores" },
  { id: "uncertainty", label: "Uncertainty" },
  { id: "fairness", label: "Fairness" },
] as const;

/**
 * Public landing ("/" when signed out). Night-first. The hero is the Setu Constellation drawn
 * from the live similarity map, with the live strip under it; five sections follow. Every
 * figure on the page comes from an API response or a registered claim.
 */
export function LandingPage() {
  const { session } = useAuth();
  const { theme } = useTheme();
  const demo = useDemo();
  const data = useLandingData();
  useEffect(() => prefetchRoutes(), []);
  if (session) return <Navigate to={roleHome(session.role)} replace />;

  const points = data.constellation.state === "ready" ? data.constellation.value.points : null;

  return (
    <div className="cs-landing">
      <SyntheticStrip className="cs-demo-strip cs-landing__strip" icon={false}>
        Demo: synthetic data
      </SyntheticStrip>

      <header className="cs-landing__bar">
        <Link className="cs-landing__brand" to="/" aria-label="CreditSetu home">
          <SetuMark size={36} variant={theme === "night" ? "dark" : "light"} title="CreditSetu" />
          <span className="cs-brand__name">CreditSetu</span>
        </Link>
        <nav className="cs-landing__nav" aria-label="Sections">
          {SECTIONS.map((section) => (
            <a key={section.id} href={`#${section.id}`}>
              {section.label}
            </a>
          ))}
        </nav>
        <Link className="cs-btn cs-btn--secondary cs-btn--sm" to="/login">
          Sign in
        </Link>
      </header>

      <main id="main">
        <section className="cs-landing__hero" aria-labelledby="landing-headline">
          <AuroraBackdrop />
          <div className="cs-landing__hero-inner">
            <div className="cs-landing__hero-copy">
            <p className="cs-eyebrow">Explainable credit for thin-file borrowers</p>
            <h1 className="cs-landing__headline" id="landing-headline">
              Credit decisions you can understand.
            </h1>
            <p className="cs-landing__sub">
              A bridge from everyday signals to a fair, explained decision: an honest range instead of
              one number, the reasons in plain words, and a person in the loop.
            </p>
            <div className="cs-landing__ctas">
              <Link className="cs-btn cs-btn--primary" to="/staff?demo=1">
                Try the demo
                <ArrowRight aria-hidden="true" focusable="false" size={18} />
              </Link>
              <Button variant="secondary" onClick={demo.start} data-tour-start="landing">
                <PlayCircle aria-hidden="true" focusable="false" size={18} />
                Run the 90-second demo
              </Button>
            </div>
            <p className="cs-landing__caption">
              The card is a sample Credit Passport, scored live by the served model from a synthetic
              applicant: a 95% range, never one exact number. A real passport adds a code anyone can verify.
            </p>
            </div>
            <HeroShowcase data={data} className="cs-landing__showcase" />
          </div>
        </section>

        <ProblemSection card={data.card} onRetry={data.retry} />
        <HowSection card={data.card} />
        <UncertaintySection card={data.card} points={points} onRetry={data.retry} />
        <FairnessSection claims={data.claims} onRetry={data.retry} />

        <section className="cs-landing__section cs-landing__cta" id="demo" aria-labelledby="demo-title">
          <h2 className="cs-landing__h2" id="demo-title">
            Try the demo
          </h2>
          <p className="cs-landing__lede">
            Sign in as a seeded demo applicant, loan officer or researcher, or create your own applicant
            account. Each sees only their own workspace. Every applicant here is synthetic.
          </p>
          <div className="cs-landing__ctas">
            <Link className="cs-btn cs-btn--primary" to="/staff?demo=1">
              Try demo users
              <ArrowRight aria-hidden="true" focusable="false" size={18} />
            </Link>
            <Button variant="secondary" onClick={demo.start}>
              <PlayCircle aria-hidden="true" focusable="false" size={18} />
              Run the 90-second demo
            </Button>
          </div>
        </section>
      </main>

      <footer className="cs-landing__footer">
        <p>CreditSetu · a research prototype on synthetic data. Not a lending service.</p>
      </footer>
    </div>
  );
}

function SectionError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div className="cs-landing__error" role="status">
      <p>{what} could not be loaded.</p>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        <RotateCcw aria-hidden="true" focusable="false" size={16} />
        Try again
      </Button>
    </div>
  );
}

/* --------------------------------------------------------------- 1. The thin-file problem */
function ProblemSection({ card, onRetry }: { card: Loadable<ModelCard>; onRetry: () => void }) {
  return (
    <section className="cs-landing__section" id="problem" aria-labelledby="problem-title">
      <p className="cs-eyebrow">1 · The thin-file problem</p>
      <h2 className="cs-landing__h2" id="problem-title">
        No credit history is not the same as high risk.
      </h2>
      <div className="cs-landing__split">
        <p className="cs-landing__lede">
          A bureau score needs a borrowing record. A shopkeeper who has always paid in cash, or someone
          borrowing for the first time, has none, so the usual answer is no. Not because they are risky:
          because they are invisible to the model.
        </p>
        <div className="cs-landing__panel">
          {card.state === "ready" ? (
            <>
              <p className="cs-landing__panel-title">
                CreditSetu reads {modelSignals(card.value).length} everyday signals instead
              </p>
              <ul className="cs-landing__signals">
                {modelSignals(card.value).map((feature) => (
                  <li key={feature.feature}>
                    <Pill>{feature.label}</Pill>
                  </li>
                ))}
              </ul>
              <p className="cs-landing__fine">
                Trained on {card.value.test_metrics.n_train.toLocaleString("en-IN")} synthetic applicants.
              </p>
            </>
          ) : card.state === "loading" ? (
            <Skeleton height={168} />
          ) : (
            <SectionError what="The model's signals" onRetry={onRetry} />
          )}
        </div>
      </div>
    </section>
  );
}

/** The model's own inputs (the card also describes fields the model does not use, e.g. age). */
function modelSignals(card: ModelCard) {
  return card.features.filter((feature) => card.model.features.includes(feature.feature));
}

/** "XGBoost (monotone-constrained, regularised)" -> "XGBoost": the landing keeps it short. */
function short(text: string): string {
  return text.split(" (")[0].split(",")[0].trim();
}

/* ------------------------------------------------------------ 2. How the bridge scores */
function HowSection({ card }: { card: Loadable<ModelCard> }) {
  const model = card.state === "ready" ? card.value.model : null;
  const steps = [
    {
      Icon: Smartphone,
      title: "Everyday signals",
      text:
        card.state === "ready"
          ? `${modelSignals(card.value).length} signals from recharges, payments, stock and the loan asked for.`
          : "Signals from recharges, payments, stock and the loan asked for.",
    },
    {
      Icon: Calculator,
      title: "A calibrated model",
      text: model
        ? `${short(model.family)}, calibrated with ${short(model.calibration)} so its estimates mean what they say.`
        : "Calibrated so its estimates mean what they say.",
    },
    { Icon: Gauge, title: "An honest range", text: "A 95% range from similar past cases. Never one exact number." },
    { Icon: FileText, title: "Plain reasons", text: "What helped, what held it back, and what would improve it." },
    { Icon: UserCheck, title: "A person decides", text: "Anything close to a policy line goes to a loan officer." },
  ];
  return (
    <section className="cs-landing__section" id="how" aria-labelledby="how-title">
      <p className="cs-eyebrow">2 · How the bridge scores</p>
      <h2 className="cs-landing__h2" id="how-title">
        From signals to a decision a person can check.
      </h2>
      <div className="cs-flow">
        <m.span
          className="cs-flow__rail"
          aria-hidden="true"
          initial={{ scaleX: 0 }}
          whileInView={{ scaleX: 1 }}
          viewport={{ once: true, amount: 0.4 }}
          transition={{ duration: (MOTION.slow - 20) / 1000, ease: presets.ease.out }}
        />
        <Stagger as="ol" className="cs-flow__steps" count={steps.length} inView>
          {steps.map(({ Icon, title, text }, index) => (
            <Stagger.Item as="li" className="cs-flow__step" key={title}>
              <span className="cs-flow__icon" aria-hidden="true">
                <Icon focusable="false" size={20} />
              </span>
              <span className="cs-flow__num">{index + 1}</span>
              <h3 className="cs-flow__title">{title}</h3>
              <p className="cs-flow__text">{text}</p>
            </Stagger.Item>
          ))}
        </Stagger>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------ 3. Honest uncertainty */
function UncertaintySection({
  card,
  points,
  onRetry,
}: {
  card: Loadable<ModelCard>;
  points: ConstellationPoint[] | null;
  onRetry: () => void;
}) {
  // Real sampled applicants, ordered by estimate: the slider walks along them.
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

  return (
    <section className="cs-landing__section" id="uncertainty" aria-labelledby="uncertainty-title">
      <p className="cs-eyebrow">3 · Honest uncertainty</p>
      <h2 className="cs-landing__h2" id="uncertainty-title">
        When it is too close to call, it says so.
      </h2>
      <div className="cs-landing__split">
        <div className="cs-landing__copy">
          <p className="cs-landing__lede">
            Nobody can know one exact number for a person. CreditSetu shows where the estimate most
            plausibly sits, and when that range crosses a policy line, no verdict is shown: an officer
            reviews it.
          </p>
          {ready ? (
            <div className="cs-landing__demo-controls">
              <label className="cs-slider__label" htmlFor="landing-demo">
                Walk through the {sorted.length} sampled applicants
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
                  Show a too-close-to-call case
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
                  label="Repayment likelihood"
                  explain
                  intro={false}
                />
                <p className="cs-landing__verdict" role="status">
                  <Pill>{VERDICT_LABEL[verdict]}</Pill>
                  <span>{VERDICT_SUMMARY[verdict]}</span>
                </p>
              </>
            ) : (
              <p className="cs-landing__fine">No reliable range for this applicant: too few similar cases.</p>
            )
          ) : card.state === "error" ? (
            <SectionError what="The live gauge" onRetry={onRetry} />
          ) : (
            <Skeleton height={320} />
          )}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------ 4. Fairness audit teaser */
function FairnessSection({
  claims,
  onRetry,
}: {
  claims: Loadable<{ source: string; rows: ClaimRow[] }>;
  onRetry: () => void;
}) {
  const audit = claims.state === "ready" ? claims.value.rows.filter((row) => row.section === FAIRNESS_SECTION) : [];
  return (
    <section className="cs-landing__section" id="fairness" aria-labelledby="fairness-title">
      <p className="cs-eyebrow">4 · Fairness audit</p>
      <h2 className="cs-landing__h2" id="fairness-title">
        Checked for fairness, and the checks are published.
      </h2>
      <p className="cs-landing__lede">
        Every published sentence has an executable check against the stored results. These are the
        fairness-audit claims, re-checked just now.
        {claims.state === "ready" && claims.value.source === "quick" ? " (Quick run, under-powered.)" : ""}
      </p>
      {claims.state === "ready" ? (
        audit.length ? (
          <Stagger as="ul" className="cs-landing__claims" count={audit.length} inView>
            {audit.map((row) => (
              <Stagger.Item as="li" className="cs-landing__claim" key={row.id}>
                <div className="cs-landing__claim-head">
                  <span className="cs-mono">{row.id}</span>
                  <VerdictChip kind="claim" status={row.status} />
                </div>
                <p className="cs-landing__claim-text">{row.statement}</p>
                <p className="cs-landing__fine">{row.evidence}</p>
              </Stagger.Item>
            ))}
          </Stagger>
        ) : (
          <p className="cs-landing__fine">No fairness-audit claims are registered in this run.</p>
        )
      ) : claims.state === "loading" ? (
        <Skeleton height={180} />
      ) : (
        <SectionError what="The fairness claims" onRetry={onRetry} />
      )}
      <Link className="cs-link" to="/staff?demo=1">
        Open the transparency centre
        <ArrowRight aria-hidden="true" focusable="false" size={16} />
      </Link>
    </section>
  );
}
