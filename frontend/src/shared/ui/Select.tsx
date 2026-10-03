import { forwardRef, useId, type SelectHTMLAttributes } from "react";

type Option = { value: string; label: string };

// currentColor is not available in a data URI, so use a mid grey that reads on both themes.
// Exported for select-like triggers (the category picker) so every dropdown looks the same.
export const CHEVRON =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><polyline points='6 9 12 15 18 9'/></svg>\")";
type Props = SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  options: Option[];
  error?: string;
  hint?: string;
  /** For a select in a table cell, where the column header already names it. */
  hideLabel?: boolean;
};

export const Select = forwardRef<HTMLSelectElement, Props>(function Select(
  { label, options, error, hint, hideLabel, id, className = "", ...rest },
  ref,
) {
  const auto = useId();
  const selectId = id ?? auto;
  const hintId = `${selectId}-hint`;
  const errorId = `${selectId}-err`;
  return (
    <div className="flex flex-col gap-1">
      {!hideLabel && (
        <label htmlFor={selectId} className="text-sm font-medium">
          {label}
        </label>
      )}
      <select
        ref={ref}
        id={selectId}
        // Without a visible label the accessible name has to come from somewhere; in a table
        // cell the column header carries the meaning for sighted users only.
        aria-label={hideLabel ? label : undefined}
        aria-invalid={!!error}
        // The hint used to have no id and was referenced by nothing, so every constraint
        // written as a hint was announced to nobody.
        aria-describedby={error ? errorId : hint ? hintId : undefined}
        // Native arrows sit flush against the edge; draw our own chevron inset like the text.
        className={`appearance-none rounded border border-text-muted/30 bg-surface bg-[length:1rem_1rem] bg-[right_0.75rem_center] bg-no-repeat py-2 pl-3 pr-9 text-sm outline-none focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${className}`}
        style={{ backgroundImage: CHEVRON }}
        {...rest}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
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
