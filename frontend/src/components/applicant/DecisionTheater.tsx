import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SkipForward } from "lucide-react";
import type { ModelCard, ScoreResponse } from "../../api";
import { factorPictogram, featureLabel, reasonText, VERDICT_SUMMARY, verdictFor } from "../../lib/dashboard";
import { estimateRange } from "../../lib/stats";
import { m, MOTION, presets, SPRING, useReducedMotionSafe } from "../../motion";
import { Button, FactorChip } from "../ui";

const W = 760;
const H = 300;
const NODE_X = 214;
const BRIDGE_FROM = { x: 250, y: 150 };
const BRIDGE_TO = { x: 586, y: 150 };
const BRIDGE_TOP = 26;
const STRIP = { x: 604, y: 30, w: 34, h: 240 };
const DOMAIN: [number, number] = [0.55, 0.95];
const PLANKS = 15;

/** The 4 beats share the hero budget: each one gets a quarter of --motion-hero. */
const BEAT = MOTION.hero / 4 / 1000;

function key(scoreId: number | null | undefined) {
  return `creditsetu-theater-${scoreId ?? "x"}`;
}

/** Once per session per decision; never under reduced motion. */
function alreadyPlayed(scoreId: number | null | undefined): boolean {
  try {
    return sessionStorage.getItem(key(scoreId)) === "1";
  } catch {
    return true;
  }
}

/** Point on the bridge arch (quadratic) at t in [0, 1]. */
function arch(t: number) {
  const cx = (BRIDGE_FROM.x + BRIDGE_TO.x) / 2;
  const u = 1 - t;
  return {
    x: u * u * BRIDGE_FROM.x + 2 * u * t * cx + t * t * BRIDGE_TO.x,
    y: u * u * BRIDGE_FROM.y + 2 * u * t * BRIDGE_TOP + t * t * BRIDGE_TO.y,
  };
}

/** Probability -> y on the band strip (DOMAIN, bottom to top). */
function stripY(p: number) {
  const v = Math.min(DOMAIN[1], Math.max(DOMAIN[0], p));
  return STRIP.y + STRIP.h - ((v - DOMAIN[0]) / (DOMAIN[1] - DOMAIN[0])) * STRIP.h;
}

/**
 * Decision Theater: how this decision was made, in four beats inside the hero budget
 * (--motion-hero), driven only by the recorded /score response:
 *   1) the model's signals gather as nodes (size = share of the explanation),
 *   2) the bridge arch builds plank by plank,
 *   3) the 95% range band grows from the estimate and the marker settles inside it,
 *   4) the reasons flow out as FactorChips.
 * Skippable; plays once per session per decision; static afterwards and under reduced
 * motion. Transform and opacity only.
 */
export function DecisionTheater({ score, card }: { score: ScoreResponse; card: ModelCard }) {
  const { t } = useTranslation();
  const reduced = useReducedMotionSafe();
  // "pending": waiting to be seen (the theater sits below the gauge); it plays once it scrolls
  // into view, so the one showing per session is never spent off-screen.
  const [phase, setPhase] = useState<"pending" | "playing" | "static">(() =>
    reduced || alreadyPlayed(score.score_id) ? "static" : "pending",
  );
  const play = phase !== "static";
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    if (phase !== "pending") return;
    const el = root.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setPhase("playing");
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setPhase("playing");
      },
      { threshold: 0.35 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [phase]);
  const setPlay = (value: boolean) => setPhase(value ? "playing" : "static");

  useEffect(() => {
    if (phase !== "playing") return;
    try {
      sessionStorage.setItem(key(score.score_id), "1");
    } catch {
      /* storage unavailable: it plays again next time, which is harmless */
    }
    const done = window.setTimeout(() => setPhase("static"), MOTION.hero + 120);
    return () => window.clearTimeout(done);
  }, [phase, score.score_id]);

  const contributions = score.explanation?.contributions ?? [];
  const signals = useMemo(() => {
    const features = card.model.features;
    return features.map((feature, i) => {
      const c = contributions.find((x) => x.feature === feature);
      const info = card.features.find((f) => f.feature === feature);
      return {
        feature,
        label: featureLabel(feature, info?.label ?? feature),
        effect: c?.effect ?? null,
        r: 6 + Math.round((c?.share ?? 0) * 18),
        y: 40 + (i * (H - 80)) / Math.max(1, features.length - 1),
      };
    });
  }, [card, contributions]);

  const range = estimateRange(card.reliability.bins, score.probability);
  const verdict = verdictFor(range, score.thresholds);
  const chips = [...contributions].sort((a, b) => b.share - a.share).slice(0, 4);
  const planks = Array.from({ length: PLANKS }, (_, i) => arch((i + 0.5) / PLANKS));

  // Beat timing (seconds). Static mode: no delays, no initial state.
  // Every beat ends inside its quarter: the last chip lands by ~1.17s of the 1.2s budget.
  const at = (beat: number, offset = 0, length = 0.9) =>
    phase === "playing" ? { delay: beat * BEAT + offset, duration: BEAT * length, ease: presets.ease.out } : { duration: 0 };
  /** Hidden until seen; then it animates (playing) or simply is (static). */
  const reveal = <T,>(hidden: T, shown: T) => ({
    initial: phase === "static" ? (false as const) : hidden,
    animate: phase === "pending" ? hidden : shown,
  });

  const zoneY = (lo: number, hi: number) => ({ y: stripY(hi), height: Math.max(0, stripY(lo) - stripY(hi)) });
  const summary = range
    ? t("theater.summary", { n: signals.length, low: Math.round(range.low * 100), high: Math.round(range.high * 100), verdict: VERDICT_SUMMARY[verdict] })
    : t("theater.summaryNoRange", { n: signals.length });

  return (
    <section className="cs-theater" aria-labelledby="theater-title" data-theater={phase} ref={root}>
      <div className="cs-theater__head">
        <div>
          <h2 className="cs-tile__title" id="theater-title">
            {t("theater.title")}
          </h2>
          <p className="cs-theater__lede">{t("theater.lede")}</p>
        </div>
        {play ? (
          <Button variant="ghost" size="sm" onClick={() => setPlay(false)}>
            <SkipForward aria-hidden="true" focusable="false" size={16} />
            {t("theater.skip")}
          </Button>
        ) : null}
      </div>

      <p className="cs-sr-only">{summary}</p>
      <svg className="cs-theater__svg" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" key={phase === "static" ? "static" : "play"}>
        <text className="cs-theater__caption" x={NODE_X} y={16} textAnchor="middle">
          {t("theater.beatSignals")}
        </text>
        <text className="cs-theater__caption" x={(BRIDGE_FROM.x + BRIDGE_TO.x) / 2} y={BRIDGE_TOP + 52} textAnchor="middle">
          {t("theater.beatModel")}
        </text>

        {/* 1. Signals gather */}
        {signals.map((s, i) => (
          <m.g
            key={s.feature}
            {...reveal({ opacity: 0, x: -40 + (i % 2) * 24, y: (i - 3) * 14 }, { opacity: 1, x: 0, y: 0 })}
            transition={at(0, i * 0.02)}
          >
            <line className="cs-theater__wire" x1={NODE_X} y1={s.y} x2={BRIDGE_FROM.x} y2={BRIDGE_FROM.y} />
            <circle
              className={`cs-theater__node ${s.effect === "raises" ? "cs-theater__node--helps" : s.effect === "lowers" ? "cs-theater__node--holds" : ""}`.trim()}
              cx={NODE_X}
              cy={s.y}
              r={s.r}
            />
            <text className="cs-theater__label" x={NODE_X - s.r - 8} y={s.y + 4} textAnchor="end">
              {s.label}
            </text>
          </m.g>
        ))}

        {/* 2. The bridge builds */}
        <m.path
          className="cs-theater__deck"
          d={`M${BRIDGE_FROM.x} ${BRIDGE_FROM.y} H${BRIDGE_TO.x}`}
          {...reveal({ opacity: 0 }, { opacity: 1 })}
          transition={at(1)}
        />
        {planks.map((p, i) => (
          <m.rect
            key={i}
            className="cs-theater__plank"
            x={p.x - 5}
            y={p.y - 3}
            width={10}
            height={6}
            rx={2}
            {...reveal({ opacity: 0, y: 10 }, { opacity: 1, y: 0 })}
            transition={at(1, (i / PLANKS) * BEAT * 0.7)}
          />
        ))}

        {/* 3. The range band grows from the estimate; the marker settles */}
        <rect className="cs-theater__zone cs-theater__zone--reject" x={STRIP.x} width={STRIP.w} {...zoneY(DOMAIN[0], score.thresholds.refer)} />
        <rect className="cs-theater__zone cs-theater__zone--refer" x={STRIP.x} width={STRIP.w} {...zoneY(score.thresholds.refer, score.thresholds.approve)} />
        <rect className="cs-theater__zone cs-theater__zone--approve" x={STRIP.x} width={STRIP.w} {...zoneY(score.thresholds.approve, DOMAIN[1])} />
        {range ? (
          <>
            <m.rect
              className="cs-theater__range"
              x={STRIP.x - 6}
              width={STRIP.w + 12}
              rx={6}
              {...zoneY(range.low, range.high)}
              style={{ transformBox: "fill-box", transformOrigin: "center" }}
              {...reveal({ scaleY: 0.04, opacity: 0 }, { scaleY: 1, opacity: 1 })}
              transition={at(2)}
            />
            <m.g
              {...reveal({ y: -60, opacity: 0 }, { y: 0, opacity: 1 })}
              transition={phase === "playing" ? { delay: 2 * BEAT + 0.05, type: "spring", ...SPRING.snappy } : { duration: 0 }}
            >
              <path
                className="cs-theater__marker"
                d={`M${STRIP.x - 14} ${stripY(range.estimate) - 6} L${STRIP.x - 4} ${stripY(range.estimate)} L${STRIP.x - 14} ${stripY(range.estimate) + 6} Z`}
              />
            </m.g>
            <m.text
              className="cs-theater__range-label"
              x={STRIP.x + STRIP.w + 12}
              y={(stripY(range.high) + stripY(range.low)) / 2 + 5}
              {...reveal({ opacity: 0 }, { opacity: 1 })}
              transition={at(2, BEAT * 0.4)}
            >
              {`${Math.round(range.low * 100)}–${Math.round(range.high * 100)}%`}
            </m.text>
          </>
        ) : null}
        <text className="cs-theater__caption" x={STRIP.x + STRIP.w / 2} y={STRIP.y + STRIP.h + 22} textAnchor="middle">
          {t("theater.beatRange")}
        </text>
      </svg>

      {/* 4. Reasons flow out */}
      <div className="cs-theater__chips">
        {chips.map((c, i) => (
          <m.div
            key={c.feature}
            {...reveal({ opacity: 0, y: 8 }, { opacity: 1, y: 0 })}
            transition={at(3, i * 0.03, 0.6)}
          >
            <FactorChip pictogram={factorPictogram(c.feature)} direction={c.effect === "raises" ? "helps" : "holds-back"}>
              {reasonText(c)}
            </FactorChip>
          </m.div>
        ))}
      </div>
    </section>
  );
}
