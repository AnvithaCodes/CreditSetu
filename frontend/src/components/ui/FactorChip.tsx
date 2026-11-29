import { useId, useState, type ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, ChevronDown } from "lucide-react";
import { Pictogram, type PictogramName } from "../../design/pictograms";

export type FactorDirection = "helps" | "holds-back";

export interface FactorChipProps {
  /** One of the 12 line pictograms. */
  pictogram: PictogramName;
  /** Plain sentence, at most 8 words. */
  children: ReactNode;
  direction: FactorDirection;
  /**
   * Extra detail shown when the chip is expanded. Omit it and the chip is a
   * plain, non-interactive reason.
   */
  detail?: ReactNode;
}

const DIRECTION = {
  helps: { label: "Helps", Icon: ArrowUpRight },
  "holds-back": { label: "Holds back", Icon: ArrowDownRight },
} as const;

/**
 * A reason chip: pictogram, a short sentence, a non-colour direction cue, and
 * an optional detail that opens on click or Enter/Space.
 */
export function FactorChip({ pictogram, children, direction, detail }: FactorChipProps) {
  const { label, Icon } = DIRECTION[direction];
  const [open, setOpen] = useState(false);
  const detailId = useId();

  const body = (
    <>
      <span className="cs-factor__icon" aria-hidden="true">
        <Pictogram name={pictogram} size={22} />
      </span>
      <span className="cs-factor__body">
        <span className="cs-factor__text">{children}</span>
        <span className="cs-factor__dir">
          <Icon aria-hidden="true" focusable="false" size={14} />
          {label}
        </span>
      </span>
      {detail ? (
        <ChevronDown
          aria-hidden="true"
          focusable="false"
          size={16}
          className={["cs-factor__chevron", open ? "cs-factor__chevron--open" : ""]
            .filter(Boolean)
            .join(" ")}
        />
      ) : null}
    </>
  );

  if (!detail) {
    return <div className={`cs-factor cs-factor--${direction}`}>{body}</div>;
  }

  return (
    <div className={`cs-factor cs-factor--${direction} cs-factor--expandable`}>
      <button
        className="cs-factor__toggle"
        type="button"
        aria-expanded={open}
        aria-controls={detailId}
        onClick={() => setOpen((value) => !value)}
      >
        {body}
      </button>
      <div className="cs-factor__detail" id={detailId} hidden={!open}>
        {detail}
      </div>
    </div>
  );
}
