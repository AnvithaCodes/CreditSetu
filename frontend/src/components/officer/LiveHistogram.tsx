import { pct, type PortfolioSummary } from "../../api";

/** Band histogram whose bars grow and shrink (scaleY only) as decisions stream in. */
export function LiveHistogram({ summary, compact = false }: { summary: PortfolioSummary; compact?: boolean }) {
  const max = Math.max(1, ...summary.bands.map((b) => b.count));
  const fill = (lo: number, hi: number) =>
    hi <= summary.thresholds.refer ? "reject" : lo >= summary.thresholds.approve ? "approve" : "refer";
  return (
    <figure className={`cs-livehist cs-histogram ${compact ? "cs-livehist--compact" : ""}`.trim()} data-total={summary.total_applicants}>
      <div className="cs-livehist__plot" aria-hidden="true">
        {summary.bands.map((band) => (
          <div className="cs-livehist__col" key={band.label} data-band={band.label} data-count={band.count}>
            <span className="cs-livehist__count">{band.count}</span>
            <span className="cs-livehist__track">
              <span
                className={`cs-livehist__bar cs-livehist__bar--${fill(band.lo, band.hi)}`}
                style={{ transform: `scaleY(${band.count / max})` }}
              />
            </span>
            <span className="cs-livehist__tick">{band.lo.toFixed(1)}</span>
          </div>
        ))}
      </div>
      <ul className="cs-sr-only">
        {summary.bands.map((band) => (
          <li key={band.label}>
            {band.label}: {band.count} case{band.count === 1 ? "" : "s"}
          </li>
        ))}
      </ul>
      <figcaption className="cs-caption">
        Latest calibrated P(repay) per applicant · approve at {pct(summary.thresholds.approve)}, refer down to{" "}
        {pct(summary.thresholds.refer)}
      </figcaption>
    </figure>
  );
}

