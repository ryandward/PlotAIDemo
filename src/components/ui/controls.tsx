import type { ButtonHTMLAttributes, ReactNode } from "react";
import { StableCounter } from "stablekit.ts";

/**
 * The shared controls. Each is a thin structural wrapper over a block from
 * styles/blocks.css: it sets the class and the data-attribute, and the
 * stylesheet decides what that looks like.
 */

// ── Button ──────────────────────────────────────────────────────────

type ButtonVariant = "primary" | "ghost" | "command" | "component" | "danger";
type ButtonSize = "xs" | "sm" | "md" | "icon";

interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "style"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const BUTTON_CLASS: Record<ButtonSize, string> = {
  xs: "button button--xs engage",
  sm: "button button--sm engage",
  md: "button button--md control engage",
  icon: "button button--icon engage",
};

export function Button({ variant = "component", size = "md", type = "button", children, ...rest }: ButtonProps) {
  return (
    <button type={type} className={BUTTON_CLASS[size]} data-variant={variant} {...rest}>
      {children}
    </button>
  );
}

// ── Segmented control ───────────────────────────────────────────────

interface SegmentedProps<T extends string> {
  /** Names the group for a screen reader. */
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}

export function Segmented<T extends string>({ label, value, options, onChange }: SegmentedProps<T>) {
  return (
    <div className="segmented-control control control-sm" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="segmented-control__option"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

// ── Sigil ───────────────────────────────────────────────────────────

interface SigilProps {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}

/** A compact toggle chip: a table, a filter, a category. */
export function Sigil({ pressed, onClick, children }: SigilProps) {
  return (
    <button type="button" className="sigil sigil-sm" aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  );
}

// ── Fields ──────────────────────────────────────────────────────────

interface SelectFieldProps {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}

export function SelectField({ label, value, options, onChange }: SelectFieldProps) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      <select
        className="input select control control-sm"
        data-variant="surface"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </label>
  );
}

interface RangeFieldProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  /** The value as the reader should see it: "100 FPKM", "p90". */
  display: string;
  /** The widest `display` can get, so the readout never changes width. */
  reserve: string;
  onChange: (value: number) => void;
  /** A drag began. */
  onStart?: () => void;
  /** The drag ended and the value is committed. */
  onCommit?: () => void;
}

export function RangeField({ label, min, max, step, value, display, reserve, onChange, onStart, onCommit }: RangeFieldProps) {
  return (
    <label className="field">
      <span className="field__row">
        <span className="field__label">{label}</span>
        <StableCounter className="field__value" value={display} reserve={reserve} />
      </span>
      <input
        className="range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={display}
        onChange={(event) => onChange(Number(event.target.value))}
        onPointerDown={onStart}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
      />
    </label>
  );
}

interface ReadoutFieldProps {
  label: string;
  value: string;
  reserve: string;
}

/** A read-only value shown in the same rhythm as the controls beside it. */
export function ReadoutField({ label, value, reserve }: ReadoutFieldProps) {
  return (
    <div className="field">
      <span className="field__row">
        <span className="field__label">{label}</span>
        <StableCounter className="field__value" value={value} reserve={reserve} />
      </span>
    </div>
  );
}
