import type { ReactNode } from "react";

export interface Step {
  label: string;
  description?: ReactNode;
}

export interface StepperProps {
  steps: Step[];
  current: number;
  label?: string;
  /** Horizontal by default; choose vertical for sidebars and narrow screens. */
  orientation?: "horizontal" | "vertical";
}

export function Stepper({ steps, current, label = "Progress", orientation = "horizontal" }: StepperProps) {
  return (
    <ol className={["cs-stepper", orientation === "vertical" ? "cs-stepper--vertical" : ""].filter(Boolean).join(" ")} aria-label={label}>
      {steps.map((step, index) => {
        const state = index < current ? "done" : index === current ? "current" : "todo";
        return (
          <li
            key={step.label}
            className={`cs-step cs-step--${state}`}
            aria-current={state === "current" ? "step" : undefined}
          >
            <span className="cs-step__marker">
              <span className="cs-step__dot" aria-hidden="true">
                {state === "done" ? "✓" : index + 1}
              </span>
            </span>
            <span className="cs-step__label">{step.label}</span>
            {step.description ? <span className="cs-step__desc">{step.description}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}
