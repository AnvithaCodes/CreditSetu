import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "type"> {
  label: ReactNode;
  id?: string;
}

/**
 * A plain checkbox for choices inside a list (column pickers, multi-select filters). For an
 * on/off setting that takes effect immediately, use `Switch`.
 */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, id, className = "", ...rest },
  ref,
) {
  const generated = useId();
  const inputId = id ?? `checkbox-${generated}`;
  return (
    <label className={["cs-checkbox", className].filter(Boolean).join(" ")} htmlFor={inputId}>
      <input ref={ref} id={inputId} type="checkbox" className="cs-checkbox__input" {...rest} />
      <span className="cs-checkbox__label">{label}</span>
    </label>
  );
});
