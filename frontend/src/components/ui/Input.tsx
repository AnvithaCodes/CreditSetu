import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "prefix"> {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** Visual prefix (for example the ₹ glyph). Mirrors the value; never focusable. */
  prefix?: ReactNode;
  id?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, error, prefix, id, className = "", ...rest },
  ref,
) {
  const generated = useId();
  const inputId = id ?? `input-${generated}`;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;

  const input = (
    <input
      ref={ref}
      id={inputId}
      className={["cs-input", prefix ? "cs-input--prefixed" : "", className].filter(Boolean).join(" ")}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy}
      {...rest}
    />
  );

  return (
    <div className="cs-field">
      <label className="cs-field__label" htmlFor={inputId}>
        {label}
      </label>
      {prefix ? (
        <div className="cs-input-wrap">
          <span className="cs-input-wrap__prefix" aria-hidden="true">
            {prefix}
          </span>
          {input}
        </div>
      ) : (
        input
      )}
      {error ? (
        <p className="cs-field__error" id={errorId}>
          {error}
        </p>
      ) : null}
      {hint ? (
        <p className="cs-field__hint" id={hintId}>
          {hint}
        </p>
      ) : null}
    </div>
  );
});
