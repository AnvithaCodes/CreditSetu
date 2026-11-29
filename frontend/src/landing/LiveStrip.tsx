import { Activity, RotateCcw, Scale, Timer } from "lucide-react";
import type { ClaimRow, PublicSummary } from "../api";
import { NumberTicker, type LiveStatus } from "../motion";
import { fairnessChecks, formatDecisionTime, type Loadable } from "./useLandingData";

const LIVE_TEXT: Record<LiveStatus, string> = {
  connecting: "Connecting…",
  live: "Live",
  polling: "Updating every 5 s",
  offline: "Offline · last update",
};

export interface LiveStripProps {
  summary: Loadable<Pick<PublicSummary, "total_scores" | "median_decision_hours">>;
  claims: Loadable<{ source: string; rows: ClaimRow[] }>;
  live: LiveStatus;
  onRetry: () => void;
  className?: string;
  /** "row": one bordered strip. "chips": three floating glass chips with icon badges. */
  variant?: "row" | "chips";
}

/**
 * Three live figures under the hero, all from the API: decisions scored and median time to
 * decision (/api/public/summary, refreshed by the public decision stream) and fairness checks
 * passing (the registered fairness-audit claims). Fixed-size cells, so nothing shifts when
 * the numbers land.
 */
export function LiveStrip({ summary, claims, live, onRetry, className, variant = "row" }: LiveStripProps) {
  const icon = (Icon: typeof Activity) =>
    variant === "chips" ? (
      <span className="cs-livestrip__icon" aria-hidden="true">
        <Icon focusable="false" size={16} />
      </span>
    ) : null;
  const checks = claims.state === "ready" ? fairnessChecks(claims.value.rows) : null;
  const median = summary.state === "ready" ? summary.value.median_decision_hours : null;

  return (
    <section className={`cs-livestrip cs-livestrip--${variant} ${className ?? ""}`.trim()} aria-label="Live figures">
      <dl className="cs-livestrip__grid">
        <div className="cs-livestrip__cell">
          <dt>
            {icon(Activity)}
            Decisions scored
          </dt>
          <dd>
            {summary.state === "ready" ? (
              <NumberTicker value={summary.value.total_scores} format={(v) => Math.round(v).toLocaleString("en-IN")} />
            ) : summary.state === "loading" ? (
              <span className="cs-livestrip__wait" role="status" aria-label="Loading" />
            ) : (
              "—"
            )}
          </dd>
        </div>
        <div className="cs-livestrip__cell">
          <dt>
            {icon(Timer)}
            Median time to decision
          </dt>
          <dd>
            {median != null ? (
              <NumberTicker value={median} format={formatDecisionTime} />
            ) : summary.state === "loading" ? (
              <span className="cs-livestrip__wait" role="status" aria-label="Loading" />
            ) : (
              <span className="cs-livestrip__none">No decisions yet</span>
            )}
          </dd>
        </div>
        <div className="cs-livestrip__cell">
          <dt>
            {icon(Scale)}
            Fairness checks passing
          </dt>
          <dd>
            {checks ? (
              <>
                <NumberTicker value={checks.passing} />
                <span className="cs-livestrip__of">/ {checks.total}</span>
              </>
            ) : claims.state === "loading" ? (
              <span className="cs-livestrip__wait" role="status" aria-label="Loading" />
            ) : (
              "—"
            )}
          </dd>
        </div>
      </dl>
      <div className="cs-livestrip__foot">
        <span className={`cs-live cs-live--${live}`} data-live={live}>
          <span className="cs-live__dot" aria-hidden="true" />
          {LIVE_TEXT[live]}
        </span>
        {summary.state === "error" ? (
          <button type="button" className="cs-link cs-livestrip__retry" onClick={onRetry}>
            <RotateCcw aria-hidden="true" focusable="false" size={14} />
            Figures unavailable · try again
          </button>
        ) : (
          <span className="cs-livestrip__note">Synthetic demo data</span>
        )}
      </div>
    </section>
  );
}
