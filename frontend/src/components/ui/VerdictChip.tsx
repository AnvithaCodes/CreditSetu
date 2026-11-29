import { AlertTriangle, CheckCircle2, CircleDashed, XCircle } from "lucide-react";
import type { ClaimRow } from "../../api";
import { Tooltip } from "./Tooltip";

/**
 * Two different questions get two different vocabularies, so a reader never
 * confuses "our sentence is true" with "the groups differ":
 *
 *  - a CLAIM is a published sentence with an executable check:
 *      Verified / Not verified (or No result when the check has nothing to read)
 *  - a FAIRNESS FINDING is a measured group difference with a 95% interval:
 *      Gap detected / No gap
 */
export type VerdictChipProps =
  | { kind: "claim"; status: ClaimRow["status"] }
  | { kind: "finding"; gap: boolean };

export const CLAIM_HELP =
  "Claim check: “Verified” means the published sentence’s executable check passes against the stored results; “Not verified” means it does not, so the sentence must not be quoted. It says nothing about whether groups differ.";

export const FINDING_HELP =
  "Fairness finding: “Gap detected” means the 95% interval for the group difference excludes zero; “No gap” means it includes zero, so this run cannot tell the groups apart. It is a measurement, not a pass or fail.";

const CLAIM = {
  PASS: { label: "Verified", tone: "approve", Icon: CheckCircle2 },
  FAIL: { label: "Not verified", tone: "reject", Icon: XCircle },
  MISSING: { label: "No result", tone: "refer", Icon: CircleDashed },
} as const;

export function VerdictChip(props: VerdictChipProps) {
  const { label, tone, Icon } =
    props.kind === "claim"
      ? CLAIM[props.status]
      : props.gap
        ? { label: "Gap detected", tone: "refer" as const, Icon: AlertTriangle }
        : { label: "No gap", tone: "approve" as const, Icon: CheckCircle2 };

  return (
    <Tooltip content={props.kind === "claim" ? CLAIM_HELP : FINDING_HELP}>
      <button
        type="button"
        className={`cs-badge cs-badge--${tone} cs-verdict cs-verdict--${props.kind}`}
        data-verdict={label}
      >
        <Icon aria-hidden="true" focusable="false" />
        <span>{label}</span>
      </button>
    </Tooltip>
  );
}

/** A 95% interval that excludes zero is a detected gap. */
export const gapDetected = (ci: { lo: number; hi: number }) => ci.lo > 0 || ci.hi < 0;
