export interface FilterChipOption<T extends string> {
  value: T;
  label: string;
  /** Optional row count shown after the label. */
  count?: number;
}

export interface FilterChipsProps<T extends string> {
  /** Accessible name for the chip group. */
  label: string;
  options: FilterChipOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

/**
 * Single-select status chips (All / Refer / Approve / Decline). They are real
 * buttons with `aria-pressed`, so the filter state is exposed to assistive
 * technology instead of living only in colour.
 */
export function FilterChips<T extends string>({
  label,
  options,
  value,
  onChange,
}: FilterChipsProps<T>) {
  return (
    <div className="cs-chips" role="group" aria-label={label}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className="cs-chip"
            aria-pressed={selected}
            onClick={() => onChange(option.value)}
          >
            <span>{option.label}</span>
            {option.count !== undefined ? (
              <span className="cs-chip__count">{option.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
