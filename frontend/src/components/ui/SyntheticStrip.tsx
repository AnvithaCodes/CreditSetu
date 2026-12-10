import { useSyncExternalStore } from "react";
import { Database } from "lucide-react";
import { getDemoStatus, subscribeDemoStatus } from "../../demo/offline";
import type { ReactNode } from "react";
import { Pictogram } from "../../design/pictograms";

export interface SyntheticStripProps {
  children?: ReactNode;
  className?: string;
  /** The shell strip is text-only; the gallery version keeps the shield. */
  icon?: boolean;
}

/** A 36px strip that marks synthetic data wherever it appears. */
export function SyntheticStrip({
  children = "Synthetic data · research prototype · no real applicant records",
  className = "",
  icon = true,
}: SyntheticStripProps) {
  // On the offline demo data the "Demo data" badge docks here, in the strip under the top bar,
  // instead of floating over the page (DemoDataBadge hides its floating copy while a strip shows).
  const { fixtures, recordedAt } = useSyncExternalStore(subscribeDemoStatus, getDemoStatus, getDemoStatus);
  return (
    <div className={["cs-synthetic", fixtures ? "cs-synthetic--offline" : "", className].filter(Boolean).join(" ")} role="note">
      {icon ? <Pictogram name="shield" size={16} /> : null}
      <span className="cs-synthetic__text">{children}</span>
      {fixtures ? (
        <span className="cs-offline cs-offline--docked" data-offline="true"
          title={`The server could not be reached, so the app shows recorded demo data${recordedAt ? ` (recorded ${recordedAt.slice(0, 10)})` : ""}. Changes are not saved.`}>
          <Database aria-hidden="true" focusable="false" size={12} />
          Demo data
        </span>
      ) : null}
    </div>
  );
}
