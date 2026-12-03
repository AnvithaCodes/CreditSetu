import { forwardRef, useId, type ReactNode, type SelectHTMLAttributes } from "react";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Options sharing a group render under one <optgroup> (in first-seen order). */
  group?: string;
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "id" | "children"> {
  label: ReactNode;
  options: SelectOption[];
  hint?: ReactNode;
  error?: ReactNode;
  id?: string;
}

function renderOption(option: SelectOption) {
  return (
    <option key={option.value} value={option.value} disabled={option.disabled}>
      {option.label}
    </option>
  );
}

/** Consecutive runs of ungrouped options, and one bucket per group, in first-seen order. */
function groupOptions(options: SelectOption[]): Array<[string | undefined, SelectOption[]]> {
  const out: Array<[string | undefined, SelectOption[]]> = [];
  for (const option of options) {
    const bucket = option.group ? out.find(([group]) => group === option.group) : out[out.length - 1];
    if (bucket && bucket[0] === option.group) bucket[1].push(option);
    else out.push([option.group, [option]]);
  }
  return out;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, options, hint, error, id, className = "", ...rest },
  ref,
) {
  const generated = useId();
  const selectId = id ?? `select-${generated}`;
  const hintId = hint ? `${selectId}-hint` : undefined;
  const errorId = error ? `${selectId}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;

  return (
    <div className="cs-field">
      <label className="cs-field__label" htmlFor={selectId}>
        {label}
      </label>
      <select
        ref={ref}
        id={selectId}
        className={["cs-select", className].filter(Boolean).join(" ")}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...rest}
      >
        {groupOptions(options).map(([group, items]) =>
          group ? (
            <optgroup key={group} label={group}>
              {items.map(renderOption)}
            </optgroup>
          ) : (
            items.map(renderOption)
          ),
        )}
      </select>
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
