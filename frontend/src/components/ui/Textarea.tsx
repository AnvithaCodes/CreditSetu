import { forwardRef, useId, type ReactNode, type TextareaHTMLAttributes } from "react";

export interface TextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "id"> {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  id?: string;
  /** Hide the label visually (it stays the accessible name). */
  hideLabel?: boolean;
}

/** Multi-line text field: the design-system field (label, hint, error) around a textarea. */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, hint, error, id, className = "", hideLabel = false, rows = 4, ...rest },
  ref,
) {
  const generated = useId();
  const fieldId = id ?? `textarea-${generated}`;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="cs-field">
      <label className={hideLabel ? "cs-sr-only" : "cs-field__label"} htmlFor={fieldId}>
        {label}
      </label>
      <textarea
        ref={ref}
        id={fieldId}
        rows={rows}
        className={["cs-input", "cs-textarea", className].filter(Boolean).join(" ")}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...rest}
      />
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
