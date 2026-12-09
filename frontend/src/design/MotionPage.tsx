import { AnimatePresence, m } from "../motion";
import { RotateCcw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { LayoutFeatures } from "../motion/SharedElement";
import { Button, Card, Toast } from "../components/ui";
import {
  BUDGET,
  ChartReveal,
  DISTANCE,
  MOTION,
  NumberTicker,
  PRESETS,
  PRESS_SCALE,
  presets,
  SPRING,
  Stagger,
  useReducedMotionSafe,
} from "../motion";

/**
 * /design/motion: every motion preset and component, each with a Replay button. Values come
 * from src/motion/tokens.ts (mirrored from tokens.css). Gallery sample values only -- this is
 * the design system page, not product data. With reduced motion on (OS, the Accessibility
 * popover, or ?motion=off) every replay is an instant change, which is the point.
 */
export function MotionPage() {
  const reduced = useReducedMotionSafe();
  return (
    <div className="cs-page cs-motion-page">
      <header className="cs-page__head">
        <div>
          <p className="cs-eyebrow">Design system · Motion</p>
          <h1>Motion presets</h1>
          <p className="cs-lede">
            Every preset with a replay button. Only transform and opacity move; UI motion stays under{" "}
            {BUDGET.ui}ms, chart draw-in under {BUDGET.chart}ms, the hero under {BUDGET.hero}ms.
          </p>
          <p className="cs-motion-page__state" role="status">
            {reduced
              ? "Reduced motion is on: every replay is an instant change."
              : "Motion is on. Turn on Reduce motion in the Accessibility menu to compare."}
          </p>
        </div>
        <Link className="cs-btn cs-btn--secondary" to="/design">
          Back to the design system
        </Link>
      </header>

      <section className="cs-motion-grid" aria-label="Presets">
        {PRESETS.map((preset) => (
          <Demo key={preset.name} title={preset.name} note={preset.use}>
            {(run) => (
              <AnimatePresence mode="wait">
                <m.div
                  key={run}
                  className="cs-motion-swatch"
                  variants={preset.variants}
                  initial="hidden"
                  animate="shown"
                  exit="exit"
                />
              </AnimatePresence>
            )}
          </Demo>
        ))}

        <Demo title="Stagger" note="siblings finish inside 400ms">
          {(run) => (
            <Stagger key={run} className="cs-motion-row" count={5}>
              {[0, 1, 2, 3, 4].map((i) => (
                <Stagger.Item key={i} className="cs-motion-dot" />
              ))}
            </Stagger>
          )}
        </Demo>

        <Demo title="NumberTicker" note="ends on the exact value">
          {(run) => <NumberTicker className="cs-motion-number" value={[128, 512, 64, 1024][run % 4]} />}
        </Demo>

        <Demo title="ChartReveal" note={`curtain draw-in, ${MOTION.chart}ms, then settled`}>
          {(run) => (
            <ChartReveal replayKey={run} surface="var(--surface-2)">
              <svg viewBox="0 0 200 60" className="cs-motion-chart" aria-hidden="true">
                <polyline points="0,50 40,38 80,42 120,20 160,26 200,8" />
              </svg>
            </ChartReveal>
          )}
        </Demo>

        <Demo title="Toast component" note="snappy spring in, fade out">
          {(run) => (
            <AnimatePresence mode="wait">
              <Toast key={run} tone="info" title="Saved">
                Your settings were saved.
              </Toast>
            </AnimatePresence>
          )}
        </Demo>

        <Demo title="sharedLayout" note={`shared element hop, ${MOTION.shared}ms`}>
          {(run) => (
            <div className={`cs-motion-track ${run % 2 ? "cs-motion-track--end" : ""}`}>
              <LayoutFeatures>
                <m.div layout="position" transition={presets.sharedLayout} className="cs-motion-dot cs-motion-dot--lg" />
              </LayoutFeatures>
            </div>
          )}
        </Demo>

        <Demo title="press · hover · focus" note={`press scale ${PRESS_SCALE}, ring fades in`}>
          {() => (
            <div className="cs-motion-row">
              <Button>Press me</Button>
              <Button variant="secondary">Tab to me</Button>
            </div>
          )}
        </Demo>
      </section>

      <Card title="Tokens">
        {/* A scroll container must be reachable by keyboard (axe scrollable-region-focusable). */}
        <div className="cs-table-wrap" role="region" aria-label="Motion tokens" tabIndex={0}>
          <table className="cs-table">
            <caption className="cs-sr-only">Motion tokens</caption>
            <tbody>
              {Object.entries(MOTION).map(([name, ms]) => (
                <tr key={name}>
                  <th scope="row" className="cs-mono">--motion-{name}</th>
                  <td className="cs-table__num">{ms}ms</td>
                </tr>
              ))}
              <tr>
                <th scope="row" className="cs-mono">--motion-rise / --motion-lift</th>
                <td className="cs-table__num">
                  {DISTANCE.rise}px / {DISTANCE.lift}px
                </td>
              </tr>
              {Object.entries(SPRING).map(([name, spring]) => (
                <tr key={name}>
                  <th scope="row" className="cs-mono">--spring-{name}-*</th>
                  <td className="cs-table__num">
                    stiffness {spring.stiffness} · damping {spring.damping}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function Demo({ title, note, children }: { title: string; note: string; children: (run: number) => ReactNode }) {
  const [run, setRun] = useState(0);
  return (
    <article className="cs-card cs-motion-demo" aria-label={`${title} preset`}>
      <div className="cs-motion-demo__head">
        <div>
          <h2 className="cs-motion-demo__title cs-mono">{title}</h2>
          <p className="cs-caption">{note}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setRun((value) => value + 1)} aria-label={`Replay ${title}`}>
          <RotateCcw aria-hidden="true" focusable="false" size={15} />
          Replay
        </Button>
      </div>
      <div className="cs-motion-demo__stage">{children(run)}</div>
    </article>
  );
}
