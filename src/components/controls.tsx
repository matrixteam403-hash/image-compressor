import type { ReactNode } from 'react';

export function Field({
  label,
  value,
  hint,
  children,
}: {
  label: string;
  value?: ReactNode;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <div className="field-label">
        <span>{label}</span>
        {value !== undefined && <span className="field-value">{value}</span>}
      </div>
      {children}
      {hint && <div className="field-hint">{hint}</div>}
    </div>
  );
}

export function Chips<T extends string | number>({
  options,
  value,
  onChange,
  block,
  className = '',
}: {
  options: { value: T; label: string; title?: string }[];
  value: T;
  onChange: (value: T) => void;
  block?: boolean;
  className?: string;
}) {
  return (
    <div className={`chips ${className}`.trim()}>
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          title={option.title}
          className={`chip${block ? ' block' : ''}${option.value === value ? ' active' : ''}`}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Select<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <select
      className="select"
      aria-label={label}
      value={String(value)}
      onChange={(e) => {
        const found = options.find((o) => String(o.value) === e.target.value);
        if (found) onChange(found.value);
      }}
    >
      {options.map((option) => (
        <option key={String(option.value)} value={String(option.value)}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

export function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="field">
      <button type="button" className="toggle-row" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}>
        <span style={{ textAlign: 'start' }}>
          <span style={{ display: 'block', fontSize: 13, fontWeight: 600 }}>{label}</span>
          {hint && <span className="field-hint" style={{ display: 'block' }}>{hint}</span>}
        </span>
        <span className={`toggle${checked ? ' on' : ''}`} />
      </button>
    </div>
  );
}

export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
  suffix = '',
  ariaLabel,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  suffix?: string;
  ariaLabel: string;
}) {
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <div className="slider-row">
      <input
        type="range"
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        value={value}
        style={{
          background: `linear-gradient(90deg, var(--orange) 0%, var(--orange-2) ${fill}%, rgba(255,255,255,.1) ${fill}%)`,
        }}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="slider-number">
        {value}
        {suffix}
      </span>
    </div>
  );
}
