import { AlertTriangle } from "lucide-react";
import type { ResearchSource } from "../../api";
import { Tooltip } from "./Tooltip";

export interface QuickRunChipProps {
  /** `source` from any /api/research/* response. Nothing renders for "full". */
  source: ResearchSource | null | undefined;
}

/**
 * Marks research numbers that come from `reproduce --quick` (fewer seeds and a
 * smaller sample), so a reader never mistakes a smoke run for the reported one.
 */
export function QuickRunChip({ source }: QuickRunChipProps) {
  if (source !== "quick") return null;
  return (
    <Tooltip content="These numbers come from the quick smoke run: fewer seeds and a smaller sample, so intervals are wide and some comparisons cannot reach significance. Run the full protocol for the reported results.">
      <button type="button" className="cs-badge cs-badge--refer cs-quickrun" data-testid="quick-run-chip">
        <AlertTriangle aria-hidden="true" focusable="false" />
        <span>Quick run, under-powered</span>
      </button>
    </Tooltip>
  );
}
