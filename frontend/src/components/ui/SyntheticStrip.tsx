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
  return (
    <div className={["cs-synthetic", className].filter(Boolean).join(" ")} role="note">
      {icon ? <Pictogram name="shield" size={16} /> : null}
      <span>{children}</span>
    </div>
  );
}
