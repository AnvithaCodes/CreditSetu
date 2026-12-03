import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";

export interface SliderProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "type"> {
  label: ReactNode;
  /** The current value as people read it (e.g. "₹2,40,000"), shown beside the label. */
  valueText?: ReactNode;
  id?: string;
}

/** Range input in the design-system slider frame (label, formatted value, styled track). */
export const Slider = forwardRef<HTMLInputElement, SliderProps>(function Slider(
  { label, valueText, id, className = "", ...rest },
  ref,
) {
  const generated = useId();
  const inputId = id ?? `slider-${generated}`;
  return (
    <div className={["cs-slider", className].filter(Boolean).join(" ")}>
      <div className="cs-slider__top">
        <label className="cs-slider__label" htmlFor={inputId}>
          {label}
        </label>
        {valueText !== undefined ? (
          <output className="cs-slider__value" htmlFor={inputId}>
            {valueText}
          </output>
        ) : null}
      </div>
      <input ref={ref} id={inputId} type="range" {...rest} />
    </div>
  );
});
