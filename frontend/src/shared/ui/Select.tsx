import {
  forwardRef,
  useId,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { ChevronDown } from "lucide-react";
import { CONTROL, Field } from "./field";

type Option = { value: string; label: string; disabled?: boolean };

/** The chevron every dropdown draws, inset like the text. Exported for select-like triggers
 *  (the category picker) so every dropdown looks the same. Position it inside a `relative`
 *  wrapper; it ignores the pointer so clicks reach the control beneath. */
export function SelectChevron() {
  return (
    <ChevronDown
      aria-hidden="true"
      className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted"
    />
  );
}

type Props = SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  options: Option[];
  /** Further options under their own headings (`<optgroup>`), after `options`. */
  groups?: { label: string; options: Option[] }[];
  error?: string;
  hint?: ReactNode;
  /** For a select in a table cell, where the column header already names it. */
  hideLabel?: boolean;
};

export const Select = forwardRef<HTMLSelectElement, Props>(function Select(
  {
    label,
    options,
    groups = [],
    error,
    hint,
    hideLabel,
    id,
    className = "",
    ...rest
  },
  ref,
) {
  const auto = useId();
  const selectId = id ?? auto;
  const hintId = `${selectId}-hint`;
  const errorId = `${selectId}-err`;
  return (
    <Field
      id={selectId}
      label={label}
      hideLabel={hideLabel}
      hint={hint}
      hintId={hintId}
      error={error}
      errorId={errorId}
    >
      {/* The wrapper takes the caller's width so the chevron stays inside the control. */}
      <div className={`relative ${className}`}>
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
          className={`${CONTROL} w-full cursor-pointer appearance-none pr-9`}
          {...rest}
        >
          {options.map(option)}
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.options.map(option)}
            </optgroup>
          ))}
        </select>
        <SelectChevron />
      </div>
    </Field>
  );
});

const option = (o: Option) => (
  <option key={o.value} value={o.value} disabled={o.disabled}>
    {o.label}
  </option>
);
