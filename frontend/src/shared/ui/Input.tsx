import { forwardRef, useId, type InputHTMLAttributes } from "react";

type Props = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
  hint?: string;
  /** For an input in a table cell, where the column header already names it. */
  hideLabel?: boolean;
};

export const Input = forwardRef<HTMLInputElement, Props>(function Input(
  { label, error, hint, hideLabel, id, className = "", ...rest },
  ref,
) {
  const auto = useId();
  const inputId = id ?? auto;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-err`;
  return (
    <div className="flex flex-col gap-1">
      {!hideLabel && (
        <label htmlFor={inputId} className="text-sm font-medium">
          {label}
        </label>
      )}
      <input
        ref={ref}
        id={inputId}
        // Without a visible label the accessible name has to come from somewhere; in a table
        // cell the column header carries the meaning for sighted users only.
        aria-label={hideLabel ? label : undefined}
        aria-invalid={!!error}
        // The hint used to have no id and was referenced by nothing, so every constraint
        // written as a hint was announced to nobody.
        aria-describedby={error ? errorId : hint ? hintId : undefined}
        className={`rounded border border-text-muted/30 bg-surface px-3 py-2 text-sm outline-none focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${className}`}
        {...rest}
      />
      {hint && !error && (
        <p id={hintId} className="text-xs text-text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-xs text-negative">
          {error}
        </p>
      )}
    </div>
  );
});
