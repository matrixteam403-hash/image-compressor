import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Check } from 'lucide-react';
import { toFa } from '../lib/format';

export function Field({
  label,
  value,
  hint,
  error,
  children,
}: {
  label: string;
  value?: ReactNode;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className={`field${error ? ' has-error' : ''}`}>
      <div className="field-label">
        <span>{label}</span>
        {value !== undefined && <span className="field-value">{value}</span>}
      </div>
      {children}
      {error ? (
        <div className="field-error" role="alert">
          <AlertTriangle size={12} />
          <span>{error}</span>
        </div>
      ) : (
        hint && <div className="field-hint">{hint}</div>
      )}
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
  options: { value: T; label: string; title?: string; hint?: string }[];
  value: T;
  onChange: (value: T) => void;
  block?: boolean;
  className?: string;
}) {
  const active = options.find((option) => option.value === value);
  return (
    <>
      <div className={`chips ${className}`.trim()} role="group">
        {options.map((option) => (
          <button
            key={String(option.value)}
            type="button"
            title={option.title ?? option.hint}
            aria-pressed={option.value === value}
            className={`chip${block ? ' block' : ''}${option.value === value ? ' active' : ''}`}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      {active?.hint && <div className="field-hint">{active.hint}</div>}
    </>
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
      <button
        type="button"
        className="toggle-row"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
      >
        <span style={{ textAlign: 'start' }}>
          <span style={{ display: 'block', fontSize: 13, fontWeight: 600 }}>{label}</span>
          {hint && (
            <span className="field-hint" style={{ display: 'block' }}>
              {hint}
            </span>
          )}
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
        aria-valuetext={`${toFa(value)}${suffix}`}
        min={min}
        max={max}
        step={step}
        value={value}
        style={{
          background: `linear-gradient(90deg, var(--orange) 0%, var(--orange-2) ${fill}%, rgba(255,255,255,.1) ${fill}%)`,
        }}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="slider-number" key={value}>
        {toFa(value)}
        {suffix}
      </span>
    </div>
  );
}

/**
 * Number input that accepts free typing (so "0." does not fight the user),
 * reports only valid values, and shows the reason when the value is out of range.
 */
export function NumberField({
  value,
  onChange,
  min,
  max,
  step = 1,
  unit,
  ariaLabel,
  placeholder,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  ariaLabel: string;
  placeholder?: string;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const [error, setError] = useState<string | null>(null);
  // The value this field last sent out. Anything else came from outside.
  const sent = useRef<number | null>(value);

  function report(next: number | null) {
    sent.current = next;
    onChange(next);
  }

  // Follow outside changes (preset chips, reset) without touching typing or
  // an error the user is still fixing.
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(value === null ? '' : String(value));
    setError(null);
  }, [value]);

  function commit(raw: string) {
    setText(raw);
    const trimmed = raw.trim();
    if (trimmed === '') {
      setError(null);
      report(null);
      return;
    }
    const numeric = Number(trimmed.replace(',', '.'));
    if (!Number.isFinite(numeric)) {
      setError('یک عدد بنویس.');
      report(null);
      return;
    }
    if (numeric < min) {
      setError(`کوچک‌تر از ${toFa(min)} ممکن نیست.`);
      report(null);
      return;
    }
    if (numeric > max) {
      setError(`بیشتر از ${toFa(max)} ممکن نیست.`);
      report(null);
      return;
    }
    setError(null);
    report(numeric);
  }

  const valid = error === null && (value === null || (value >= min && value <= max));

  return (
    <div className="number-field">
      <div className={`input-group${error ? ' invalid' : ''}`}>
        <input
          className={`input${error ? ' invalid' : ''}`}
          type="number"
          inputMode="decimal"
          aria-label={ariaLabel}
          aria-invalid={error ? true : undefined}
          min={min}
          max={max}
          step={step}
          placeholder={placeholder}
          value={text}
          onChange={(e) => commit(e.target.value)}
          onBlur={() => {
            if (text.trim() === '') setError(null);
          }}
        />
        {unit && <span className="input-suffix">{unit}</span>}
        {valid && value !== null && (
          <span className="input-check" aria-hidden="true">
            <Check size={13} />
          </span>
        )}
      </div>
      {error && (
        <div className="field-error" role="alert">
          <AlertTriangle size={12} />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}
