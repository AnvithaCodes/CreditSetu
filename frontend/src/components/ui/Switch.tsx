import { useId, type ReactNode } from "react";

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  id?: string;
  name?: string;
}

export function Switch({ checked, onChange, label, description, disabled = false, id, name }: SwitchProps) {
  const generated = useId();
  const inputId = id ?? `switch-${generated}`;
  const descId = description ? `${inputId}-desc` : undefined;

  return (
    <label className="cs-switch" htmlFor={inputId}>
      <input
        className="cs-switch__input"
        id={inputId}
        name={name}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        aria-describedby={descId}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="cs-switch__track" aria-hidden="true">
        <span className="cs-switch__thumb" />
      </span>
      <span className="cs-switch__text">
        <span>{label}</span>
        {description ? (
          <span className="cs-switch__desc" id={descId}>
            {description}
          </span>
        ) : null}
      </span>
    </label>
  );
}
