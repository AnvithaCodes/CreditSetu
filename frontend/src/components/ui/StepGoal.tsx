import type { ReactNode } from "react";

export interface StepGoalProps {
  title: string;
  /** Plain, actionable sentence. */
  action: ReactNode;
  value: number;
  max?: number;
}

/** Progress toward a small, concrete goal, with the next action in plain words. */
export function StepGoal({ title, action, value, max = 4 }: StepGoalProps) {
  const safeMax = Math.max(1, max);
  const safeValue = Math.min(safeMax, Math.max(0, value));
  const percent = Math.round((safeValue / safeMax) * 100);

  return (
    <div className="cs-goal">
      <div className="cs-goal__head">
        <span className="cs-goal__title">{title}</span>
        <span className="cs-goal__count">
          {safeValue} of {safeMax}
        </span>
      </div>
      <div
        className="cs-goal__track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={safeMax}
        aria-valuenow={safeValue}
        aria-label={title}
      >
        <span className="cs-goal__fill" style={{ display: "block", transform: `scaleX(${percent / 100})` }} />
      </div>
      <p className="cs-goal__action">{action}</p>
    </div>
  );
}
